/**
 * Layer styles → baked effect textures.
 *
 * The renderer composites layers as flat textures with no per-layer multi-pass,
 * so instead of computing effects on the GPU we bake each effect to a
 * document-sized RGBA buffer on the CPU and let the canvas draw it as an extra
 * "layer" behind (drop shadow, outer glow) or in front (stroke, color overlay)
 * of the source. This is non-destructive (source pixels untouched) and only
 * recomputed when the layer pixels or the style change.
 *
 * All effects derive from the source layer's ALPHA (its shape). Colors are
 * straight sRGB; we composite the per-effect colored-alpha with source-over so
 * multiple effects on the same side stack correctly.
 */

import type { LayerStyle } from './document';
import { hexToRgb, type RGB } from './stroke';
import { blurAlpha, dilateAlpha, extractAlpha } from './blur';

export interface EffectTextures {
  below: ImageData | null; // drawn behind the source layer
  above: ImageData | null; // drawn in front of the source layer
}

// Whether a style has any enabled effect (so callers can skip work / textures).
export function hasActiveStyle(style: LayerStyle | null | undefined): boolean {
  if (!style) return false;
  return !!(
    style.dropShadow?.enabled ||
    style.outerGlow?.enabled ||
    style.stroke?.enabled ||
    style.colorOverlay?.enabled
  );
}

// Source-over composite a colored alpha field into an RGBA accumulator (straight
// alpha, sRGB). `alpha` is 0..255 coverage; color is the effect color; gain is
// the effect opacity 0..1. Painted UNDER existing content (dst stays on top) is
// NOT what we want per-effect — we paint effects in declared order with the
// later one on top, which matches PS's within-side stacking closely enough.
function compositeColoredAlpha(
  acc: Uint8ClampedArray, alpha: Float32Array, color: RGB, gain: number,
) {
  const n = alpha.length;
  for (let i = 0; i < n; i++) {
    const sa = (alpha[i] / 255) * gain;
    if (sa <= 0) continue;
    const p = i * 4;
    const da = acc[p + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) continue;
    const inv = 1 / outA;
    acc[p] = (color.r * sa + acc[p] * da * (1 - sa)) * inv;
    acc[p + 1] = (color.g * sa + acc[p + 1] * da * (1 - sa)) * inv;
    acc[p + 2] = (color.b * sa + acc[p + 2] * da * (1 - sa)) * inv;
    acc[p + 3] = Math.round(outA * 255);
  }
}

// Translate an alpha field by (dx, dy) integer px, clamping off-canvas to empty.
function shiftAlpha(src: Float32Array, w: number, h: number, dx: number, dy: number): Float32Array {
  dx = Math.round(dx); dy = Math.round(dy);
  if (dx === 0 && dy === 0) return src;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= h) continue;
    for (let x = 0; x < w; x++) {
      const sx = x - dx;
      if (sx < 0 || sx >= w) continue;
      out[y * w + x] = src[sy * w + sx];
    }
  }
  return out;
}

/**
 * Build the below/above effect textures for a layer's pixels + style. Returns
 * nulls when a side has no effect. `pixels` is the layer's document-sized RGBA.
 */
export function buildEffectTextures(
  pixels: ImageData | null, style: LayerStyle | null | undefined,
): EffectTextures {
  if (!pixels || !hasActiveStyle(style)) return { below: null, above: null };
  const w = pixels.width, h = pixels.height;
  const n = w * h;
  const srcAlpha = extractAlpha(pixels);

  let below: Uint8ClampedArray | null = null;
  let above: Uint8ClampedArray | null = null;
  const ensureBelow = () => (below ??= new Uint8ClampedArray(n * 4));
  const ensureAbove = () => (above ??= new Uint8ClampedArray(n * 4));

  // --- Outer glow (below) — draw before shadow so shadow sits over glow. ---
  const glow = style!.outerGlow;
  if (glow?.enabled) {
    // Spread pushes the shape outward (dilate) before blurring, for a tighter
    // bright core; then a gaussian softens it.
    const spreadPx = (glow.spread ?? 0) * glow.blur;
    let a = spreadPx > 0 ? dilateAlpha(srcAlpha, w, h, spreadPx) : srcAlpha;
    a = blurAlpha(a, w, h, glow.blur);
    compositeColoredAlpha(ensureBelow(), a, hexToRgb(glow.color), glow.opacity);
  }

  // --- Drop shadow (below) ---
  const ds = style!.dropShadow;
  if (ds?.enabled) {
    let a = blurAlpha(srcAlpha, w, h, ds.blur);
    a = shiftAlpha(a, w, h, ds.offsetX, ds.offsetY);
    compositeColoredAlpha(ensureBelow(), a, hexToRgb(ds.color), ds.opacity);
  }

  // --- Stroke (above) — an edge ring from dilate/erode minus the interior. ---
  const st = style!.stroke;
  if (st?.enabled && st.width > 0) {
    const ring = strokeRing(srcAlpha, w, h, st.width, st.position);
    compositeColoredAlpha(ensureAbove(), ring, hexToRgb(st.color), st.opacity);
  }

  // --- Color overlay (above) — flat color masked by the source alpha. ---
  const co = style!.colorOverlay;
  if (co?.enabled) {
    compositeColoredAlpha(ensureAbove(), srcAlpha, hexToRgb(co.color), co.opacity);
  }

  return {
    below: below ? new ImageData(below, w, h) : null,
    above: above ? new ImageData(above, w, h) : null,
  };
}

// Build a stroke ring of `width` px along the alpha edge. Position controls
// which side of the edge the ring sits on:
//   outer  → grown shape minus original (ring outside the edge)
//   inner  → original minus eroded shape (ring inside the edge)
//   center → half outer + half inner
function strokeRing(
  src: Float32Array, w: number, h: number, width: number, position: 'outer' | 'inner' | 'center',
): Float32Array {
  const out = new Float32Array(w * h);
  let outer = 0, inner = 0;
  if (position === 'outer') outer = width;
  else if (position === 'inner') inner = width;
  else { outer = width / 2; inner = width / 2; }

  const grown = outer > 0 ? dilateAlpha(src, w, h, outer) : src;
  const shrunk = inner > 0 ? dilateAlpha(src, w, h, -inner) : src;
  // Ring = grown coverage minus shrunk coverage (the band between the two
  // offset edges). Both are 0..255; difference clamped to >=0.
  for (let i = 0; i < w * h; i++) {
    const v = grown[i] - shrunk[i];
    out[i] = v > 0 ? v : 0;
  }
  return out;
}
