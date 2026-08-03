import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { editor } from './stores/editor.svelte';
import { createLayerFromPixels, createDocumentFromLayer, blendModeToInt } from './engine';
import { compositeBlendInto } from './engine/blending';
import { bridge } from './bridge';

// Decode the binary IPC response from `load_image`.
// Layout: [width u32 LE][height u32 LE][RGBA bytes...]
function decodeImageBuffer(buf: ArrayBuffer): { width: number; height: number; pixels: Uint8ClampedArray } {
  const dv = new DataView(buf);
  const width  = dv.getUint32(0, true);
  const height = dv.getUint32(4, true);
  const pixels = new Uint8ClampedArray(buf, 8);
  return { width, height, pixels };
}

// Derive a layer name from a file path (basename without directory).
function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || 'Image';
}

// Load an image file into a new layer (需求5). The layer stays document-sized;
// if the image is larger than the canvas, the overflow is NOT discarded — the
// full image is kept in the layer's `source` cache so a later outward crop /
// canvas-grow can reveal it (like Photoshop's "smart" placed pixels). Returns
// the new layer id.
export async function openImageAsLayer(path: string): Promise<string> {
  const buf = await invoke<ArrayBuffer>('load_image', { path });
  const img = decodeImageBuffer(buf);

  const layer = createLayerFromPixels(
    editor.doc.width, editor.doc.height, new Uint8ClampedArray(0),
    baseName(path),
  );
  blitClipped(layer.pixels!, editor.doc.width, editor.doc.height, img.pixels, img.width, img.height, 0, 0);
  layer.source = { data: img.pixels, w: img.width, h: img.height, x: 0, y: 0 };
  editor.doc.layers.push(layer);
  editor.doc.activeLayerId = layer.id;
  bridge.uploadLayer(layer.id, layer.pixels!);
  editor.dirty = true;
  editor.notifyDocChanged();
  return layer.id;
}

// Blit a src image into dst at document offset (ox, oy), clipping to the dst
// canvas bounds. ox/oy may be negative.
function blitClipped(
  dst: ImageData, dstW: number, dstH: number,
  src: Uint8ClampedArray, srcW: number, srcH: number,
  ox: number, oy: number,
) {
  const d = dst.data;
  for (let sy = 0; sy < srcH; sy++) {
    const dy = sy + oy;
    if (dy < 0 || dy >= dstH) continue;
    for (let sx = 0; sx < srcW; sx++) {
      const dx = sx + ox;
      if (dx < 0 || dx >= dstW) continue;
      const si = (sy * srcW + sx) * 4;
      const di = (dy * dstW + dx) * 4;
      d[di] = src[si]; d[di + 1] = src[si + 1]; d[di + 2] = src[si + 2]; d[di + 3] = src[si + 3];
    }
  }
}

// Open an image file as a brand-new document, REPLACING the current one (需求3).
// The new document is exactly the image's size with a single background layer.
export async function openImageAsDocument(path: string): Promise<void> {
  const buf = await invoke<ArrayBuffer>('load_image', { path });
  const img = decodeImageBuffer(buf);
  const doc = createDocumentFromLayer(img.width, img.height, img.pixels, baseName(path));
  editor.replaceDocument(doc);
  // Remember the source image so "保存" can offer to overwrite it (with confirm)
  // until the user saves a .capix. Clear any prior .capix path.
  editor.currentPath = null;
  editor.imagePath = path;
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

// Prompt for an image file and import it as a NEW layer in the current document
// (需求5), without replacing the document. Requires an open document.
export async function importImageDialog(): Promise<void> {
  if (!editor.hasDocument) return;
  const path = await open({
    multiple: false,
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  });
  if (typeof path !== 'string') return;
  await openImageAsLayer(path);
}

// If the document is dirty, ask the user before discarding it. Runs `proceed`
// either immediately (clean) or after they confirm. Uses the in-app modal.
export async function guardUnsaved(proceed: () => void | Promise<void>): Promise<void> {
  if (!editor.dirty) { await proceed(); return; }
  editor.showModal(
    '当前文档有未保存的修改，打开新文件将丢弃这些修改。是否继续？',
    () => { void proceed(); },
    () => { /* cancelled */ },
  );
}

// Source-over composite one document-sized RGBA source into `out` (both linear
// via straight-alpha; matches the GPU blend). `op` scales the source alpha.
function compositeInto(out: Uint8ClampedArray, src: Uint8ClampedArray, op: number) {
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

// Flatten all visible layers into one RGBA buffer (straight-alpha source-over).
// Layer styles are composited around each layer: fx-below (drop shadow / outer
// glow) behind it, fx-above (stroke / color overlay) in front — matching the
// on-screen draw order in Canvas.svelte so exports look like the canvas.
export function compositeAllLayers(): Uint8ClampedArray {
  const w = editor.doc.width;
  const h = editor.doc.height;
  const out = new Uint8ClampedArray(w * h * 4);
  for (const layer of editor.doc.layers) {
    if (!layer.visible || !layer.pixels) continue;
    const op = layer.opacity;
    const mode = blendModeToInt(layer.blendMode);
    // Layer styles always composite normal; only the layer body uses its mode.
    if (layer._fxBelow) compositeInto(out, layer._fxBelow.data, op);
    compositeBlendInto(out, layer.pixels.data, op, mode);
    if (layer._fxAbove) compositeInto(out, layer._fxAbove.data, op);
  }
  return out;
}

// Export the composited image to a path (format from extension). Legacy simple
// path, still used by the AI `export_image` command.
export async function exportImage(path: string): Promise<void> {
  const flat = compositeAllLayers();
  await invoke('save_image', {
    path,
    width: editor.doc.width,
    height: editor.doc.height,
    pixels: Array.from(flat),
  });
}

export interface ExportOptions {
  format: 'png' | 'jpeg' | 'webp';
  jpegQuality?: number;      // 1..100
  pngColor?: 'rgba' | 'rgb' | 'gray';
  pngCompression?: 'fast' | 'default' | 'best';
  background?: string;       // '#rrggbb' flatten color for JPEG
  scale?: number;            // output scale multiplier
}

// Export with rich options (需求6). Picks a destination then invokes the Rust
// save_image_ex encoder with the chosen settings.
export async function exportImageWith(opts: ExportOptions): Promise<void> {
  const ext = opts.format === 'jpeg' ? 'jpg' : opts.format;
  const path = await save({
    defaultPath: `未命名.${ext}`,
    filters: [{ name: opts.format.toUpperCase(), extensions: [ext] }],
  });
  if (typeof path !== 'string') return;
  const flat = compositeAllLayers();
  await invoke('save_image_ex', {
    path,
    width: editor.doc.width,
    height: editor.doc.height,
    pixels: Array.from(flat),
    options: opts,
  });
}

// Open the export-options dialog (需求6).
export function exportImageDialog(): void {
  editor.openDialog('export');
}
