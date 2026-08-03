/**
 * Selection as a per-pixel coverage mask.
 *
 * A selection is one Uint8Array of length width*height, where each byte is the
 * "selected-ness" of that pixel: 0 = outside, 255 = fully inside, values in
 * between = partial (anti-aliased edges + feathering). Every selection shape —
 * rectangle, ellipse, feathered, inverted — reduces to this single
 * representation, so downstream code (brush, fill, marching ants) only ever
 * deals with a mask, never with shape-specific geometry.
 *
 * Drawing operations multiply their per-pixel coverage by mask[i]/255, which
 * makes "draw only inside the selection" and soft feathered edges fall out of
 * the same math the brush already uses for anti-aliasing.
 */

export interface SelectionMask {
  data: Uint8Array; // length = width * height, 0..255 coverage
  width: number;
  height: number;
}

// A closed selection is considered "active" once at least one pixel is
// non-zero; a fully-zero mask is treated as no selection (null) by the store.
export function isEmpty(mask: SelectionMask): boolean {
  const d = mask.data;
  for (let i = 0; i < d.length; i++) if (d[i] !== 0) return false;
  return true;
}

export function createMask(width: number, height: number): SelectionMask {
  return { data: new Uint8Array(width * height), width, height };
}

export function selectAll(width: number, height: number): SelectionMask {
  const mask = createMask(width, height);
  mask.data.fill(255);
  return mask;
}

// How a newly-drawn selection combines with the existing one.
//   'new'      — replace (default)
//   'add'      — union: max coverage of the two
//   'subtract' — remove the new region from the existing one
//   'intersect'— keep only the overlap: min coverage
export type SelectionOp = 'new' | 'add' | 'subtract' | 'intersect';

// Combine an incoming selection mask with the current one per `op`, returning a
// new mask. `base` is null when nothing is currently selected. Coverage is
// treated as 0..255 so partial/feathered edges combine smoothly (union = max,
// subtract scales the base down by how much the incoming mask covers, etc.).
export function combineMasks(
  base: SelectionMask | null, incoming: SelectionMask, op: SelectionOp,
): SelectionMask {
  if (op === 'new' || !base) {
    // Subtract/intersect from an empty base yields nothing selected.
    if (op === 'subtract' || op === 'intersect') return createMask(incoming.width, incoming.height);
    return incoming;
  }
  const out = createMask(incoming.width, incoming.height);
  const a = base.data, b = incoming.data, d = out.data;
  for (let i = 0; i < d.length; i++) {
    const av = a[i], bv = b[i];
    switch (op) {
      case 'add':       d[i] = av > bv ? av : bv; break;
      case 'subtract':  d[i] = Math.round(av * (1 - bv / 255)); break;
      case 'intersect': d[i] = av < bv ? av : bv; break;
    }
  }
  return out;
}

// Invert coverage in place-ish (returns a new mask): selected <-> unselected,
// preserving partial/feathered values (255 - v).
export function invert(mask: SelectionMask): SelectionMask {
  const out = createMask(mask.width, mask.height);
  const src = mask.data;
  const dst = out.data;
  for (let i = 0; i < src.length; i++) dst[i] = 255 - src[i];
  return out;
}

// Translate a selection mask by (dx, dy) document pixels, returning a new mask.
// Coverage shifted off-canvas is dropped; vacated area becomes unselected.
// Used so the marching ants follow the pixels when a selection is moved.
export function shift(mask: SelectionMask, dx: number, dy: number): SelectionMask {
  dx = Math.round(dx);
  dy = Math.round(dy);
  const { width, height } = mask;
  const out = createMask(width, height);
  for (let y = 0; y < height; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= height) continue;
    for (let x = 0; x < width; x++) {
      const sx = x - dx;
      if (sx < 0 || sx >= width) continue;
      out.data[y * width + x] = mask.data[sy * width + sx];
    }
  }
  return out;
}

// smoothstep(0,1,t) — same falloff curve used by the brush, for consistent
// soft edges between the selection tools and the paint tools.
function smoothstep(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

/**
 * Rasterize an axis-aligned rectangle into a mask.
 *
 * Coordinates are in document space and may be fractional / unordered. Feather
 * (in px) softens the transition band symmetrically around the geometric edge
 * using a signed-distance falloff, matching PS's feathered-marquee look.
 */
export function rasterizeRect(
  width: number, height: number,
  x0: number, y0: number, x1: number, y1: number,
  feather = 0,
): SelectionMask {
  const mask = createMask(width, height);
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  if (right - left < 0.5 || bottom - top < 0.5) return mask;

  const f = Math.max(0, feather);
  // Only scan the affected region (rect grown by the feather band + 1px AA).
  const pad = Math.ceil(f) + 1;
  const minX = Math.max(0, Math.floor(left) - pad);
  const maxX = Math.min(width - 1, Math.ceil(right) + pad);
  const minY = Math.max(0, Math.floor(top) - pad);
  const maxY = Math.min(height - 1, Math.ceil(bottom) + pad);
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  const halfW = (right - left) / 2;
  const halfH = (bottom - top) / 2;

  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      // Sample at pixel center. Signed distance to the rect edge: negative
      // inside, positive outside (max over the two axes).
      const dx = Math.abs(px + 0.5 - cx) - halfW;
      const dy = Math.abs(py + 0.5 - cy) - halfH;
      const sd = Math.max(dx, dy);
      mask.data[py * width + px] = edgeCoverage(sd, f);
    }
  }
  return mask;
}

