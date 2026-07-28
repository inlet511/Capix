/**
 * Image adjustments (需求9) — destructive, operating directly on a layer's
 * document-sized RGBA buffer in sRGB (gamma) space, matching Photoshop's
 * behavior for these controls.
 *
 * Every function mutates `img` in place and respects an optional selection mask
 * the same way solidFill/stroke do: the adjusted result is blended toward the
 * original by mask[i]/255, so adjustments stay inside the selection and fade
 * across feathered edges. LUT-based adjustments share `applyLUT`.
 */

type Mask = Uint8Array | null | undefined;

// Blend adjusted channel value toward original by mask coverage.
// cov=1 → full adjust, cov=0 → original.
function mix(orig: number, adj: number, cov: number): number {
  return orig + (adj - orig) * cov;
}

// Apply per-channel 256-entry LUTs to RGB (alpha untouched), respecting mask.
export function applyLUT(
  img: ImageData, lutR: Uint8Array, lutG: Uint8Array, lutB: Uint8Array, mask?: Mask,
): void {
  const d = img.data;
  const n = img.width * img.height;
  for (let i = 0; i < n; i++) {
    const cov = mask ? mask[i] / 255 : 1;
    if (cov === 0) continue;
    const p = i * 4;
    if (cov === 1) {
      d[p] = lutR[d[p]]; d[p + 1] = lutG[d[p + 1]]; d[p + 2] = lutB[d[p + 2]];
    } else {
      d[p] = mix(d[p], lutR[d[p]], cov);
      d[p + 1] = mix(d[p + 1], lutG[d[p + 1]], cov);
      d[p + 2] = mix(d[p + 2], lutB[d[p + 2]], cov);
    }
  }
}

function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

// ---- Brightness / Contrast ------------------------------------------------
// brightness: -100..100 (added as -128..128); contrast: -100..100.
export function brightnessContrastLUT(brightness: number, contrast: number): Uint8Array {
  const lut = new Uint8Array(256);
  const b = (brightness / 100) * 128;
  // Standard contrast factor.
  const c = contrast / 100;
  const factor = (259 * (c * 255 + 255)) / (255 * (259 - c * 255));
  for (let i = 0; i < 256; i++) {
    let v = factor * (i - 128) + 128 + b;
    lut[i] = clamp8(Math.round(v));
  }
  return lut;
}

export function brightnessContrast(
  img: ImageData, brightness: number, contrast: number, mask?: Mask,
): void {
  const lut = brightnessContrastLUT(brightness, contrast);
  applyLUT(img, lut, lut, lut, mask);
}

// ---- Levels ----------------------------------------------------------------
// inBlack/inWhite 0..255, gamma 0.1..9.99, outBlack/outWhite 0..255.
export function levelsLUT(
  inBlack: number, inWhite: number, gamma: number,
  outBlack: number, outWhite: number,
): Uint8Array {
  const lut = new Uint8Array(256);
  const inRange = Math.max(1, inWhite - inBlack);
  const invGamma = 1 / gamma;
  for (let i = 0; i < 256; i++) {
    let v = (i - inBlack) / inRange;
    v = Math.max(0, Math.min(1, v));
    v = Math.pow(v, invGamma);
    v = outBlack + v * (outWhite - outBlack);
    lut[i] = clamp8(Math.round(v));
  }
  return lut;
}

export function levels(
  img: ImageData, inBlack: number, inWhite: number, gamma: number,
  outBlack: number, outWhite: number, mask?: Mask,
): void {
  const lut = levelsLUT(inBlack, inWhite, gamma, outBlack, outWhite);
  applyLUT(img, lut, lut, lut, mask);
}

// ---- Curves ----------------------------------------------------------------
// Apply a caller-supplied 256-entry LUT (built from the curve editor's spline)
// to all channels.
export function curves(img: ImageData, lut: Uint8Array, mask?: Mask): void {
  applyLUT(img, lut, lut, lut, mask);
}

// ---- Exposure --------------------------------------------------------------
// exposure in stops (-5..5): multiply linear light by 2^stops. Done in linear
// space then back to sRGB via the shared tables.
import { SRGB_TO_LINEAR, linearToSrgbByte } from './color';
export function exposureLUT(stops: number): Uint8Array {
  const lut = new Uint8Array(256);
  const mul = Math.pow(2, stops);
  for (let i = 0; i < 256; i++) {
    const lin = SRGB_TO_LINEAR[i] * mul;
    lut[i] = linearToSrgbByte(Math.min(1, Math.max(0, lin)));
  }
  return lut;
}
export function exposure(img: ImageData, stops: number, mask?: Mask): void {
  const lut = exposureLUT(stops);
  applyLUT(img, lut, lut, lut, mask);
}

// ---- Invert ----------------------------------------------------------------
export function invert(img: ImageData, mask?: Mask): void {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = 255 - i;
  applyLUT(img, lut, lut, lut, mask);
}

// ---- Threshold -------------------------------------------------------------
// Luminance >= level → white, else black.
export function threshold(img: ImageData, level: number, mask?: Mask): void {
  const d = img.data;
  const n = img.width * img.height;
  for (let i = 0; i < n; i++) {
    const cov = mask ? mask[i] / 255 : 1;
    if (cov === 0) continue;
    const p = i * 4;
    const lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    const v = lum >= level ? 255 : 0;
    d[p] = mix(d[p], v, cov);
    d[p + 1] = mix(d[p + 1], v, cov);
    d[p + 2] = mix(d[p + 2], v, cov);
  }
}

