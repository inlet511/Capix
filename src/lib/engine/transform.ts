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

/**
 * Bilinear resample a document-sized buffer to (dstW, dstH).
 *
 * Interpolation is done on PREMULTIPLIED alpha then un-premultiplied, so color
 * from fully-transparent pixels doesn't bleed into edges (straight-alpha
 * bilinear fringes dark/black halos around cutouts). The source is not mutated.
 */
export function resamplePixels(
  pixels: ImageData, srcW: number, srcH: number,
  dstW: number, dstH: number,
): ImageData {
  const out = new ImageData(dstW, dstH);
  const src = pixels.data;
  const dst = out.data;
  // Map dst pixel centers back to src space.
  const sxScale = srcW / dstW;
  const syScale = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const fy = (y + 0.5) * syScale - 0.5;
    let y0 = Math.floor(fy);
    const wy = fy - y0;
    let y1 = y0 + 1;
    if (y0 < 0) y0 = 0;
    if (y1 > srcH - 1) y1 = srcH - 1;
    if (y0 > srcH - 1) y0 = srcH - 1;
    for (let x = 0; x < dstW; x++) {
      const fx = (x + 0.5) * sxScale - 0.5;
      let x0 = Math.floor(fx);
      const wx = fx - x0;
      let x1 = x0 + 1;
      if (x0 < 0) x0 = 0;
      if (x1 > srcW - 1) x1 = srcW - 1;
      if (x0 > srcW - 1) x0 = srcW - 1;

      const p00 = (y0 * srcW + x0) * 4;
      const p01 = (y0 * srcW + x1) * 4;
      const p10 = (y1 * srcW + x0) * 4;
      const p11 = (y1 * srcW + x1) * 4;

      // Premultiply each sample, bilinear-blend, then un-premultiply.
      const a00 = src[p00 + 3] / 255, a01 = src[p01 + 3] / 255;
      const a10 = src[p10 + 3] / 255, a11 = src[p11 + 3] / 255;
      const w00 = (1 - wx) * (1 - wy), w01 = wx * (1 - wy);
      const w10 = (1 - wx) * wy, w11 = wx * wy;

      const outA = a00 * w00 + a01 * w01 + a10 * w10 + a11 * w11;
      const d = (y * dstW + x) * 4;
      if (outA <= 0) { dst[d] = dst[d + 1] = dst[d + 2] = dst[d + 3] = 0; continue; }
      for (let c = 0; c < 3; c++) {
        const pm =
          src[p00 + c] * a00 * w00 + src[p01 + c] * a01 * w01 +
          src[p10 + c] * a10 * w10 + src[p11 + c] * a11 * w11;
        dst[d + c] = Math.round(pm / outA);
      }
      dst[d + 3] = Math.round(outA * 255);
    }
  }
  return out;
}

// Rotate a buffer 90°. dir 'cw' or 'ccw'. Returns a NEW ImageData of size h×w
// (dimensions swap). Source not mutated.
export function rotate90(
  pixels: ImageData, w: number, h: number, dir: 'cw' | 'ccw',
): ImageData {
  const out = new ImageData(h, w); // new width = h, new height = w
  const src = pixels.data;
  const dst = out.data;
  const nw = h; // output row stride
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      let nx: number, ny: number;
      if (dir === 'cw') { nx = h - 1 - y; ny = x; }
      else { nx = y; ny = w - 1 - x; }
      const d = (ny * nw + nx) * 4;
      dst[d] = src[s]; dst[d + 1] = src[s + 1];
      dst[d + 2] = src[s + 2]; dst[d + 3] = src[s + 3];
    }
  }
  return out;
}

// Rotate 180° (dimensions unchanged). Returns a new ImageData.
export function rotate180(pixels: ImageData, w: number, h: number): ImageData {
  const out = new ImageData(w, h);
  const src = pixels.data;
  const dst = out.data;
  const n = w * h;
  for (let i = 0; i < n; i++) {
    const s = i * 4;
    const d = (n - 1 - i) * 4;
    dst[d] = src[s]; dst[d + 1] = src[s + 1];
    dst[d + 2] = src[s + 2]; dst[d + 3] = src[s + 3];
  }
  return out;
}

