import type { Command } from './history';
import type { Document, Layer } from './document';
import { bridge } from '../bridge';

/**
 * Undo/redo for pixel edits, via after-the-fact region snapshots.
 *
 * Every tool that mutates a layer's pixel buffer — brush, bucket, fill, move —
 * funnels through here instead of hand-writing an inverse operation. The model:
 *
 *   1. Before the edit, snapshot the layer's whole buffer (`beginPixelEdit`).
 *   2. Let the tool mutate `layer.pixels` however it likes.
 *   3. After the edit, diff old vs new to find the minimal changed rectangle
 *      and store only that sub-region's before/after bytes (`commitPixelEdit`).
 *
 * Undo/redo then blit the stored region back and re-upload it to the GPU. Tools
 * don't report dirty rects and don't know undo exists — this keeps every pixel
 * operation on one line. Memory cost is proportional to the changed area, not
 * the document, so brush dabs are cheap while full-layer fills pay for a full
 * copy (unavoidable — they did change everything).
 */

export interface PixelEditToken {
  layerId: string;
  before: Uint8ClampedArray; // full-buffer snapshot taken at begin
  width: number;
  height: number;
  // Pre-computed dirty rect from StrokeSession. When set, commit() skips the
  // O(width*height) diffRect scan entirely.
  dirtyHint?: { minX: number; minY: number; maxX: number; maxY: number } | null;
}

// Snapshot a layer before an edit. Returns null if the layer has no buffer.
export function beginPixelEdit(layer: Layer, width: number, height: number): PixelEditToken | null {
  if (!layer.pixels) return null;
  return {
    layerId: layer.id,
    before: new Uint8ClampedArray(layer.pixels.data),
    width,
    height,
  };
}

// Find the minimal [minX,minY,maxX,maxY] rectangle where before != after,
// scanning per-pixel RGBA. Returns null if nothing changed.
function diffRect(
  before: Uint8ClampedArray, after: Uint8ClampedArray, width: number, height: number,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      if (before[p] !== after[p] || before[p + 1] !== after[p + 1] ||
          before[p + 2] !== after[p + 2] || before[p + 3] !== after[p + 3]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { minX, minY, maxX, maxY };
}

// Extract a tightly-packed RGBA copy of a sub-rectangle from a full buffer.
function extractRegion(
  data: Uint8ClampedArray, bufW: number,
  x: number, y: number, w: number, h: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    const src = ((y + row) * bufW + x) * 4;
    out.set(data.subarray(src, src + w * 4), row * w * 4);
  }
  return out;
}

// Blit a tightly-packed region back into a layer's full buffer.
function blitRegion(
  dst: Uint8ClampedArray, bufW: number,
  region: Uint8ClampedArray, x: number, y: number, w: number, h: number,
) {
  for (let row = 0; row < h; row++) {
    const d = ((y + row) * bufW + x) * 4;
    dst.set(region.subarray(row * w * 4, (row + 1) * w * 4), d);
  }
}

/**
 * Commit an edit started by beginPixelEdit: resolve the layer from `doc`, diff
 * old vs new, capture only the changed region's before/after bytes, and return
 * a reversible Command (which re-uploads that region to the GPU on undo/redo).
 * Returns null if the token is null or nothing actually changed.
 */
export function commit(
  doc: Document,
  token: PixelEditToken | null,
  description: string,
): Command | null {
  if (!token) return null;
  const layer = doc.layers.find(l => l.id === token.layerId);
  if (!layer?.pixels) return null;

  const { before, width, height } = token;
  const hint = token.dirtyHint;
  const rect = hint && hint.maxX >= hint.minX
    ? { minX: hint.minX, minY: hint.minY, maxX: hint.maxX, maxY: hint.maxY }
    : diffRect(before, layer.pixels.data, width, height);
  if (!rect) return null; // nothing changed

  const x = rect.minX, y = rect.minY;
  const w = rect.maxX - rect.minX + 1, h = rect.maxY - rect.minY + 1;
  const beforeRegion = extractRegion(before, width, x, y, w, h);
  const afterRegion = extractRegion(layer.pixels.data, width, x, y, w, h);
  const layerId = token.layerId;

  const apply = (doc: Document, region: Uint8ClampedArray) => {
    const l = doc.layers.find(ly => ly.id === layerId);
    if (!l?.pixels) return;
    blitRegion(l.pixels.data, width, region, x, y, w, h);
    bridge.uploadLayerRegion(layerId, l.pixels, x, y, w, h);
  };

  return {
    description,
    execute: (doc: Document) => apply(doc, afterRegion), // redo
    undo: (doc: Document) => apply(doc, beforeRegion),
  };
}
