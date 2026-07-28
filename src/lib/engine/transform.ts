/**
 * Layer pixel transforms.
 *
 * These operate directly on a layer's document-sized RGBA buffer, keeping the
 * "layer pixels live in document space at the origin" invariant that the brush,
 * bucket, and selection code all rely on. The move tool drags a layer using a
 * fast render-time offset (see the renderer's u_layerOffset uniform) and then
 * bakes the accumulated offset back into the buffer with `shiftPixels` on
 * commit, so once a move finishes every other tool keeps working unchanged.
 */

/**
 * Lift the selected pixels of a layer into a floating buffer.
 *
 * Returns a new document-sized ImageData containing only the selected pixels
 * (their alpha scaled by the mask coverage, so feathered edges lift partially)
 * and MUTATES the layer, removing the lifted portion — the layer keeps the
 * complementary coverage (alpha * (1 - cov)). Together the float + the vacated
 * layer preserve the original pixel exactly, which is why a straight round trip
 * (lift then paste back at the same offset) is lossless for hard selections and
 * a correct alpha split for feathered ones.
 */
export function liftSelection(
  pixels: ImageData, width: number, height: number, mask: Uint8Array,
): ImageData {
  const src = pixels.data;
  const float = new ImageData(width, height);
  const fd = float.data;
  for (let i = 0; i < width * height; i++) {
    const m = mask[i];
    if (m === 0) continue;
    const cov = m / 255;
    const p = i * 4;
    const a = src[p + 3];
    // Float takes cov of the original coverage.
    fd[p] = src[p]; fd[p + 1] = src[p + 1]; fd[p + 2] = src[p + 2];
    fd[p + 3] = Math.round(a * cov);
    // Layer keeps the rest.
    src[p + 3] = Math.round(a * (1 - cov));
  }
  return float;
}

/**
 * Composite a floating buffer back onto a layer, translated by (dx, dy), using
 * straight (non-premultiplied) source-over — matching the flatten path in
 * file-service. Pixels landing off-canvas are clipped. Mutates `pixels`.
 * Returns the dirty rect touched, or null if nothing landed on-canvas.
 */
export function pasteFloat(
  pixels: ImageData, width: number, height: number,
  float: ImageData, dx: number, dy: number,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  dx = Math.round(dx);
  dy = Math.round(dy);
  const dst = pixels.data;
  const fd = float.data;
  let minX = width, minY = height, maxX = -1, maxY = -1;

  for (let sy = 0; sy < height; sy++) {
    const ty = sy + dy;
    if (ty < 0 || ty >= height) continue;
    for (let sx = 0; sx < width; sx++) {
      const tx = sx + dx;
      if (tx < 0 || tx >= width) continue;
      const s = (sy * width + sx) * 4;
      const sa = fd[s + 3];
      if (sa === 0) continue;
      const d = (ty * width + tx) * 4;
      const fa = sa / 255;
      const da = dst[d + 3] / 255;
      const outA = fa + da * (1 - fa);
      if (outA <= 0) { dst[d] = dst[d + 1] = dst[d + 2] = dst[d + 3] = 0; }
      else {
        const inv = 1 / outA;
        dst[d] = Math.round((fd[s] * fa + dst[d] * da * (1 - fa)) * inv);
        dst[d + 1] = Math.round((fd[s + 1] * fa + dst[d + 1] * da * (1 - fa)) * inv);
        dst[d + 2] = Math.round((fd[s + 2] * fa + dst[d + 2] * da * (1 - fa)) * inv);
        dst[d + 3] = Math.round(outA * 255);
      }
      if (tx < minX) minX = tx;
      if (tx > maxX) maxX = tx;
      if (ty < minY) minY = ty;
      if (ty > maxY) maxY = ty;
    }
  }
  if (maxX < 0) return null;
  return { minX, minY, maxX, maxY };
}

// Convenience for the scripted path: lift the selection, paste it back shifted
// by (dx, dy), all in one call. Mutates `pixels`. Returns the union dirty rect.
export function moveSelectedPixels(
  pixels: ImageData, width: number, height: number,
  mask: Uint8Array, dx: number, dy: number,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const float = liftSelection(pixels, width, height, mask);
  pasteFloat(pixels, width, height, float, dx, dy);
  // The dirty region spans both the vacated area (whole selection) and where it
  // landed; conservatively report the whole canvas since a mask can be anywhere.
  return { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 };
}

// Translate all pixels of an ImageData by an integer (dx, dy) in document
// pixels. Pixels shifted off the canvas are clipped; vacated pixels become
// transparent. Mutates `pixels` in place. Returns the dirty rect (the whole
// canvas, since a translation can touch anything), or null for a no-op shift.
export function shiftPixels(
  pixels: ImageData,
  width: number,
  height: number,
  dx: number,
  dy: number,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  dx = Math.round(dx);
  dy = Math.round(dy);
  if (dx === 0 && dy === 0) return null;

  const src = pixels.data;
  // Copy the source so we can read original pixels while writing shifted ones.
  const orig = new Uint8ClampedArray(src);

  for (let y = 0; y < height; y++) {
    const srcY = y - dy;
    for (let x = 0; x < width; x++) {
      const srcX = x - dx;
      const d = (y * width + x) * 4;
      if (srcX < 0 || srcY < 0 || srcX >= width || srcY >= height) {
        // Vacated by the move -> transparent.
        src[d] = 0; src[d + 1] = 0; src[d + 2] = 0; src[d + 3] = 0;
      } else {
        const s = (srcY * width + srcX) * 4;
        src[d] = orig[s];
        src[d + 1] = orig[s + 1];
        src[d + 2] = orig[s + 2];
        src[d + 3] = orig[s + 3];
      }
    }
  }
  return { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 };
}

/**
 * Crop a document-sized buffer to a sub-rectangle, returning a new ImageData of
 * size (cw, ch). Pixels of the crop rect that fall outside the old buffer come
 * out transparent (only possible if the rect is placed partly out of bounds).
 * The source is not mutated — the caller replaces the layer's pixels with the
 * result and updates the document dimensions to (cw, ch).
 */
export function cropPixels(
  pixels: ImageData, srcW: number, srcH: number,
  cx: number, cy: number, cw: number, ch: number,
): ImageData {
  const out = new ImageData(cw, ch);
  const src = pixels.data;
  const dst = out.data;
  for (let y = 0; y < ch; y++) {
    const sy = cy + y;
    if (sy < 0 || sy >= srcH) continue;
    for (let x = 0; x < cw; x++) {
      const sx = cx + x;
      if (sx < 0 || sx >= srcW) continue;
      const s = (sy * srcW + sx) * 4;
      const d = (y * cw + x) * 4;
      dst[d] = src[s]; dst[d + 1] = src[s + 1];
      dst[d + 2] = src[s + 2]; dst[d + 3] = src[s + 3];
    }
  }
  return out;
}
