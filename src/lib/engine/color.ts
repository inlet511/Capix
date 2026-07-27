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
