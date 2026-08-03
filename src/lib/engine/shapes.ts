import { SRGB_TO_LINEAR, linearToSrgbByte } from './color';
import type { RGB, DirtyRect } from './stroke';

/**
 * Parametric bitmap shape rasterizer (需求8/9): line, rectangle, rounded
 * rectangle, ellipse/circle, and cubic Bézier curves. Each shape can be
 * stroked (line style/width) and, for closed shapes, filled. Anti-aliasing and
 * compositing mirror StrokeSession: per-pixel coverage from a signed-distance
 * field, composited source-over in LINEAR light so edges don't darken.
 *
 * Shared by interactive drawing (Canvas.svelte) and scripted commands
 * (draw_shape / draw_curve) so results are identical regardless of caller.
 */

export type ShapeKind = 'line' | 'rect' | 'roundRect' | 'ellipse';
export type LineStyle = 'solid' | 'dashed' | 'dotted';

export interface ShapeStyle {
  stroke: boolean;
  strokeColor: RGB;
  strokeWidth: number;      // px
  strokeAlpha?: number;     // 0..1, default 1
  lineStyle?: LineStyle;    // solid (default) / dashed / dotted
  fill: boolean;
  fillColor: RGB;
  fillAlpha?: number;       // 0..1, default 1
  mask?: Uint8Array | null; // selection mask (length w*h, 0..255)
}

// A shape's geometry in document space. For line/rect/roundRect/ellipse the
// (x0,y0)-(x1,y1) is the bounding box; radius applies to roundRect.
export interface ShapeSpec {
  kind: ShapeKind;
  x0: number; y0: number; x1: number; y1: number;
  radius?: number;          // roundRect corner radius (px)
}

// A cubic Bézier path: a flat list of on-curve anchors with in/out control
// handles. Points are [{x,y, cx?,cy?}] — here we take explicit segments.
export interface BezierSpec {
  points: { x: number; y: number }[]; // control polygon flattened per segment
  closed?: boolean;
}

// ---- SDF helpers (all in document-pixel space) --------------------------

function sdBox(px: number, py: number, cx: number, cy: number, hx: number, hy: number): number {
  const qx = Math.abs(px - cx) - hx;
  const qy = Math.abs(py - cy) - hy;
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0);
}

function sdRoundBox(px: number, py: number, cx: number, cy: number, hx: number, hy: number, r: number): number {
  r = Math.max(0, Math.min(r, Math.min(hx, hy)));
  const qx = Math.abs(px - cx) - hx + r;
  const qy = Math.abs(py - cy) - hy + r;
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(ox, oy) - r;
}

// Approximate ellipse SDF (good enough for AA): scale into unit circle space.
function sdEllipse(px: number, py: number, cx: number, cy: number, rx: number, ry: number): number {
  rx = Math.max(0.0001, rx); ry = Math.max(0.0001, ry);
  const nx = (px - cx) / rx, ny = (py - cy) / ry;
  const k = Math.hypot(nx, ny);
  return (k - 1) * Math.min(rx, ry);
}

function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const pax = px - ax, pay = py - ay;
  const bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay || 1)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

// ---- Compositing --------------------------------------------------------

// Source-over one color (with alpha) onto a base RGBA byte tuple, in linear
// light. Mutates the 4-length `out` byte array.
function overLinear(
  baseR: number, baseG: number, baseB: number, baseA: number,
  lr: number, lg: number, lb: number, sa: number,
  out: number[],
) {
  if (sa <= 0) { out[0] = baseR; out[1] = baseG; out[2] = baseB; out[3] = baseA; return; }
  const ba = baseA / 255;
  const outA = sa + ba * (1 - sa);
  if (outA <= 0) { out[0] = out[1] = out[2] = out[3] = 0; return; }
  const inv = 1 / outA;
  const bw = ba * (1 - sa);
  out[0] = linearToSrgbByte((lr * sa + SRGB_TO_LINEAR[baseR] * bw) * inv);
  out[1] = linearToSrgbByte((lg * sa + SRGB_TO_LINEAR[baseG] * bw) * inv);
  out[2] = linearToSrgbByte((lb * sa + SRGB_TO_LINEAR[baseB] * bw) * inv);
  out[3] = Math.round(outA * 255);
}

// Dashed/dotted gating along a parameter t (px position along the outline).
function dashOn(style: LineStyle | undefined, t: number, strokeWidth: number): boolean {
  if (!style || style === 'solid') return true;
  const period = style === 'dotted' ? strokeWidth * 2 : strokeWidth * 4;
  const on = style === 'dotted' ? strokeWidth : strokeWidth * 2;
  return (t % period) < on;
}

// ---- Public rasterizers -------------------------------------------------

