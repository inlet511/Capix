import { SRGB_TO_LINEAR, linearToSrgbByte } from './color';

export interface RGB { r: number; g: number; b: number }

export interface StrokeOptions {
  size: number;      // brush diameter in px
  hardness: number;  // 0-100
  color: RGB;        // brush color (sRGB bytes)
  // Optional selection mask (length width*height, 0..255). When present, each
  // painted pixel's coverage is scaled by mask[i]/255, so paint is confined to
  // the selection and fades smoothly across feathered edges.
  mask?: Uint8Array | null;
  // When true the stroke erases (reduces alpha toward transparent) instead of
  // painting color. Reuses all the same dab/coverage/spacing machinery so the
  // eraser has identical anti-aliasing and softness to the brush.
  erase?: boolean;
  // Brush head shape (需求4): 'round' (default) or 'square'.
  brushType?: 'round' | 'square';
  // Custom image brush head (需求7): a grayscale alpha mask sampled and scaled
  // to the brush diameter. When present it overrides brushType's procedural
  // shape. `data` is length sw*sh, 0..255 coverage.
  stamp?: { data: Uint8Array; w: number; h: number } | null;
  // Dab spacing as a fraction of diameter (需求4). 0/undefined = auto (derived
  // from hardness, the original behavior).
  spacing?: number;
  // Pencil mode (需求6): hard aliased edge — coverage is quantized to 0/255 at
  // the 0.5 threshold (no anti-aliasing), spacing is tightened. The head shape
  // still comes from brushType (square = classic pixel pencil, round = round).
  pencil?: boolean;
  // Stroke opacity 0..1 (需求10). Multiplies the whole stroke's alpha at
  // composite time (not per-dab, so overlapping dabs don't build up past it).
  opacity?: number;
}

export interface DirtyRect { minX: number; minY: number; maxX: number; maxY: number }

/**
 * A single brush stroke over one layer's pixel buffer.
 *
 * Shared by both interactive drawing (Canvas.svelte) and scripted/AI commands
 * so a stroke looks identical no matter who issued it. Accumulates per-pixel
 * coverage in a stroke buffer (max-combined so overlapping dabs don't darken),
 * then composites in LINEAR light against a pre-stroke snapshot.
 */
export class StrokeSession {
  private strokeBuf: Uint8Array;
  private snapshot: Uint8ClampedArray;
  private last: { x: number; y: number } | null = null;
  dirty: DirtyRect = { minX: 0, minY: 0, maxX: -1, maxY: -1 };

  constructor(
    private pixels: ImageData,
    private width: number,
    private height: number,
    private opts: StrokeOptions,
  ) {
    this.strokeBuf = new Uint8Array(width * height);
    this.snapshot = new Uint8ClampedArray(pixels.data);
  }

  get hasDirty(): boolean {
    return this.dirty.maxX >= this.dirty.minX;
  }

  clearDirty() {
    this.dirty = { minX: 0, minY: 0, maxX: -1, maxY: -1 };
  }

  private growDirty(minX: number, minY: number, maxX: number, maxY: number) {
    if (this.dirty.maxX < this.dirty.minX) {
      this.dirty = { minX, minY, maxX, maxY };
    } else {
      this.dirty.minX = Math.min(this.dirty.minX, minX);
      this.dirty.minY = Math.min(this.dirty.minY, minY);
      this.dirty.maxX = Math.max(this.dirty.maxX, maxX);
      this.dirty.maxY = Math.max(this.dirty.maxY, maxY);
    }
  }

  // Begin the stroke at (x, y): stamp the first dab and composite it.
  begin(x: number, y: number) {
    this.stampDab(x, y);
    this.composite();
    this.last = { x, y };
  }

