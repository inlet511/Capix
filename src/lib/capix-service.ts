import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { editor } from './stores/editor.svelte';
import { createLayerFromPixels, createDocumentFromLayer } from './engine';
import type { Document, Layer, BlendMode } from './engine';

/**
 * Native .capix document I/O (需求3).
 *
 * .capix preserves the full layer stack (pixels + metadata) via the Rust
 * `save_capix`/`load_capix` commands (zip + per-layer PNG). Plain-image open
 * and export stay in file-service.ts; this module is only the native format.
 */

interface CapixLayerPayload {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number;
  blendMode: string;
  pixels: number[];
}

interface CapixDocPayload {
  version: number;
  width: number;
  height: number;
  activeLayerId: string | null;
  layers: CapixLayerPayload[];
}

// Serialize the current document and save it as .capix.
export async function saveCapix(path: string): Promise<void> {
  const doc = editor.doc;
  const layers: CapixLayerPayload[] = doc.layers.map(l => ({
    id: l.id,
    name: l.name,
    visible: l.visible,
    locked: l.locked,
    opacity: l.opacity,
    blendMode: l.blendMode,
    pixels: Array.from(l.pixels?.data ?? new Uint8ClampedArray(doc.width * doc.height * 4)),
  }));
  await invoke('save_capix', {
    path,
    width: doc.width,
    height: doc.height,
    activeLayerId: doc.activeLayerId,
    layers,
  });
  editor.currentPath = path;
  editor.dirty = false;
}

// Load a .capix file and replace the current document with it.
export async function openCapix(path: string): Promise<void> {
  const payload = await invoke<CapixDocPayload>('load_capix', { path });
  editor.currentPath = path;
  const layers: Layer[] = payload.layers.map(pl => {
    const layer = createLayerFromPixels(
      payload.width, payload.height,
      new Uint8ClampedArray(pl.pixels), pl.name,
    );
    // Preserve the original id + metadata (createLayer would assign a new id).
    layer.id = pl.id;
    layer.visible = pl.visible;
    layer.locked = pl.locked;
    layer.opacity = pl.opacity;
    layer.blendMode = pl.blendMode as BlendMode;
    return layer;
  });
  const doc: Document = {
    width: payload.width,
    height: payload.height,
    layers: layers.length ? layers : createDocumentFromLayer(payload.width, payload.height, new Uint8ClampedArray(0)).layers,
    activeLayerId: payload.activeLayerId ?? layers[0]?.id ?? null,
  };
  editor.replaceDocument(doc);
}

// Prompt for a destination and save as .capix.
export async function saveCapixDialog(): Promise<void> {
  const path = await save({
    filters: [{ name: 'Capix 文档', extensions: ['capix'] }],
  });
  if (typeof path === 'string') {
    const p = path.toLowerCase().endsWith('.capix') ? path : `${path}.capix`;
    await saveCapix(p);
  }
}

// Save to the current path if known, else fall back to Save-As (需求3).
export async function saveCapixCurrent(): Promise<void> {
  if (editor.currentPath) await saveCapix(editor.currentPath);
  else await saveCapixDialog();
}

// Prompt for a .capix file and open it (replacing the current document).
export async function openCapixDialog(): Promise<void> {
  const path = await open({
    multiple: false,
    filters: [{ name: 'Capix 文档', extensions: ['capix'] }],
  });
  if (typeof path === 'string') {
    await openCapix(path);
  }
}