// Rasterize a shape into `pixels` (mutates in place). Returns the dirty rect
// (or null if nothing drawn). Composites fill first, then stroke on top.
export function rasterizeShape(
  pixels: ImageData, width: number, height: number,
  spec: ShapeSpec, style: ShapeStyle,
): DirtyRect | null {
  const data = pixels.data;
  const mask = style.mask;
  const hw = Math.max(0.5, style.strokeWidth / 2);

  const cx = (spec.x0 + spec.x1) / 2, cy = (spec.y0 + spec.y1) / 2;
  const hx = Math.abs(spec.x1 - spec.x0) / 2, hy = Math.abs(spec.y1 - spec.y0) / 2;

  // Signed distance to the shape's boundary (negative inside filled shapes).
  const isClosed = spec.kind !== 'line';
  const sdf = (px: number, py: number): number => {
    switch (spec.kind) {
      case 'rect': return sdBox(px, py, cx, cy, hx, hy);
      case 'roundRect': return sdRoundBox(px, py, cx, cy, hx, hy, spec.radius ?? 0);
      case 'ellipse': return sdEllipse(px, py, cx, cy, hx, hy);
      case 'line': return sdSegment(px, py, spec.x0, spec.y0, spec.x1, spec.y1);
    }
  };

  // Bounding box of affected pixels (shape bbox grown by stroke half-width + AA).
  const pad = Math.ceil(hw + 2);
  const minX = Math.max(0, Math.floor(Math.min(spec.x0, spec.x1) - pad));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(spec.x0, spec.x1) + pad));
  const minY = Math.max(0, Math.floor(Math.min(spec.y0, spec.y1) - pad));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(spec.y0, spec.y1) + pad));
  if (maxX < minX || maxY < minY) return null;

  const fillL = style.fill ? {
    r: SRGB_TO_LINEAR[style.fillColor.r], g: SRGB_TO_LINEAR[style.fillColor.g], b: SRGB_TO_LINEAR[style.fillColor.b],
    a: style.fillAlpha ?? 1,
  } : null;
  const strokeL = style.stroke ? {
    r: SRGB_TO_LINEAR[style.strokeColor.r], g: SRGB_TO_LINEAR[style.strokeColor.g], b: SRGB_TO_LINEAR[style.strokeColor.b],
    a: style.strokeAlpha ?? 1,
  } : null;

  const out: number[] = [0, 0, 0, 0];
  for (let py = minY; py <= maxY; py++) {
    for (let px = minX; px <= maxX; px++) {
      const d = sdf(px + 0.5, py + 0.5);
      // Fill coverage: inside the shape (d < 0), AA over 1px at the edge.
      let covFill = 0;
      if (fillL && isClosed) covFill = Math.max(0, Math.min(1, 0.5 - d));
      // Stroke coverage: within halfWidth of the boundary.
      let covStroke = 0;
      if (strokeL) covStroke = Math.max(0, Math.min(1, 0.5 - (Math.abs(d) - hw)));
      if (covFill <= 0 && covStroke <= 0) continue;

      const i = py * width + px;
      const m = mask ? mask[i] / 255 : 1;
      if (m <= 0) continue;
      const p = i * 4;

      let br = data[p], bg = data[p + 1], bb = data[p + 2], ba = data[p + 3];
      if (fillL && covFill > 0) {
        overLinear(br, bg, bb, ba, fillL.r, fillL.g, fillL.b, covFill * fillL.a * m, out);
        br = out[0]; bg = out[1]; bb = out[2]; ba = out[3];
      }
      if (strokeL && covStroke > 0) {
        overLinear(br, bg, bb, ba, strokeL.r, strokeL.g, strokeL.b, covStroke * strokeL.a * m, out);
        br = out[0]; bg = out[1]; bb = out[2]; ba = out[3];
      }
      data[p] = br; data[p + 1] = bg; data[p + 2] = bb; data[p + 3] = ba;
    }
  }
  return { minX, minY, maxX, maxY };
}