/**
 * Rasterize an ellipse inscribed in the given (unordered) bounding box.
 * Feather softens the elliptical edge the same way as the rectangle.
 */
export function rasterizeEllipse(
  width: number, height: number,
  x0: number, y0: number, x1: number, y1: number,
  feather = 0,
): SelectionMask {
  const mask = createMask(width, height);
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const top = Math.min(y0, y1);
  const bottom = Math.max(y0, y1);
  const rx = (right - left) / 2;
  const ry = (bottom - top) / 2;
  if (rx < 0.25 || ry < 0.25) return mask;

  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  const f = Math.max(0, feather);
  const pad = Math.ceil(f) + 1;
  const minX = Math.max(0, Math.floor(left) - pad);
  const maxX = Math.min(width - 1, Math.ceil(right) + pad);
  const minY = Math.max(0, Math.floor(top) - pad);
  const maxY = Math.min(height - 1, Math.ceil(bottom) + pad);
  // Smallest radius sets the px scale for converting the normalized ellipse
  // value into an approximate signed distance in pixels.
  const minR = Math.min(rx, ry);

  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      const nx = (px + 0.5 - cx) / rx;
      const ny = (py + 0.5 - cy) / ry;
      const r = Math.hypot(nx, ny); // 1.0 exactly on the ellipse boundary
      // Approximate signed distance in px: (r - 1) scaled by the local radius.
      const sd = (r - 1) * minR;
      mask.data[py * width + px] = edgeCoverage(sd, f);
    }
  }
  return mask;
}

/**
 * Rasterize a freehand polygon (lasso) into a selection mask.
 *
 * `pts` is a flat [x0,y0, x1,y1, ...] list of document-space points; the path
 * is implicitly closed. Uses the even-odd rule via horizontal scanline
 * crossings. Edges get a hard 1px boundary (no feather) — a lasso is a rough
 * freehand selection, so anti-aliasing the jagged path adds little.
 */
export function rasterizePolygon(
  width: number, height: number, pts: number[],
): SelectionMask {
  const mask = createMask(width, height);
  const n = pts.length / 2;
  if (n < 3) return mask;

  // Bounding box to limit the scan.
  let minY = height, maxY = 0;
  for (let i = 0; i < n; i++) {
    const y = pts[i * 2 + 1];
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  minY = Math.max(0, Math.floor(minY));
  maxY = Math.min(height - 1, Math.ceil(maxY));

  const xs: number[] = [];
  for (let y = minY; y <= maxY; y++) {
    const yc = y + 0.5; // sample at pixel center
    xs.length = 0;
    // Collect x-crossings of the scanline with each polygon edge.
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = pts[i * 2 + 1], yj = pts[j * 2 + 1];
      const xi = pts[i * 2], xj = pts[j * 2];
      if ((yi <= yc && yj > yc) || (yj <= yc && yi > yc)) {
        const t = (yc - yi) / (yj - yi);
        xs.push(xi + t * (xj - xi));
      }
    }
    xs.sort((a, b) => a - b);
    // Fill spans between crossing pairs.
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.round(xs[k]));
      const xEnd = Math.min(width - 1, Math.round(xs[k + 1]) - 1);
      for (let x = xStart; x <= xEnd; x++) mask.data[y * width + x] = 255;
    }
  }
  return mask;
}

/**
 * Magic-wand selection: flood from a seed pixel, selecting all 4-connected
 * pixels whose color is within `tolerance` of the seed. Returns a mask with
 * selected pixels at 255. Reuses the same squared-RGBA-distance metric and
 * scanline flood as the paint bucket, but writes coverage instead of color.
 */
