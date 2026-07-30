/**
 * Separable Gaussian blur on a single-channel (alpha) buffer.
 *
 * Layer effects (drop shadow, outer glow) blur the SHAPE of a layer — i.e. its
 * alpha coverage — then colorize the result. Blurring one channel (not full
 * RGBA) keeps it cheap, and a separable kernel (horizontal pass then vertical)
 * turns an O(r²) box into two O(r) passes. Edges are clamped (extend the border
 * sample) so the shadow of an object touching the canvas edge doesn't fade.
 */

// Build a normalized 1-D Gaussian kernel for the given radius (sigma ≈ r/3, the
// usual "3-sigma covers the radius" convention). radius is in pixels, >= 0.
function gaussianKernel(radius: number): Float32Array {
  const r = Math.max(0, Math.round(radius));
  if (r === 0) return new Float32Array([1]);
  const sigma = r / 3 || 1;
  const size = r * 2 + 1;
  const k = new Float32Array(size);
  const twoSigma2 = 2 * sigma * sigma;
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const x = i - r;
    const v = Math.exp(-(x * x) / twoSigma2);
    k[i] = v; sum += v;
  }
  for (let i = 0; i < size; i++) k[i] /= sum;
  return k;
}

/**
 * Gaussian-blur an alpha buffer (length w*h, values 0..255 as Float32 or Uint8)
 * in place-ish: returns a NEW Float32Array of blurred alpha. `radius` in px.
 */
export function blurAlpha(
  src: Float32Array, w: number, h: number, radius: number,
): Float32Array {
  if (radius <= 0) return src.slice();
  const k = gaussianKernel(radius);
  const r = (k.length - 1) / 2;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);

  // Horizontal pass: src -> tmp.
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = 0; i < k.length; i++) {
        let sx = x + i - r;
        if (sx < 0) sx = 0; else if (sx >= w) sx = w - 1;
        acc += src[row + sx] * k[i];
      }
      tmp[row + x] = acc;
    }
  }
  // Vertical pass: tmp -> out.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = 0; i < k.length; i++) {
        let sy = y + i - r;
        if (sy < 0) sy = 0; else if (sy >= h) sy = h - 1;
        acc += tmp[sy * w + x] * k[i];
      }
      out[y * w + x] = acc;
    }
  }
  return out;
}

// Extract the alpha channel of an RGBA ImageData into a Float32Array (0..255).
export function extractAlpha(img: ImageData): Float32Array {
  const n = img.width * img.height;
  const a = new Float32Array(n);
  const d = img.data;
  for (let i = 0; i < n; i++) a[i] = d[i * 4 + 3];
  return a;
}

/**
 * Grow (dilate) or shrink (erode) an alpha coverage buffer by `radius` px using
 * a chamfer-style distance approximation — used by stroke (edge ring) and outer
 * glow's spread. Returns a NEW Float32Array. Positive radius dilates, negative
 * erodes. Coverage is treated as a hard mask at the 0.5·255 threshold for the
 * distance transform, then re-feathered by 1px for anti-aliasing.
 */
export function dilateAlpha(
  src: Float32Array, w: number, h: number, radius: number,
): Float32Array {
  const r = Math.round(radius);
  if (r === 0) return src.slice();
  const inside = r > 0; // dilate: distance from OUTSIDE pixels to nearest inside
  const rad = Math.abs(r);
  // Two-pass chamfer distance transform (approx Euclidean) from the mask edge.
  const INF = 1e9;
  const dist = new Float32Array(w * h);
  const solid = (v: number) => v >= 127.5;
  // Seed: for dilate, distance-to-solid (0 where solid); for erode,
  // distance-to-empty (0 where empty).
  for (let i = 0; i < w * h; i++) {
    const s = solid(src[i]);
    dist[i] = (inside ? s : !s) ? 0 : INF;
  }
  // Forward pass.
  const D1 = 1, D2 = 1.41421356;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      let d = dist[idx];
      if (x > 0) d = Math.min(d, dist[idx - 1] + D1);
      if (y > 0) d = Math.min(d, dist[idx - w] + D1);
      if (x > 0 && y > 0) d = Math.min(d, dist[idx - w - 1] + D2);
      if (x < w - 1 && y > 0) d = Math.min(d, dist[idx - w + 1] + D2);
      dist[idx] = d;
    }
  }
  // Backward pass.
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const idx = y * w + x;
      let d = dist[idx];
      if (x < w - 1) d = Math.min(d, dist[idx + 1] + D1);
      if (y < h - 1) d = Math.min(d, dist[idx + w] + D1);
      if (x < w - 1 && y < h - 1) d = Math.min(d, dist[idx + w + 1] + D2);
      if (x > 0 && y < h - 1) d = Math.min(d, dist[idx + w - 1] + D2);
      dist[idx] = d;
    }
  }
  // Build output: within `rad` of the seed edge → covered, with 1px AA falloff.
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const s = solid(src[i]);
    if (inside) {
      // Dilate: keep original solid + everything within rad px outside it.
      if (s) { out[i] = 255; continue; }
      const t = rad - dist[i]; // >0 inside the grown region
      out[i] = t >= 1 ? 255 : t <= 0 ? 0 : Math.round(t * 255);
    } else {
      // Erode: remove solid pixels within rad px of the empty region.
      if (!s) { out[i] = 0; continue; }
      const t = dist[i] - rad;
      out[i] = t >= 1 ? 255 : t <= 0 ? 0 : Math.round(t * 255);
    }
  }
  return out;
}