// Flatten a cubic Bézier (p0,c1,c2,p3) into line points via adaptive steps.
function flattenCubic(
  p0: [number, number], c1: [number, number], c2: [number, number], p3: [number, number],
  out: [number, number][],
) {
  // Step count from a rough chord+control-net length.
  const approx = Math.hypot(c1[0] - p0[0], c1[1] - p0[1]) + Math.hypot(c2[0] - c1[0], c2[1] - c1[1]) + Math.hypot(p3[0] - c2[0], p3[1] - c2[1]);
  const steps = Math.max(8, Math.min(256, Math.ceil(approx / 3)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, mt = 1 - t;
    const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, dd = t * t * t;
    out.push([
      a * p0[0] + b * c1[0] + c * c2[0] + dd * p3[0],
      a * p0[1] + b * c1[1] + c * c2[1] + dd * p3[1],
    ]);
  }
}

// Rasterize a poly-Bézier stroke. `points` is a flat control list: anchor,
// control, control, anchor, control, control, anchor, … (length 3n+1). Only
// stroked (curves aren't filled here). Returns the dirty rect.
export function rasterizeBezier(
  pixels: ImageData, width: number, height: number,
  spec: BezierSpec, style: ShapeStyle,
): DirtyRect | null {
  const pts = spec.points;
  if (pts.length < 2) return null;

  // Build the flattened polyline.
  const poly: [number, number][] = [[pts[0].x, pts[0].y]];
  if (pts.length >= 4) {
    for (let i = 0; i + 3 < pts.length; i += 3) {
      flattenCubic(
        [pts[i].x, pts[i].y], [pts[i + 1].x, pts[i + 1].y],
        [pts[i + 2].x, pts[i + 2].y], [pts[i + 3].x, pts[i + 3].y], poly,
      );
    }
  } else {
    // Just two points → straight segment.
    poly.push([pts[1].x, pts[1].y]);
  }
  if (spec.closed) poly.push([pts[0].x, pts[0].y]);

  const data = pixels.data;
  const mask = style.mask;
  const hw = Math.max(0.5, style.strokeWidth / 2);
  const strokeL = {
    r: SRGB_TO_LINEAR[style.strokeColor.r], g: SRGB_TO_LINEAR[style.strokeColor.g], b: SRGB_TO_LINEAR[style.strokeColor.b],
    a: style.strokeAlpha ?? 1,
  };

  // Precompute cumulative length per segment for dash gating.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const pad = Math.ceil(hw + 2);
  minX = Math.max(0, Math.floor(minX - pad)); maxX = Math.min(width - 1, Math.ceil(maxX + pad));
  minY = Math.max(0, Math.floor(minY - pad)); maxY = Math.min(height - 1, Math.ceil(maxY + pad));
  if (maxX < minX || maxY < minY) return null;

  // Cumulative + per-segment length for dash gating.
  const segLen: number[] = [];
  let cum = 0;
  for (let s = 0; s + 1 < poly.length; s++) {
    segLen.push(cum);
    cum += Math.hypot(poly[s + 1][0] - poly[s][0], poly[s + 1][1] - poly[s][1]);
  }

  // Instead of testing every pixel against every segment (O(bboxArea × segs)),
  // scatter each segment into scratch buffers over only its own local box, and
  // keep the nearest-segment distance/dash-t per pixel. One composite pass then
  // reads the buffers — so overlapping segments still composite once per pixel
  // (joins don't darken), matching the old min-over-segments behaviour.
  const bufW = maxX - minX + 1, bufH = maxY - minY + 1;
  const bestDist = new Float32Array(bufW * bufH).fill(Infinity);
  const bestT = new Float32Array(bufW * bufH);

  for (let s = 0; s + 1 < poly.length; s++) {
    const ax = poly[s][0], ay = poly[s][1], bx = poly[s + 1][0], by = poly[s + 1][1];
    const bax = bx - ax, bay = by - ay;
    const denom = bax * bax + bay * bay || 1;
    const len = Math.hypot(bax, bay);
    const base = segLen[s];
    // This segment can only affect pixels within hw+AA of its own bbox.
    const sMinX = Math.max(minX, Math.floor(Math.min(ax, bx) - pad));
    const sMaxX = Math.min(maxX, Math.ceil(Math.max(ax, bx) + pad));
    const sMinY = Math.max(minY, Math.floor(Math.min(ay, by) - pad));
    const sMaxY = Math.min(maxY, Math.ceil(Math.max(ay, by) + pad));
    for (let py = sMinY; py <= sMaxY; py++) {
      const fy = py + 0.5;
      const rowOff = (py - minY) * bufW;
      for (let px = sMinX; px <= sMaxX; px++) {
        const fx = px + 0.5;
        const pax = fx - ax, pay = fy - ay;
        const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom));
        const dd = Math.hypot(pax - bax * h, pay - bay * h);
        const bi = rowOff + (px - minX);
        if (dd < bestDist[bi]) { bestDist[bi] = dd; bestT[bi] = base + h * len; }
      }
    }
  }

  // Single composite pass over the touched pixels.
  const out: number[] = [0, 0, 0, 0];
  for (let py = minY; py <= maxY; py++) {
    const rowOff = (py - minY) * bufW;
    for (let px = minX; px <= maxX; px++) {
      const bi = rowOff + (px - minX);
      const best = bestDist[bi];
      if (best === Infinity) continue;
      const cov = Math.max(0, Math.min(1, 0.5 - (best - hw)));
      if (cov <= 0) continue;
      if (!dashOn(style.lineStyle, bestT[bi], style.strokeWidth)) continue;
      const i = py * width + px;
      const m = mask ? mask[i] / 255 : 1;
      if (m <= 0) continue;
      const p = i * 4;
      overLinear(data[p], data[p + 1], data[p + 2], data[p + 3], strokeL.r, strokeL.g, strokeL.b, cov * strokeL.a * m, out);
      data[p] = out[0]; data[p + 1] = out[1]; data[p + 2] = out[2]; data[p + 3] = out[3];
    }
  }
  return { minX, minY, maxX, maxY };
}
