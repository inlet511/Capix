/**
 * sRGB <-> linear light conversions.
 *
 * Alpha compositing must be done in LINEAR light, not in gamma-encoded sRGB,
 * otherwise soft edges between contrasting colors (e.g. red over green) darken
 * and look muddy. We precompute lookup tables so the per-pixel hot path in the
 * brush compositor stays fast.
 */

// sRGB byte (0-255) -> linear float (0-1).
export const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] =
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// Linear float (0-1) -> sRGB byte (0-255), via a finely quantized table.
// 4096 entries keeps banding well below 8-bit output precision.
const LIN_TO_SRGB_STEPS = 4096;
const LINEAR_TO_SRGB = new Uint8ClampedArray(LIN_TO_SRGB_STEPS + 1);
for (let i = 0; i <= LIN_TO_SRGB_STEPS; i++) {
  const c = i / LIN_TO_SRGB_STEPS;
  const s =
    c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  LINEAR_TO_SRGB[i] = Math.round(s * 255);
}

export function linearToSrgbByte(linear: number): number {
  if (linear <= 0) return 0;
  if (linear >= 1) return 255;
  return LINEAR_TO_SRGB[(linear * LIN_TO_SRGB_STEPS) | 0];
}

// ---- HSV <-> RGB -----------------------------------------------------------
// Shared by the color picker (ColorPanel) and the brush's color jitter. RGB is
// 0-255, h is 0-360, s/v are 0-1.

export function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

export function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}