  // Continue the stroke to (x, y), interpolating dabs from the last point.
  to(x: number, y: number) {
    if (!this.last) { this.begin(x, y); return; }
    const dx = x - this.last.x;
    const dy = y - this.last.y;
    const dist = Math.hypot(dx, dy);
    // Spacing: user override (fraction of diameter) wins; else derived from
    // softness (soft brushes need denser dabs to avoid scalloping). Pencil uses
    // a tight default so hard edges stay continuous.
    const hardness = this.opts.hardness / 100;
    const userSpacing = this.opts.spacing && this.opts.spacing > 0 ? this.opts.spacing : 0;
    const autoFrac = this.opts.pencil ? 0.1 : (0.06 + 0.14 * hardness);
    const spacingFrac = userSpacing || autoFrac;
    const spacing = Math.max(0.5, this.opts.size * spacingFrac);
    const steps = Math.max(1, Math.ceil(dist / spacing));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      this.stampDab(this.last.x + dx * t, this.last.y + dy * t);
    }
    this.composite();
    this.last = { x, y };
  }

  // Stamp one anti-aliased circular dab into the coverage buffer.
  private stampDab(x: number, y: number) {
    const w = this.width;
    const h = this.height;
    const r = Math.max(0.5, this.opts.size / 2);
    const inner = r * (this.opts.hardness / 100);
    const rCeil = Math.ceil(r + 1);
    const ix = Math.round(x);
    const iy = Math.round(y);

    const minX = Math.max(0, ix - rCeil);
    const maxX = Math.min(w - 1, ix + rCeil);
    const minY = Math.max(0, iy - rCeil);
    const maxY = Math.min(h - 1, iy + rCeil);

    const square = this.opts.brushType === 'square';
    const pencil = !!this.opts.pencil;
    const stamp = this.opts.stamp;

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        let cov: number;
        if (stamp && stamp.w > 0 && stamp.h > 0) {
          // Sample the stamp image scaled to the dab's bounding box (2r × 2r),
          // centered on (x, y). Nearest-neighbor is fine for brush masks.
          const u = (px - x) / (2 * r) + 0.5;
          const vv = (py - y) / (2 * r) + 0.5;
          if (u < 0 || u >= 1 || vv < 0 || vv >= 1) { cov = 0; }
          else {
            const sx = Math.min(stamp.w - 1, Math.floor(u * stamp.w));
            const sy = Math.min(stamp.h - 1, Math.floor(vv * stamp.h));
            cov = stamp.data[sy * stamp.w + sx] / 255;
          }
        } else if (square) {
          // Square head: coverage from the max-axis (Chebyshev) distance so the
          // dab is a box; same inner/outer falloff for a soft-edged square.
          const d = Math.max(Math.abs(px - x), Math.abs(py - y));
          if (d <= inner) cov = 1;
          else if (d >= r) cov = 0;
          else { const t = (d - inner) / (r - inner); cov = 1 - t * t * (3 - 2 * t); }
        } else {
          const dist = Math.hypot(px - x, py - y);
          if (dist <= inner) cov = 1;
          else if (dist >= r) cov = 0;
          else { const t = (dist - inner) / (r - inner); cov = 1 - t * t * (3 - 2 * t); }
        }
        // Pencil: hard aliased edge — snap coverage to fully on/off.
        if (pencil) cov = cov >= 0.5 ? 1 : 0;
        if (cov <= 0) continue;
        const a = pencil ? 255 : Math.round(cov * 255);
        const bi = py * w + px;
        if (a > this.strokeBuf[bi]) this.strokeBuf[bi] = a;
      }
    }
    if (maxX >= minX && maxY >= minY) this.growDirty(minX, minY, maxX, maxY);
  }

  // Composite the accumulated coverage over the snapshot into live pixels,
  // in linear light, within the current dirty rect.
  private composite() {
    if (!this.hasDirty) return;
    const data = this.pixels.data;
    const base = this.snapshot;
    const buf = this.strokeBuf;
    const mask = this.opts.mask;
    const erase = this.opts.erase;
    const opacity = this.opts.opacity ?? 1;
    const w = this.width;
    const { r: cr, g: cg, b: cb } = this.opts.color;
    const lcr = SRGB_TO_LINEAR[cr];
    const lcg = SRGB_TO_LINEAR[cg];
    const lcb = SRGB_TO_LINEAR[cb];
    const d = this.dirty;

    for (let py = d.minY; py <= d.maxY; py++) {
      for (let px = d.minX; px <= d.maxX; px++) {
        const i = py * w + px;
        // Scale brush coverage by the selection mask so paint stays inside the
        // selection and fades across feathered edges. No mask = full coverage.
        let cov = mask ? (buf[i] * mask[i]) / 255 : buf[i];
        cov *= opacity;
        const p = i * 4;
        if (cov === 0) {
          data[p] = base[p];
          data[p + 1] = base[p + 1];
          data[p + 2] = base[p + 2];
          data[p + 3] = base[p + 3];
          continue;
        }
        const sa = cov / 255;
        if (erase) {
          // Erase: keep the snapshot's color, reduce its alpha by the coverage.
          data[p] = base[p];
          data[p + 1] = base[p + 1];
          data[p + 2] = base[p + 2];
          data[p + 3] = Math.round(base[p + 3] * (1 - sa));
          continue;
        }
        const ba = base[p + 3] / 255;
        const outA = sa + ba * (1 - sa);
        if (outA <= 0) {
          data[p] = data[p + 1] = data[p + 2] = data[p + 3] = 0;
          continue;
        }
        const invOutA = 1 / outA;
        const bw = ba * (1 - sa);
        const lr = (lcr * sa + SRGB_TO_LINEAR[base[p]] * bw) * invOutA;
        const lg = (lcg * sa + SRGB_TO_LINEAR[base[p + 1]] * bw) * invOutA;
        const lb = (lcb * sa + SRGB_TO_LINEAR[base[p + 2]] * bw) * invOutA;
        data[p] = linearToSrgbByte(lr);
        data[p + 1] = linearToSrgbByte(lg);
        data[p + 2] = linearToSrgbByte(lb);
        data[p + 3] = Math.round(outA * 255);
      }
    }
  }
}

export function hexToRgb(hex: string): RGB {
  const v = parseInt(hex.slice(1), 16);
  return { r: (v >> 16) & 0xff, g: (v >> 8) & 0xff, b: v & 0xff };
}
