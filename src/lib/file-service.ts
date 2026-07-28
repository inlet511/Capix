import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { editor } from './stores/editor.svelte';
import { createLayerFromPixels, createDocumentFromLayer } from './engine';
import { bridge } from './bridge';

interface LoadedImage {
  width: number;
  height: number;
  pixels: number[];
}

// Derive a layer name from a file path (basename without directory).
function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || 'Image';
}

// Load an image file into a new layer. If the image is larger than the current
// document, the document grows to fit it. Returns the new layer id.
export async function openImageAsLayer(path: string): Promise<string> {
  const img = await invoke<LoadedImage>('load_image', { path });
  const rgba = new Uint8ClampedArray(img.pixels);

  // Grow the document if the incoming image doesn't fit.
  if (img.width > editor.doc.width || img.height > editor.doc.height) {
    editor.doc.width = Math.max(editor.doc.width, img.width);
    editor.doc.height = Math.max(editor.doc.height, img.height);
    bridge.resize(editor.doc.width, editor.doc.height);
    // Existing layer textures must be re-uploaded after a resize.
    for (const layer of editor.doc.layers) {
      if (layer.pixels) bridge.uploadLayer(layer.id, layer.pixels);
    }
  }

  const layer = createLayerFromPixels(
    editor.doc.width, editor.doc.height, new Uint8ClampedArray(0),
    baseName(path),
  );
  // Place the loaded image at the top-left of the (possibly larger) layer.
  blitInto(layer.pixels!, rgba, img.width, img.height, editor.doc.width);
  editor.doc.layers.push(layer);
  editor.doc.activeLayerId = layer.id;
  bridge.uploadLayer(layer.id, layer.pixels!);
  return layer.id;
}

// Copy a tightly-packed srcW×srcH RGBA image into the top-left of a dst buffer
// whose row stride is dstW pixels.
function blitInto(
  dst: ImageData, src: Uint8ClampedArray,
  srcW: number, srcH: number, dstW: number,
) {
  const d = dst.data;
  for (let y = 0; y < srcH; y++) {
    const srcRow = y * srcW * 4;
    const dstRow = y * dstW * 4;
    d.set(src.subarray(srcRow, srcRow + srcW * 4), dstRow);
  }
}

// Open an image file as a brand-new document, REPLACING the current one (需求3).
// The new document is exactly the image's size with a single background layer.
export async function openImageAsDocument(path: string): Promise<void> {
  const img = await invoke<LoadedImage>('load_image', { path });
  const rgba = new Uint8ClampedArray(img.pixels);
  const doc = createDocumentFromLayer(img.width, img.height, rgba, baseName(path));
  editor.replaceDocument(doc);
}

// Prompt for a file and open it as a NEW document (replacing current). If the
// current document has unsaved changes, prompt first (save .capix / discard).
export async function openImageDialog(): Promise<void> {
  const path = await open({
    multiple: false,
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  });
  if (typeof path !== 'string') return;
  await guardUnsaved(() => openImageAsDocument(path));
}

// If the document is dirty, ask the user before discarding it. Runs `proceed`
// either immediately (clean) or after they confirm. Uses the in-app modal.
async function guardUnsaved(proceed: () => void | Promise<void>): Promise<void> {
  if (!editor.dirty) { await proceed(); return; }
  editor.showModal(
    '当前文档有未保存的修改，打开新文件将丢弃这些修改。是否继续？',
    () => { void proceed(); },
    () => { /* cancelled */ },
  );
}

// Flatten all visible layers into one RGBA buffer (linear-space source-over).
export function compositeAllLayers(): Uint8ClampedArray {
  const w = editor.doc.width;
  const h = editor.doc.height;
  const out = new Uint8ClampedArray(w * h * 4);
  for (const layer of editor.doc.layers) {
    if (!layer.visible || !layer.pixels) continue;
    const src = layer.pixels.data;
    const op = layer.opacity;
    for (let i = 0; i < out.length; i += 4) {
      const sa = (src[i + 3] / 255) * op;
      if (sa <= 0) continue;
      const da = out[i + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      const invA = 1 / outA;
      out[i] = (src[i] * sa + out[i] * da * (1 - sa)) * invA;
      out[i + 1] = (src[i + 1] * sa + out[i + 1] * da * (1 - sa)) * invA;
      out[i + 2] = (src[i + 2] * sa + out[i + 2] * da * (1 - sa)) * invA;
      out[i + 3] = Math.round(outA * 255);
    }
  }
  return out;
}

// Export the composited image to a path (format from extension).
export async function exportImage(path: string): Promise<void> {
  const flat = compositeAllLayers();
  await invoke('save_image', {
    path,
    width: editor.doc.width,
    height: editor.doc.height,
    pixels: Array.from(flat),
  });
}

// Prompt for a destination and export the composited image.
export async function exportImageDialog(): Promise<void> {
  const path = await save({
    filters: [
      { name: 'PNG', extensions: ['png'] },
      { name: 'JPEG', extensions: ['jpg', 'jpeg'] },
      { name: 'WebP', extensions: ['webp'] },
    ],
  });
  if (typeof path === 'string') {
    await exportImage(path);
  }
}
