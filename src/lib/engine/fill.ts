import type { RGB } from './stroke';
import type { DirtyRect } from './stroke';

// Paint `color` onto pixel index `i`, respecting selection coverage: full
// coverage overwrites, partial coverage (feathered edges) blends over the
// existing pixel. Shared by the flood fill and the solid selection fill so
// both produce identical edges. `alpha` is the fill's own opacity (0..255).
function paintPixel(
  data: Uint8ClampedArray, i: number, cov: number,
  cr: number, cg: number, cb: number, alpha: number,
) {
  const p = i * 4;
  const sa = cov * (alpha / 255);
  if (sa >= 1) {
    data[p] = cr; data[p + 1] = cg; data[p + 2] = cb; data[p + 3] = 255;
    return;
  }
  const ia = 1 - sa;
  data[p] = Math.round(cr * sa + data[p] * ia);
  data[p + 1] = Math.round(cg * sa + data[p + 1] * ia);
  data[p + 2] = Math.round(cb * sa + data[p + 2] * ia);
  data[p + 3] = Math.round(alpha * sa + data[p + 3] * ia);
}

/**
 * Solid fill: overwrite an entire region with `color`, ignoring the existing
 * pixel colours (no flood/tolerance). Confined to the selection when `mask` is
 * given — every masked pixel is filled, blended by its coverage — otherwise the
 * whole layer is filled. Returns the dirty rect, or null if nothing was filled.
 */
export function solidFill(
  pixels: ImageData,
  width: number,
  height: number,
  color: RGB,
  alpha: number,
  mask: Uint8Array | null,
): DirtyRect | null {
  const data = pixels.data;
  const { r: cr, g: cg, b: cb } = color;

  if (!mask) {
    for (let i = 0; i < width * height; i++) paintPixel(data, i, 1, cr, cg, cb, alpha);
    return { minX: 0, minY: 0, maxX: width - 1, maxY: height - 1 };
  }

  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const m = mask[i];
      if (m === 0) continue;
      paintPixel(data, i, m / 255, cr, cg, cb, alpha);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  return { minX, minY, maxX, maxY };
}

/**
 * Paint-bucket flood fill.
 *
 * Starting from a seed pixel, spreads to 4-connected neighbours whose colour is
 * within `tolerance` of the seed colour, and paints them with `color`. When a
 * selection mask is supplied the flood is clipped to it (a pixel is only
 * fillable where mask[i] > 0), and the applied colour is scaled by the mask
 * coverage so feathered selection edges fade the fill the same way the brush
 * and rectangular fill do.
 *
 * Uses an iterative scanline flood so large regions don't blow the call stack.
 * Returns the dirty rect touched, or null if nothing was filled (seed outside
 * canvas, outside selection, or click landed on an already-matching pixel with
 * nothing to spread to).
 */
export function bucketFill(
  pixels: ImageData,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  color: RGB,
  tolerance: number,
  mask: Uint8Array | null,
): DirtyRect | null {
  const sx = Math.floor(seedX);
  const sy = Math.floor(seedY);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return null;
  // Can't seed outside the selection.
  if (mask && mask[sy * width + sx] === 0) return null;

  const data = pixels.data;
  const seedIdx = (sy * width + sx) * 4;
  const sr = data[seedIdx];
  const sg = data[seedIdx + 1];
  const sb = data[seedIdx + 2];
  const sa = data[seedIdx + 3];

  // Squared Euclidean distance in RGBA vs a squared tolerance threshold, so a
  // single knob covers colour and alpha differences without a sqrt per pixel.
  const tol = tolerance * tolerance * 4; // 4 channels
  const matches = (i: number): boolean => {
    const p = i * 4;
    const dr = data[p] - sr;
    const dg = data[p + 1] - sg;
    const db = data[p + 2] - sb;
    const da = data[p + 3] - sa;
    return dr * dr + dg * dg + db * db + da * da <= tol;
  };

  const visited = new Uint8Array(width * height);
  const { r: cr, g: cg, b: cb } = color;

  let minX = sx, minY = sy, maxX = sx, maxY = sy;
  let filled = false;

  const paint = (i: number) => {
    paintPixel(data, i, mask ? mask[i] / 255 : 1, cr, cg, cb, 255);
    filled = true;
  };

  // Scanline flood fill: push a seed, expand left/right along the row, then
  // scan the rows above and below for new seeds.
  const stack: number[] = [sx, sy];
  while (stack.length) {
    const y = stack.pop()!;
    let x = stack.pop()!;

    // Walk left to the start of the fillable run.
    let left = x;
    while (left >= 0 && fillable(left, y)) left--;
    left++;
    // Walk right to the end.
    let right = x;
    while (right < width && fillable(right, y)) right++;
    right--;
    if (left > right) continue;

    // Paint the run and record dirty bounds.
    for (let px = left; px <= right; px++) {
      const i = y * width + px;
      visited[i] = 1;
      paint(i);
    }
    if (left < minX) minX = left;
    if (right > maxX) maxX = right;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    // Seed the adjacent rows across the span just filled.
    seedRow(left, right, y - 1);
    seedRow(left, right, y + 1);
  }

  function fillable(x: number, y: number): boolean {
    const i = y * width + x;
    if (visited[i]) return false;
    if (mask && mask[i] === 0) return false;
    return matches(i);
  }

  function seedRow(left: number, right: number, y: number) {
    if (y < 0 || y >= height) return;
    let px = left;
    while (px <= right) {
      // Skip non-fillable pixels, then push the first fillable pixel of each
      // contiguous run in this row.
      while (px <= right && !fillable(px, y)) px++;
      if (px > right) break;
      stack.push(px, y);
      while (px <= right && fillable(px, y)) px++;
    }
  }

  if (!filled) return null;
  return { minX, minY, maxX, maxY };
}
