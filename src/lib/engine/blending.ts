import type { BlendMode } from './document';

/**
 * Layer blend modes — a single source of truth shared by the GPU compositor
 * (renderer.ts) and the CPU compositor (file-service export + editor merge).
 *
 * The order of BLEND_MODES defines the integer id each mode maps to; the same
 * ids are hard-coded in the fragment shader's `blendChannel()` switch, so the
 * two implementations stay in lock-step. `blendChannel` here mirrors the shader
 * math exactly (separable W3C blend functions on straight-alpha colours 0..1).
 */

export const BLEND_MODES: { mode: BlendMode; label: string }[] = [
  { mode: 'normal',      label: '正常' },
  { mode: 'multiply',    label: '正片叠底' },
  { mode: 'screen',      label: '滤色' },
  { mode: 'overlay',     label: '叠加' },
  { mode: 'darken',      label: '变暗' },
  { mode: 'lighten',     label: '变亮' },
  { mode: 'color-dodge', label: '颜色减淡' },
  { mode: 'color-burn',  label: '颜色加深' },
  { mode: 'soft-light',  label: '柔光' },
  { mode: 'hard-light',  label: '强光' },
  { mode: 'difference',  label: '差值' },
];

export function blendModeToInt(mode: BlendMode | undefined): number {
  const i = BLEND_MODES.findIndex(m => m.mode === mode);
  return i < 0 ? 0 : i;
}

// Separable blend of a single channel. `b` = backdrop, `s` = source, both 0..1.
// Must stay identical to the shader's blendChannel().
function blendChannel(mode: number, b: number, s: number): number {
  switch (mode) {
    case 1: return b * s;                                       // multiply
    case 2: return b + s - b * s;                               // screen
    case 3: return b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s); // overlay
    case 4: return Math.min(b, s);                              // darken
    case 5: return Math.max(b, s);                              // lighten
    case 6: return s >= 1 ? 1 : Math.min(1, b / (1 - s));       // color-dodge
    case 7: return s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s);   // color-burn
    case 8: {                                                   // soft-light (W3C)
      if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
      const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
      return b + (2 * s - 1) * (d - b);
    }
    case 9: return s <= 0.5 ? 2 * s * b : 1 - 2 * (1 - s) * (1 - b); // hard-light
    case 10: return Math.abs(b - s);                            // difference
    default: return s;                                          // normal
  }
}

/**
 * Composite one document-sized straight-alpha RGBA source into `out` using the
 * given blend mode. `op` scales the source alpha (layer opacity). For
 * `mode === 0` (normal) this reduces to plain source-over — identical to the
 * previous `compositeInto` — so existing exports are byte-for-byte unchanged.
 */
export function compositeBlendInto(
  out: Uint8ClampedArray, src: Uint8ClampedArray, op: number, mode: number,
) {
  for (let i = 0; i < out.length; i += 4) {
    const as = (src[i + 3] / 255) * op;
    if (as <= 0) continue;
    const ab = out[i + 3] / 255;
    const ao = as + ab * (1 - as);
    if (ao <= 0) continue;
    const inv = 1 / ao;
    for (let c = 0; c < 3; c++) {
      const s = src[i + c] / 255;
      const b = out[i + c] / 255;
      // Blended source colour, weighted towards the pure blend by backdrop
      // coverage: Cs' = (1-ab)*Cs + ab*B(Cb,Cs).
      const cs = mode === 0 ? s : (1 - ab) * s + ab * blendChannel(mode, b, s);
      // Source-over of (Cs', as) onto (Cb, ab).
      out[i + c] = ((cs * as + b * ab * (1 - as)) * inv) * 255;
    }
    out[i + 3] = Math.round(ao * 255);
  }
}