// ---- Saturation ------------------------------------------------------------
// amount -100..100. Blends each pixel toward its luminance (grayscale).
export function saturation(img: ImageData, amount: number, mask?: Mask): void {
  const d = img.data;
  const n = img.width * img.height;
  const s = 1 + amount / 100; // 0 = gray, 2 = double
  for (let i = 0; i < n; i++) {
    const cov = mask ? mask[i] / 255 : 1;
    if (cov === 0) continue;
    const p = i * 4;
    const lum = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    const nr = clamp8(lum + (d[p] - lum) * s);
    const ng = clamp8(lum + (d[p + 1] - lum) * s);
    const nb = clamp8(lum + (d[p + 2] - lum) * s);
    d[p] = mix(d[p], nr, cov);
    d[p + 1] = mix(d[p + 1], ng, cov);
    d[p + 2] = mix(d[p + 2], nb, cov);
  }
}

// ---- Color Balance ---------------------------------------------------------
// r/g/b shifts -100..100, added proportionally. Simple midtone-ish shift.
export function colorBalance(
  img: ImageData, rShift: number, gShift: number, bShift: number, mask?: Mask,
): void {
  const d = img.data;
  const n = img.width * img.height;
  const rs = (rShift / 100) * 128;
  const gs = (gShift / 100) * 128;
  const bs = (bShift / 100) * 128;
  for (let i = 0; i < n; i++) {
    const cov = mask ? mask[i] / 255 : 1;
    if (cov === 0) continue;
    const p = i * 4;
    d[p] = mix(d[p], clamp8(d[p] + rs), cov);
    d[p + 1] = mix(d[p + 1], clamp8(d[p + 1] + gs), cov);
    d[p + 2] = mix(d[p + 2], clamp8(d[p + 2] + bs), cov);
  }
}

// ---- Black & White ---------------------------------------------------------
// Convert to grayscale by luminance.
export function blackWhite(img: ImageData, mask?: Mask): void {
  const d = img.data;
  const n = img.width * img.height;
  for (let i = 0; i < n; i++) {
    const cov = mask ? mask[i] / 255 : 1;
    if (cov === 0) continue;
    const p = i * 4;
    const lum = clamp8(Math.round(0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]));
    d[p] = mix(d[p], lum, cov);
    d[p + 1] = mix(d[p + 1], lum, cov);
    d[p + 2] = mix(d[p + 2], lum, cov);
  }
}

// ---- Histogram (for the levels/curves UI) ----------------------------------
// Luminance histogram (256 bins) over the whole image or selection.
export function luminanceHistogram(img: ImageData, mask?: Mask): Uint32Array {
  const hist = new Uint32Array(256);
  const d = img.data;
  const n = img.width * img.height;
  for (let i = 0; i < n; i++) {
    if (mask && mask[i] === 0) continue;
    if (d[i * 4 + 3] === 0) continue; // skip fully transparent
    const p = i * 4;
    const lum = Math.round(0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]);
    hist[lum]++;
  }
  return hist;
}

// ---- Monotone cubic spline → 256 LUT (for the curve editor) ----------------
// points: sorted [{x,y}] in 0..255. Returns a 256-entry LUT.
export function splineToLUT(points: { x: number; y: number }[]): Uint8Array {
  const lut = new Uint8Array(256);
  const pts = [...points].sort((a, b) => a.x - b.x);
  if (pts.length === 0) { for (let i = 0; i < 256; i++) lut[i] = i; return lut; }
  if (pts.length === 1) { lut.fill(clamp8(Math.round(pts[0].y))); return lut; }

  // Fritsch–Carlson monotone cubic interpolation.
  const nseg = pts.length - 1;
  const dx: number[] = [], dy: number[] = [], slope: number[] = [];
  for (let i = 0; i < nseg; i++) {
    dx[i] = pts[i + 1].x - pts[i].x;
    dy[i] = pts[i + 1].y - pts[i].y;
    slope[i] = dx[i] !== 0 ? dy[i] / dx[i] : 0;
  }
  const m: number[] = new Array(pts.length);
  m[0] = slope[0];
  m[pts.length - 1] = slope[nseg - 1];
  for (let i = 1; i < nseg; i++) {
    if (slope[i - 1] * slope[i] <= 0) m[i] = 0;
    else m[i] = (slope[i - 1] + slope[i]) / 2;
  }
  for (let i = 0; i < nseg; i++) {
    if (slope[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / slope[i], b = m[i + 1] / slope[i];
    const hyp = a * a + b * b;
    if (hyp > 9) { const t = 3 / Math.sqrt(hyp); m[i] = t * a * slope[i]; m[i + 1] = t * b * slope[i]; }
  }

  for (let xi = 0; xi < 256; xi++) {
    // Find segment.
    let seg = 0;
    while (seg < nseg - 1 && xi > pts[seg + 1].x) seg++;
    const x0 = pts[seg].x, x1 = pts[seg + 1].x;
    const y0 = pts[seg].y, y1 = pts[seg + 1].y;
    const h = x1 - x0;
    let val: number;
    if (xi <= x0) val = y0;
    else if (xi >= x1) val = y1;
    else {
      const t = (xi - x0) / h;
      const t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      val = h00 * y0 + h10 * h * m[seg] + h01 * y1 + h11 * h * m[seg + 1];
    }
    lut[xi] = clamp8(Math.round(val));
  }
  return lut;
}