// Mirror horizontally (left-right). Returns a new ImageData.
export function flipH(pixels: ImageData, w: number, h: number): ImageData {
  const out = new ImageData(w, h);
  const src = pixels.data;
  const dst = out.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const d = (y * w + (w - 1 - x)) * 4;
      dst[d] = src[s]; dst[d + 1] = src[s + 1];
      dst[d + 2] = src[s + 2]; dst[d + 3] = src[s + 3];
    }
  }
  return out;
}

// Mirror vertically (top-bottom). Returns a new ImageData.
export function flipV(pixels: ImageData, w: number, h: number): ImageData {
  const out = new ImageData(w, h);
  const src = pixels.data;
  const dst = out.data;
  for (let y = 0; y < h; y++) {
    const srcRow = y * w * 4;
    const dstRow = (h - 1 - y) * w * 4;
    dst.set(src.subarray(srcRow, srcRow + w * 4), dstRow);
  }
  return out;
}

export type PixelTransformOp = 'cw' | 'ccw' | '180' | 'flipH' | 'flipV';

// Dispatch a whole-buffer transform. ±90 return h×w; others return w×h.
export function applyPixelTransform(
  pixels: ImageData, w: number, h: number, op: PixelTransformOp,
): ImageData {
  switch (op) {
    case 'cw': return rotate90(pixels, w, h, 'cw');
    case 'ccw': return rotate90(pixels, w, h, 'ccw');
    case '180': return rotate180(pixels, w, h);
    case 'flipH': return flipH(pixels, w, h);
    case 'flipV': return flipV(pixels, w, h);
  }
}

// Transform the whole content of a document-sized layer buffer IN PLACE, but
// keep the buffer document-sized. For ±90 (where the rotated content is h×w),
// the result is re-centered into the w×h buffer, clipping any overflow — this
// preserves the "layer buffer == document size" invariant. 180/flip keep dims.
export function transformLayerCentered(
  pixels: ImageData, w: number, h: number, op: PixelTransformOp,
): void {
  const rotated = applyPixelTransform(pixels, w, h, op);
  const dst = pixels.data;
  dst.fill(0);
  // Offset to center the (possibly transposed) rotated buffer in the doc.
  const ox = Math.round((w - rotated.width) / 2);
  const oy = Math.round((h - rotated.height) / 2);
  const src = rotated.data;
  for (let y = 0; y < rotated.height; y++) {
    const ty = y + oy;
    if (ty < 0 || ty >= h) continue;
    for (let x = 0; x < rotated.width; x++) {
      const tx = x + ox;
      if (tx < 0 || tx >= w) continue;
      const s = (y * rotated.width + x) * 4;
      const d = (ty * w + tx) * 4;
      dst[d] = src[s]; dst[d + 1] = src[s + 1];
      dst[d + 2] = src[s + 2]; dst[d + 3] = src[s + 3];
    }
  }
}

// Bounding box of a selection mask (>=1 coverage). Returns null if empty.
function maskBBox(mask: Uint8Array, w: number, h: number) {
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] > 0) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { minX, minY, maxX, maxY };
}

// Map a point (x,y) inside a source rect (sw×sh) through an op, returning the
// destination coordinate inside the transformed rect. Used to rotate a
// sub-region about its bbox center.
function transformPointInRect(
  x: number, y: number, sw: number, sh: number, op: PixelTransformOp,
): { x: number; y: number } {
  switch (op) {
    case 'cw': return { x: sh - 1 - y, y: x };
    case 'ccw': return { x: y, y: sw - 1 - x };
    case '180': return { x: sw - 1 - x, y: sh - 1 - y };
    case 'flipH': return { x: sw - 1 - x, y };
    case 'flipV': return { x, y: sh - 1 - y };
  }
}

