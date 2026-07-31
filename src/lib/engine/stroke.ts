import { SRGB_TO_LINEAR, linearToSrgbByte, rgbToHsv, hsvToRgb } from './color';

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

  // ---- Brush dynamics / jitter (all 0..1, 0 = off) -----------------------
  // Per-dab random offset of the dab center, as a fraction of the radius, so a
  // stroke scatters into a textured band instead of a clean tube.
  // This is a RADIUS IN PIXELS (R): each dab is offset by a random vector of
  // length up to R from its nominal position.
  positionJitter?: number;
  // Per-dab random size reduction, 0..1 (0 = off, 1 = down to ~5% size).
  sizeJitter?: number;
  // 0..1 link between size jitter and position offset: 0 = size varies fully at
  // random; 1 = a dab's size reduction is proportional to how far it scattered
  // from center (needs positionJitter > 0 to have an effect).
  sizePositionLink?: number;
  // Per-dab random rotation of the head. Only visible for square/stamp heads
  // (a round dab is rotation-invariant). 1 = full 0..360° range.
  angleJitter?: number;
  // Per-dab color jitter, all 0..1, applied to the FOREGROUND color in HSV:
  //   hueJitter        — random hue shift up to ±180°
  //   saturationJitter — random saturation delta
  //   brightnessJitter — random value/brightness delta
  hueJitter?: number;
  saturationJitter?: number;
  brightnessJitter?: number;
  // Per-dab random opacity reduction: each dab's alpha is scaled by a random
  // factor in [1-opacityJitter, 1], giving depth variation.
  opacityJitter?: number;
  // Optional PRNG seed for reproducible jitter (e.g. the settings preview).
  seed?: number;
}

