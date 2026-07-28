import type { RGB } from './stroke';

/**
 * Text rasterization.
 *
 * Text is rendered to pixels via a 2D canvas and composited into a normal pixel
 * layer — so once placed it's just pixels (movable, erasable, exportable) like
 * everything else. There is no editable "text layer" type; re-editing means
 * undo + retype. This keeps text on the same single pixel pipeline as the rest
 * of the tools.
 */

export interface TextOptions {
  text: string;
  font: string;      // CSS font-family, e.g. 'sans-serif'
  size: number;      // px
  color: RGB;
  // Distance (doc px) from the first line's box top down to its alphabetic
  // baseline, measured off the live text element. When provided, glyphs are
  // placed at exactly this offset so the raster matches the browser's inline
  // layout pixel-for-pixel. Omitted for headless callers (AI text command),
  // which fall back to the CSS half-leading formula.
  firstBaseline?: number;
}

export interface RasterizedText {
  pixels: ImageData; // tightly sized to the text bounds
  width: number;
  height: number;
  topOffset: number; // rows of transparent pixels above the first ink row
}

// Line spacing as a multiple of font size (typical default leading).
const LINE_HEIGHT = 1.25;

/**
 * Render `text` into a tightly-sized ImageData. Supports multiple lines split
 * on '\n'. The result's origin is the top-left of the text block; the caller
 * positions it in the document. Returns null if the text is empty or measures
 * to nothing.
 *
 * `topOffset` in the returned object is the number of fully-transparent rows at
 * the top of the raster — i.e. the gap between y=0 and the first ink pixel.
 * canvas 2D `textBaseline='top'` still leaves a small ascender gap for most
 * fonts. The caller should add `topOffset` to `docY` when positioning the GPU
 * layer offset so ink aligns with the textarea's top edge.
 */
export function rasterizeText(opts: TextOptions): RasterizedText | null {
  const lines = opts.text.split('\n');
  if (opts.text.length === 0) return null;

  const fontSpec = `${opts.size}px '${opts.font}'`;
  const measure = new OffscreenCanvas(1, 1).getContext('2d')!;
  measure.font = fontSpec;
  measure.textBaseline = 'alphabetic';
  let maxW = 0;
  for (const line of lines) {
    const w = measure.measureText(line).width;
    if (w > maxW) maxW = w;
  }

  // Match the browser's inline layout instead of guessing it. CSS line-height
  // (a multiplier) makes each line box `lineH` tall. Within that box the font's
  // content area — its ascent+descent — is vertically centered, so the gap
  // above the ascent (half-leading) is (lineH - (ascent+descent)) / 2. We draw
  // on the alphabetic baseline at `halfLeading + ascent` so raster row 0 lines
  // up with the CSS line box top that Range.getBoundingClientRect reports, and
  // the glyphs sit exactly where the contenteditable put them.
  const lineH = opts.size * LINE_HEIGHT;
  // Baseline of the first line relative to raster row 0 (= the CSS line box
  // top). Prefer the value measured off the live element; otherwise fall back
  // to the CSS half-leading formula using the font's own metrics.
  let firstBaseline = opts.firstBaseline;
  if (firstBaseline == null) {
    const m = measure.measureText('Ag|');
    const ascent  = m.fontBoundingBoxAscent;
    const descent = m.fontBoundingBoxDescent;
    firstBaseline = (lineH - (ascent + descent)) / 2 + ascent;
  }
  const bottomPad = Math.ceil(opts.size * 0.3);
  const width  = Math.max(1, Math.ceil(maxW) + 2);
  const height = Math.max(1, Math.ceil(lineH * lines.length) + bottomPad);

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  ctx.font = fontSpec;
  ctx.textBaseline = 'alphabetic';
  const { r, g, b } = opts.color;
  ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], 0, firstBaseline + i * lineH);
  }

  const pixels = ctx.getImageData(0, 0, width, height);

  // Measure how many fully-transparent rows sit above the first ink pixel.
  let topOffset = 0;
  outer: for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels.data[(y * width + x) * 4 + 3] > 0) break outer;
    }
    topOffset++;
  }

  return { pixels, width, height, topOffset };
}

/**
 * Composite a rasterized text block into a document-sized layer buffer at
 * (dx, dy), using straight (non-premultiplied) source-over — the same blend as
 * the flatten/paste paths. Pixels landing off-canvas are clipped. Mutates
 * `layerPixels`. Returns the dirty rect, or null if nothing landed on-canvas.
 */
export function blitText(
  layerPixels: ImageData, docW: number, docH: number,
  text: RasterizedText, dx: number, dy: number,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  dx = Math.round(dx);
  dy = Math.round(dy);
  const dst = layerPixels.data;
  const src = text.pixels.data;
  const tw = text.width, th = text.height;
  let minX = docW, minY = docH, maxX = -1, maxY = -1;

  for (let sy = 0; sy < th; sy++) {
    const ty = sy + dy;
    if (ty < 0 || ty >= docH) continue;
    for (let sx = 0; sx < tw; sx++) {
      const tx = sx + dx;
      if (tx < 0 || tx >= docW) continue;
      const s = (sy * tw + sx) * 4;
      const sa = src[s + 3];
      if (sa === 0) continue;
      const d = (ty * docW + tx) * 4;
      const fa = sa / 255;
      const da = dst[d + 3] / 255;
      const outA = fa + da * (1 - fa);
      if (outA <= 0) { dst[d] = dst[d + 1] = dst[d + 2] = dst[d + 3] = 0; }
      else {
        const inv = 1 / outA;
        dst[d] = Math.round((src[s] * fa + dst[d] * da * (1 - fa)) * inv);
        dst[d + 1] = Math.round((src[s + 1] * fa + dst[d + 1] * da * (1 - fa)) * inv);
        dst[d + 2] = Math.round((src[s + 2] * fa + dst[d + 2] * da * (1 - fa)) * inv);
        dst[d + 3] = Math.round(outA * 255);
      }
      if (tx < minX) minX = tx;
      if (tx > maxX) maxX = tx;
      if (ty < minY) minY = ty;
      if (ty > maxY) maxY = ty;
    }
  }
  if (maxX < 0) return null;
  return { minX, minY, maxX, maxY };
}