// Transform only the selected pixels of a layer about the selection's bbox
// center (需求5). Lifts the selection, transforms the sub-rect, and pastes it
// back centered on the same bbox. Mutates `pixels`. Overflow is clipped.
export function transformSelectedPixels(
  pixels: ImageData, w: number, h: number, mask: Uint8Array, op: PixelTransformOp,
): void {
  const bbox = maskBBox(mask, w, h);
  if (!bbox) return;
  const float = liftSelection(pixels, w, h, mask); // vacates selected pixels
  const bw = bbox.maxX - bbox.minX + 1;
  const bh = bbox.maxY - bbox.minY + 1;
  // Destination rect size (dims swap for ±90).
  const swap = op === 'cw' || op === 'ccw';
  const dw = swap ? bh : bw, dh = swap ? bw : bh;
  // Center the destination rect on the original bbox center.
  const cx = (bbox.minX + bbox.maxX) / 2, cy = (bbox.minY + bbox.maxY) / 2;
  const dOriginX = Math.round(cx - dw / 2);
  const dOriginY = Math.round(cy - dh / 2);
  const fd = float.data;
  const out = new Uint8ClampedArray(pixels.data.length); // vacated layer + pasted
  // Start from the vacated layer.
  out.set(pixels.data);
  for (let y = bbox.minY; y <= bbox.maxY; y++) {
    for (let x = bbox.minX; x <= bbox.maxX; x++) {
      const s = (y * w + x) * 4;
      if (fd[s + 3] === 0) continue;
      const rp = transformPointInRect(x - bbox.minX, y - bbox.minY, bw, bh, op);
      const tx = dOriginX + rp.x, ty = dOriginY + rp.y;
      if (tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
      // Straight source-over of the floated pixel onto the vacated layer.
      const d = (ty * w + tx) * 4;
      const sa = fd[s + 3] / 255;
      const da = out[d + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) { out[d] = out[d + 1] = out[d + 2] = out[d + 3] = 0; continue; }
      const inv = 1 / outA;
      out[d] = Math.round((fd[s] * sa + out[d] * da * (1 - sa)) * inv);
      out[d + 1] = Math.round((fd[s + 1] * sa + out[d + 1] * da * (1 - sa)) * inv);
      out[d + 2] = Math.round((fd[s + 2] * sa + out[d + 2] * da * (1 - sa)) * inv);
      out[d + 3] = Math.round(outA * 255);
    }
  }
  pixels.data.set(out);
}

// ---- Free transform (需求: 移动/缩放/旋转，可设中心点) ------------------
//
// A continuous 2D affine transform of a layer (or its lifted selection),
// previewed non-destructively on the GPU and baked here on commit. Same "layer
// buffer == document size" invariant as the rest of this file: input and output
// are both document-sized buffers; content transformed off-canvas is clipped.

// 2x3 affine matrix mapping a source point to a destination point:
//   dstX = a*srcX + c*srcY + e
//   dstY = b*srcX + d*srcY + f
export interface Affine { a: number; b: number; c: number; d: number; e: number; f: number }

// Parameters of an interactive free transform (all in document space).
export interface TransformParams {
  tx: number; ty: number;           // translation (doc px)
  scaleX: number; scaleY: number;   // scale about the pivot
  angle: number;                    // rotation about the pivot (radians)
  pivotX: number; pivotY: number;   // pivot (rotation/scale center), doc space
}

// Multiply two affines: returns m1 ∘ m2 (apply m2 first, then m1).
function mul(m1: Affine, m2: Affine): Affine {
  return {
    a: m1.a * m2.a + m1.c * m2.b,
    b: m1.b * m2.a + m1.d * m2.b,
    c: m1.a * m2.c + m1.c * m2.d,
    d: m1.b * m2.c + m1.d * m2.d,
    e: m1.a * m2.e + m1.c * m2.f + m1.e,
    f: m1.b * m2.e + m1.d * m2.f + m1.f,
  };
}

// Compose the forward matrix (src → dst) for the given params:
//   M = T(tx,ty) · T(pivot) · R(angle) · S(scaleX,scaleY) · T(-pivot)
// i.e. scale+rotate about the pivot, then translate.
export function composeTransform(p: TransformParams): Affine {
  const cos = Math.cos(p.angle), sin = Math.sin(p.angle);
  // Rotate·Scale (about origin).
  const rs: Affine = {
    a: cos * p.scaleX, b: sin * p.scaleX,
    c: -sin * p.scaleY, d: cos * p.scaleY,
    e: 0, f: 0,
  };
  const toPivot: Affine = { a: 1, b: 0, c: 0, d: 1, e: p.pivotX, f: p.pivotY };
  const fromPivot: Affine = { a: 1, b: 0, c: 0, d: 1, e: -p.pivotX, f: -p.pivotY };
  const translate: Affine = { a: 1, b: 0, c: 0, d: 1, e: p.tx, f: p.ty };
  return mul(translate, mul(toPivot, mul(rs, fromPivot)));
}

// Invert a 2x3 affine (dst → src). Returns identity if singular (degenerate
// scale) so a zero-scale transform doesn't blow up.
export function invertAffine(m: Affine): Affine {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const inv = 1 / det;
  const a = m.d * inv, b = -m.b * inv, c = -m.c * inv, d = m.a * inv;
  return { a, b, c, d, e: -(a * m.e + c * m.f), f: -(b * m.e + d * m.f) };
}

// Resample a document-sized buffer through a forward affine `fwd` (src → dst).
// For each destination pixel we map back via the inverse and sample the source
// with PREMULTIPLIED-alpha bilinear filtering (same as resamplePixels, so
// transparent edges don't fringe dark). Out-of-bounds samples are transparent.
// Returns a new document-sized ImageData; the source is not mutated.
export function resampleAffine(
  pixels: ImageData, w: number, h: number, fwd: Affine,
): ImageData {
  const inv = invertAffine(fwd);
  const out = new ImageData(w, h);
  const src = pixels.data;
  const dst = out.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Map dst pixel center back to source space.
      const dcx = x + 0.5, dcy = y + 0.5;
      const fx = inv.a * dcx + inv.c * dcy + inv.e - 0.5;
      const fy = inv.b * dcx + inv.d * dcy + inv.f - 0.5;
      let x0 = Math.floor(fx), y0 = Math.floor(fy);
      const wx = fx - x0, wy = fy - y0;
      const x1 = x0 + 1, y1 = y0 + 1;
      const d = (y * w + x) * 4;
      // Fully outside (with a 1px border for the interpolation) → transparent.
      if (x1 < 0 || y1 < 0 || x0 > w - 1 || y0 > h - 1) {
        dst[d] = dst[d + 1] = dst[d + 2] = dst[d + 3] = 0;
        continue;
      }
      // Clamp sample coords; out-of-range corners contribute 0 alpha via clamp
      // to an edge pixel — acceptable since the affine border is 1px AA.
      const cx0 = x0 < 0 ? 0 : x0 > w - 1 ? w - 1 : x0;
      const cx1 = x1 < 0 ? 0 : x1 > w - 1 ? w - 1 : x1;
      const cy0 = y0 < 0 ? 0 : y0 > h - 1 ? h - 1 : y0;
      const cy1 = y1 < 0 ? 0 : y1 > h - 1 ? h - 1 : y1;
      const p00 = (cy0 * w + cx0) * 4, p01 = (cy0 * w + cx1) * 4;
      const p10 = (cy1 * w + cx0) * 4, p11 = (cy1 * w + cx1) * 4;
      // Zero the weight of corners that fell outside the real buffer so the
      // edge fades to transparent instead of smearing the clamped edge pixel.
      const in00 = x0 >= 0 && x0 <= w - 1 && y0 >= 0 && y0 <= h - 1 ? 1 : 0;
      const in01 = x1 >= 0 && x1 <= w - 1 && y0 >= 0 && y0 <= h - 1 ? 1 : 0;
      const in10 = x0 >= 0 && x0 <= w - 1 && y1 >= 0 && y1 <= h - 1 ? 1 : 0;
      const in11 = x1 >= 0 && x1 <= w - 1 && y1 >= 0 && y1 <= h - 1 ? 1 : 0;
      const w00 = (1 - wx) * (1 - wy) * in00, w01 = wx * (1 - wy) * in01;
      const w10 = (1 - wx) * wy * in10, w11 = wx * wy * in11;
      const a00 = src[p00 + 3] / 255, a01 = src[p01 + 3] / 255;
      const a10 = src[p10 + 3] / 255, a11 = src[p11 + 3] / 255;
      const outA = a00 * w00 + a01 * w01 + a10 * w10 + a11 * w11;
      if (outA <= 0) { dst[d] = dst[d + 1] = dst[d + 2] = dst[d + 3] = 0; continue; }
      for (let c = 0; c < 3; c++) {
        const pm =
          src[p00 + c] * a00 * w00 + src[p01 + c] * a01 * w01 +
          src[p10 + c] * a10 * w10 + src[p11 + c] * a11 * w11;
        dst[d + c] = Math.round(pm / outA);
      }
      dst[d + 3] = Math.round(outA * 255);
    }
  }
  return out;
}