export function magicWandSelect(
  pixels: Uint8ClampedArray, width: number, height: number,
  seedX: number, seedY: number, tolerance: number, contiguous = true,
): SelectionMask {
  const mask = createMask(width, height);
  const sx = Math.floor(seedX), sy = Math.floor(seedY);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return mask;

  const seed = (sy * width + sx) * 4;
  const sr = pixels[seed], sg = pixels[seed + 1], sb = pixels[seed + 2], sa = pixels[seed + 3];
  const tol = tolerance * tolerance * 4;
  const out = mask.data;

  // Non-contiguous: select every pixel in the image within tolerance, ignoring
  // connectivity (PS's "Contiguous" checkbox off).
  if (!contiguous) {
    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      const dr = pixels[p] - sr, dg = pixels[p + 1] - sg;
      const db = pixels[p + 2] - sb, da = pixels[p + 3] - sa;
      if (dr * dr + dg * dg + db * db + da * da <= tol) out[i] = 255;
    }
    return mask;
  }

  const selectable = (x: number, y: number): boolean => {
    const i = y * width + x;
    if (out[i]) return false; // already selected
    const p = i * 4;
    const dr = pixels[p] - sr, dg = pixels[p + 1] - sg;
    const db = pixels[p + 2] - sb, da = pixels[p + 3] - sa;
    return dr * dr + dg * dg + db * db + da * da <= tol;
  };

  const stack: number[] = [sx, sy];
  while (stack.length) {
    const y = stack.pop()!;
    const x = stack.pop()!;
    let left = x;
    while (left >= 0 && selectable(left, y)) left--;
    left++;
    let right = x;
    while (right < width && selectable(right, y)) right++;
    right--;
    if (left > right) continue;
    for (let px = left; px <= right; px++) out[y * width + px] = 255;
    for (const ny of [y - 1, y + 1]) {
      if (ny < 0 || ny >= height) continue;
      let px = left;
      while (px <= right) {
        while (px <= right && !selectable(px, ny)) px++;
        if (px > right) break;
        stack.push(px, ny);
        while (px <= right && selectable(px, ny)) px++;
      }
    }
  }
  return mask;
}

// Convert a signed distance to the shape edge (negative = inside) into an
// 0..255 coverage byte. With no feather this is a 1px anti-aliased edge; with
// feather f the transition band spans roughly [-f, +f] around the edge.
function edgeCoverage(sd: number, feather: number): number {
  if (feather > 0) {
    // t goes 1 (well inside) -> 0 (well outside) across the feather band.
    const t = 0.5 - sd / (2 * feather);
    return Math.round(smoothstep(t) * 255);
  }
  // Hard-ish edge with 1px anti-aliasing: cover based on sub-pixel distance.
  if (sd <= -0.5) return 255;
  if (sd >= 0.5) return 0;
  return Math.round((0.5 - sd) * 255);
}

/**
 * Extract selection boundary segments for the marching-ants overlay.
 *
 * Uses a simple threshold (mask >= 128 counts as "selected") and emits a line
 * segment on every edge between a selected and an unselected pixel. Segments
 * are in document-pixel coordinates; the overlay transforms them by the view.
 * Returns a flat [x0,y0,x1,y1, ...] array for cheap iteration.
 */
export function boundarySegments(mask: SelectionMask): Float32Array {
  const { data, width, height } = mask;
  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && data[y * width + x] >= 128;

  // Collect unit boundary edges, then merge collinear runs so the overlay
  // strokes a handful of long segments (e.g. 4 for a rectangle) instead of
  // thousands of 1px edges — cheap to rebuild every animation frame.
  // Vertical edges keyed by column x -> set of y (edge spans y..y+1).
  const vCols = new Map<number, number[]>();
  // Horizontal edges keyed by row y -> set of x (edge spans x..x+1).
  const hRows = new Map<number, number[]>();
  const pushV = (x: number, y: number) => {
    let a = vCols.get(x); if (!a) vCols.set(x, a = []); a.push(y);
  };
  const pushH = (y: number, x: number) => {
    let a = hRows.get(y); if (!a) hRows.set(y, a = []); a.push(x);
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!inside(x, y)) continue;
      if (!inside(x - 1, y)) pushV(x, y);       // left edge
      if (!inside(x + 1, y)) pushV(x + 1, y);   // right edge
      if (!inside(x, y - 1)) pushH(y, x);       // top edge
      if (!inside(x, y + 1)) pushH(y + 1, x);   // bottom edge
    }
  }

  const segs: number[] = [];
  // Merge contiguous vertical edges within each column into runs.
  for (const [x, ys] of vCols) {
    ys.sort((a, b) => a - b);
    let start = ys[0], prev = ys[0];
    for (let i = 1; i <= ys.length; i++) {
      if (i < ys.length && ys[i] === prev + 1) { prev = ys[i]; continue; }
      segs.push(x, start, x, prev + 1);
      if (i < ys.length) { start = ys[i]; prev = ys[i]; }
    }
  }
  // Merge contiguous horizontal edges within each row into runs.
  for (const [y, xs] of hRows) {
    xs.sort((a, b) => a - b);
    let start = xs[0], prev = xs[0];
    for (let i = 1; i <= xs.length; i++) {
      if (i < xs.length && xs[i] === prev + 1) { prev = xs[i]; continue; }
      segs.push(start, y, prev + 1, y);
      if (i < xs.length) { start = xs[i]; prev = xs[i]; }
    }
  }
  return new Float32Array(segs);
}