// mulberry32: tiny deterministic PRNG so jitter is reproducible (needed for the
// live settings preview) and doesn't rely on Math.random. Returns 0..1.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Module-level counter so each stroke gets a distinct default seed (varied
// jitter per stroke) without Math.random / Date.now.
let strokeSeedCounter = 0x1a2b3c4d;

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
  // frameDirty: only the region touched by the current to() call.
  // composite() processes this (cov=0 pixels skipped, not restored from snapshot).
  // flushStroke uploads the full dirty so the GPU has the complete picture.
  private frameDirty: DirtyRect = { minX: 0, minY: 0, maxX: -1, maxY: -1 };

  // Jitter PRNG and whether per-dab color/opacity variation is active. Color
  // and opacity jitter can't be expressed in the shared max-coverage buffer
  // (that path composites once with a single color), so they switch the session
  // into a per-dab compositing mode; position/angle jitter work in both.
  private rnd: () => number;
  private perDab: boolean;
  // Per-stroke max applied alpha (0..255), so overlapping dabs in per-dab mode
  // don't build past the stroke opacity — mirrors the fast path's single pass.
  private strokeAlpha: Uint8Array | null = null;

  constructor(
    private pixels: ImageData,
    private width: number,
    private height: number,
    private opts: StrokeOptions,
  ) {
    this.strokeBuf = new Uint8Array(width * height);
    this.snapshot = new Uint8ClampedArray(pixels.data);
    const seed = opts.seed ?? (strokeSeedCounter = (strokeSeedCounter + 0x9e3779b9) | 0);
    this.rnd = mulberry32(seed);
    this.perDab = (opts.hueJitter ?? 0) > 0 || (opts.saturationJitter ?? 0) > 0 ||
      (opts.brightnessJitter ?? 0) > 0 || (opts.opacityJitter ?? 0) > 0;
    if (this.perDab) this.strokeAlpha = new Uint8Array(width * height);
  }

  get hasDirty(): boolean {
    return this.dirty.maxX >= this.dirty.minX;
  }

  clearDirty() {
    this.dirty = { minX: 0, minY: 0, maxX: -1, maxY: -1 };
    this.frameDirty = { minX: 0, minY: 0, maxX: -1, maxY: -1 };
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
    if (this.frameDirty.maxX < this.frameDirty.minX) {
      this.frameDirty = { minX, minY, maxX, maxY };
    } else {
      this.frameDirty.minX = Math.min(this.frameDirty.minX, minX);
      this.frameDirty.minY = Math.min(this.frameDirty.minY, minY);
      this.frameDirty.maxX = Math.max(this.frameDirty.maxX, maxX);
      this.frameDirty.maxY = Math.max(this.frameDirty.maxY, maxY);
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
    const hardness = this.opts.hardness / 100;
    const userSpacing = this.opts.spacing && this.opts.spacing > 0 ? this.opts.spacing : 0;
    const autoFrac = this.opts.pencil ? 0.1 : (0.05 + 0.05 * hardness);
    const spacingFrac = userSpacing || autoFrac;
    const spacing = Math.max(0.5, this.opts.size * spacingFrac);
    const steps = Math.max(1, Math.ceil(dist / spacing));
    this.frameDirty = { minX: 0, minY: 0, maxX: -1, maxY: -1 };
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      this.stampDab(this.last.x + dx * t, this.last.y + dy * t);
    }
    this.composite();
    this.last = { x, y };
  }

  // Stamp one anti-aliased dab. Applies position/angle jitter, then either
  // accumulates coverage into the shared buffer (fast path) or composites the
  // dab immediately with its own jittered color/alpha (per-dab path).
  private stampDab(x: number, y: number) {
    const w = this.width;
    const h = this.height;
    let r = Math.max(0.5, this.opts.size / 2);

    // Position jitter: nudge the dab center by a random vector whose length is
    // up to R pixels (positionJitter is an absolute radius in px). Scatters the
    // stroke into a textured band around the path. `posFrac` (0..1) records how
    // far this dab landed from the path relative to R — used by size linking.
    const posR = this.opts.positionJitter ?? 0;
    let posFrac = 0;
    if (posR > 0) {
      const ang = this.rnd() * Math.PI * 2;
      const magFrac = this.rnd();
      posFrac = magFrac;
      const mag = magFrac * posR;
      x += Math.cos(ang) * mag;
      y += Math.sin(ang) * mag;
    }

    // Size jitter: randomly shrink the dab. `sizePositionLink` blends the shrink
    // driver between fully random (0%) and fully proportional to how far the dab
    // strayed from center (100%) — so at 100% the farthest-scattered dabs are the
    // smallest, giving a natural spray/spatter falloff. Applies in both paths
    // since it only changes the dab's radius (coverage footprint).
    const sizeJit = this.opts.sizeJitter ?? 0;
    if (sizeJit > 0) {
      const link = this.opts.sizePositionLink ?? 0;
      const driver = link * posFrac + (1 - link) * this.rnd();
      const scale = Math.max(0.05, 1 - sizeJit * driver);
      r = Math.max(0.5, r * scale);
    }

    // Angle jitter: rotate the head (square/stamp only; a round dab is
    // rotationally symmetric so rotating it is a no-op). We rotate the sample
    // coordinate by -theta so the head appears rotated by +theta.
    const angJit = this.opts.angleJitter ?? 0;
    const square = this.opts.brushType === 'square';
    const stamp = this.opts.stamp;
    let cosT = 1, sinT = 0;
    if (angJit > 0 && (square || (stamp && stamp.w > 0))) {
      const theta = (this.rnd() * 2 - 1) * angJit * Math.PI; // ±180°·jitter
      cosT = Math.cos(theta); sinT = Math.sin(theta);
    }

    // `inner` is the solid core radius; `outer` is where coverage reaches 0.
    // AA band: 1.5px minimum so even hard brushes have a smooth subpixel rim.
    // Wider band reduces scalloping at dab seams under max-accumulation.
    // outer = r (not r+AA) keeps rendered size matching the nominal diameter.
    const AA = 1.5;
    const soft = r * (1 - this.opts.hardness / 100);
    const band = Math.max(AA, soft);
    const outer = r;
    const inner = Math.max(0, outer - band);
    const reach = (cosT !== 1 || sinT !== 0) ? r * 1.42 + 1 : r + 1;
    const rCeil = Math.ceil(reach + 1);
    const ix = Math.round(x);
    const iy = Math.round(y);

    const minX = Math.max(0, ix - rCeil);
    const maxX = Math.min(w - 1, ix + rCeil);
    const minY = Math.max(0, iy - rCeil);
    const maxY = Math.min(h - 1, iy + rCeil);

    const pencil = !!this.opts.pencil;
    const rotated = cosT !== 1 || sinT !== 0;

    // Per-dab jittered color/alpha (only computed in per-dab mode).
    let dabColor = this.opts.color;
    let dabOpacity = this.opts.opacity ?? 1;
    if (this.perDab) {
      dabColor = this.jitterColor();
      const oJit = this.opts.opacityJitter ?? 0;
      if (oJit > 0) dabOpacity *= 1 - this.rnd() * oJit;
    }

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        // Sample position relative to the dab center, rotated by -theta.
        let rx = px - x, ry = py - y;
        if (rotated) {
          const nx = rx * cosT + ry * sinT;
          const ny = -rx * sinT + ry * cosT;
          rx = nx; ry = ny;
        }
        let cov: number;
        if (stamp && stamp.w > 0 && stamp.h > 0) {
          // Sample the stamp image scaled to the dab's bounding box (2r × 2r).
          const u = rx / (2 * r) + 0.5;
          const vv = ry / (2 * r) + 0.5;
          if (u < 0 || u >= 1 || vv < 0 || vv >= 1) { cov = 0; }
          else {
            const sx = Math.min(stamp.w - 1, Math.floor(u * stamp.w));
            const sy = Math.min(stamp.h - 1, Math.floor(vv * stamp.h));
            cov = stamp.data[sy * stamp.w + sx] / 255;
          }
        } else if (square) {
          // Square head: coverage from the max-axis (Chebyshev) distance so the
          // dab is a box; same inner/outer falloff for a soft-edged square.
          const d = Math.max(Math.abs(rx), Math.abs(ry));
          if (d <= inner) cov = 1;
          else if (d >= outer) cov = 0;
          else { const t = (d - inner) / (outer - inner); cov = 1 - t * t * (3 - 2 * t); }
        } else {
          // Round brush: use squared distance to avoid sqrt for inner pixels.
          const dist2 = rx * rx + ry * ry;
          if (dist2 <= inner * inner) {
            cov = 1;
          } else if (dist2 >= outer * outer) {
            cov = 0;
          } else {
            const dist = Math.sqrt(dist2);
            const t = (dist - inner) / (outer - inner);
            cov = 1 - t * t * (3 - 2 * t);
          }
        }
        // Pencil: hard aliased edge — snap coverage to fully on/off.
        if (pencil) cov = cov >= 0.5 ? 1 : 0;
        if (cov <= 0) continue;
        const bi = py * w + px;
        if (this.perDab) {
          this.compositeDabPixel(bi, cov, dabColor, dabOpacity);
        } else {
          const a = pencil ? 255 : Math.round(cov * 255);
          if (a > this.strokeBuf[bi]) this.strokeBuf[bi] = a;
        }
      }
    }
    if (maxX >= minX && maxY >= minY) this.growDirty(minX, minY, maxX, maxY);
  }

  // Per-dab color jitter: start from the foreground color and randomly shift
  // its hue, saturation, and brightness independently (each 0..1 scales its
  // range). All in HSV so the variation is perceptually natural. sRGB bytes out.
  private jitterColor(): RGB {
    const hJ = this.opts.hueJitter ?? 0;
    const sJ = this.opts.saturationJitter ?? 0;
    const vJ = this.opts.brightnessJitter ?? 0;
    if (hJ <= 0 && sJ <= 0 && vJ <= 0) return this.opts.color;
    const base = this.opts.color;
    const hsv = rgbToHsv(base.r, base.g, base.b);
    // Hue: wrap around 360. Sat/brightness: clamp to [0,1].
    let h = hsv.h + (this.rnd() * 2 - 1) * hJ * 180;
    h = ((h % 360) + 360) % 360;
    let s = hsv.s + (this.rnd() * 2 - 1) * sJ;
    let v = hsv.v + (this.rnd() * 2 - 1) * vJ;
    s = s < 0 ? 0 : s > 1 ? 1 : s;
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    return hsvToRgb(h, s, v);
  }

  // Composite a single dab's pixel immediately (per-dab mode). Unlike the old
  // max-over-snapshot model — which left an alpha VALLEY between two soft dab
  // centers (the seam / white contact line the user saw), because it took the
  // max of two partial edge coverages instead of merging them — this:
  //   1. accumulates the stroke's per-pixel coverage as 1 - ∏(1-c), so two
  //      overlapping soft edges build UP toward opaque and fill the valley;
  //   2. caps the accumulated coverage at the stroke opacity (flow ceiling);
  //   3. composites the dab color source-over onto the LIVE pixel (not the
  //      snapshot), so jittered colors blend at the seams instead of showing a
  //      hard boundary.
  // Coverage accumulation is order-independent (commutative), so dab order
  // doesn't create artifacts.
  private compositeDabPixel(i: number, cov: number, color: RGB, opacity: number) {
    const data = this.pixels.data;
    const mask = this.opts.mask;
    const p = i * 4;
    const c = mask ? cov * (mask[i] / 255) : cov;
    if (c <= 0) return;

    const prevCov = this.strokeAlpha![i] / 255; // accumulated stroke coverage
    const ceil = opacity;                        // flow/opacity ceiling
    if (prevCov >= ceil - 1e-4) return;          // ceiling already reached

    if (this.opts.erase) {
      // Erase: accumulate erase coverage, reduce the SNAPSHOT alpha by it (a
      // single stroke erases relative to where it started, not compounding).
      const base = this.snapshot;
      let newE = prevCov + c * (1 - prevCov);
      if (newE > ceil) newE = ceil;
      this.strokeAlpha![i] = Math.round(newE * 255);
      data[p] = base[p]; data[p + 1] = base[p + 1]; data[p + 2] = base[p + 2];
      data[p + 3] = Math.round(base[p + 3] * (1 - newE));
      return;
    }

    // Accumulate coverage, then derive the alpha `f` to lay this dab over the
    // live pixel so total stroke coverage reaches `newCov` (capped at ceil).
    let f = c;
    let newCov = prevCov + f * (1 - prevCov);
    if (newCov > ceil) {
      newCov = ceil;
      f = prevCov >= 1 ? 0 : (newCov - prevCov) / (1 - prevCov);
    }
    if (f <= 0) return;
    this.strokeAlpha![i] = Math.round(newCov * 255);

    const da = data[p + 3] / 255;
    const outA = f + da * (1 - f);
    if (outA <= 0) { data[p] = data[p + 1] = data[p + 2] = data[p + 3] = 0; return; }
    const invOutA = 1 / outA;
    const bw = da * (1 - f);
    // Read the live "behind" color before overwriting.
    const lr = (SRGB_TO_LINEAR[color.r | 0] * f + SRGB_TO_LINEAR[data[p]] * bw) * invOutA;
    const lg = (SRGB_TO_LINEAR[color.g | 0] * f + SRGB_TO_LINEAR[data[p + 1]] * bw) * invOutA;
    const lb = (SRGB_TO_LINEAR[color.b | 0] * f + SRGB_TO_LINEAR[data[p + 2]] * bw) * invOutA;
    data[p] = linearToSrgbByte(lr);
    data[p + 1] = linearToSrgbByte(lg);
    data[p + 2] = linearToSrgbByte(lb);
    data[p + 3] = Math.round(outA * 255);
  }

  // Composite the accumulated coverage over the snapshot into live pixels,
  // in linear light. In per-dab mode each dab already composited itself.
  // Pass a rect to limit work to a sub-region (used by to() to only process
  // newly dirtied pixels rather than the full growing stroke rect).
  private compositeRect(minX: number, minY: number, maxX: number, maxY: number, restoreEmpty = false) {
    if (this.perDab) return;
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
    // Pre-compute sRGB output for the fully-opaque case (cov=255, opacity=1).
    // For fully-opaque paint over fully-opaque background, the composite
    // collapses to just the brush color — no per-pixel sqrt/lookup needed.
    const fullOpaque = !erase && !mask && opacity >= 1;
    const solidR = fullOpaque ? linearToSrgbByte(lcr) : 0;
    const solidG = fullOpaque ? linearToSrgbByte(lcg) : 0;
    const solidB = fullOpaque ? linearToSrgbByte(lcb) : 0;

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const i = py * w + px;
        // Fast skip for pixels never touched by any dab — the majority of
        // the dirty rect on long strokes. Avoids mask multiply and opacity scale.
        if (buf[i] === 0) {
          if (restoreEmpty) {
            const p = i * 4;
            data[p] = base[p]; data[p+1] = base[p+1];
            data[p+2] = base[p+2]; data[p+3] = base[p+3];
          }
          continue;
        }
        let cov = mask ? (buf[i] * mask[i]) / 255 : buf[i];
        cov *= opacity;
        const p = i * 4;
        if (cov === 0) {
          if (restoreEmpty) {
            data[p] = base[p]; data[p+1] = base[p+1];
            data[p+2] = base[p+2]; data[p+3] = base[p+3];
          }
          continue;
        }
        const sa = cov / 255;
        if (erase) {
          data[p] = base[p];
          data[p + 1] = base[p + 1];
          data[p + 2] = base[p + 2];
          data[p + 3] = Math.round(base[p + 3] * (1 - sa));
          continue;
        }
        // Fast path: fully-opaque brush over fully-opaque background
        if (fullOpaque && cov >= 255 && base[p + 3] === 255) {
          data[p] = solidR;
          data[p + 1] = solidG;
          data[p + 2] = solidB;
          data[p + 3] = 255;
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

  // Final composite on pointer-up: process full dirty rect, restoring cov=0
  // pixels from snapshot so the committed pixels are pixel-accurate for undo.
  compositeForCommit() {
    if (!this.hasDirty) return;
    const d = this.dirty;
    this.compositeRect(d.minX, d.minY, d.maxX, d.maxY, true);
  }

  private composite() {
    const d = this.frameDirty;
    if (d.maxX < d.minX) return;
    this.compositeRect(d.minX, d.minY, d.maxX, d.maxY, true);
  }
}

export function hexToRgb(hex: string): RGB {
  const v = parseInt(hex.slice(1), 16);
  return { r: (v >> 16) & 0xff, g: (v >> 8) & 0xff, b: v & 0xff };
}