// Resample a selection mask through the same forward affine, so the marching
// ants follow the transformed pixels. Nearest-ish bilinear on coverage bytes.
export function transformMaskAffine(
  mask: Uint8Array, w: number, h: number, fwd: Affine,
): Uint8Array {
  const inv = invertAffine(fwd);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dcx = x + 0.5, dcy = y + 0.5;
      const fx = inv.a * dcx + inv.c * dcy + inv.e - 0.5;
      const fy = inv.b * dcx + inv.d * dcy + inv.f - 0.5;
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const wx = fx - x0, wy = fy - y0;
      const x1 = x0 + 1, y1 = y0 + 1;
      const s = (xx: number, yy: number) =>
        xx < 0 || yy < 0 || xx > w - 1 || yy > h - 1 ? 0 : mask[yy * w + xx];
      const v =
        s(x0, y0) * (1 - wx) * (1 - wy) + s(x1, y0) * wx * (1 - wy) +
        s(x0, y1) * (1 - wx) * wy + s(x1, y1) * wx * wy;
      out[y * w + x] = Math.round(v);
    }
  }
  return out;
}

// Transform a selection mask the same way as transformSelectedPixels, so the
// marching ants follow the rotated/flipped selection. Returns a new mask.
export function transformMask(
  mask: Uint8Array, w: number, h: number, op: PixelTransformOp,
): { data: Uint8Array; width: number; height: number } {
  const bbox = maskBBox(mask, w, h);
  const out = new Uint8Array(w * h);
  if (!bbox) return { data: out, width: w, height: h };
  const bw = bbox.maxX - bbox.minX + 1;
  const bh = bbox.maxY - bbox.minY + 1;
  const swap = op === 'cw' || op === 'ccw';
  const dw = swap ? bh : bw, dh = swap ? bw : bh;
  const cx = (bbox.minX + bbox.maxX) / 2, cy = (bbox.minY + bbox.maxY) / 2;
  const dOriginX = Math.round(cx - dw / 2);
  const dOriginY = Math.round(cy - dh / 2);
  for (let y = bbox.minY; y <= bbox.maxY; y++) {
    for (let x = bbox.minX; x <= bbox.maxX; x++) {
      const v = mask[y * w + x];
      if (v === 0) continue;
      const rp = transformPointInRect(x - bbox.minX, y - bbox.minY, bw, bh, op);
      const tx = dOriginX + rp.x, ty = dOriginY + rp.y;
      if (tx < 0 || ty < 0 || tx >= w || ty >= h) continue;
      out[ty * w + tx] = v;
    }
  }
  return { data: out, width: w, height: h };
}
