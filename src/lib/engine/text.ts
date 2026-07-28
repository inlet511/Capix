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
}

export interface RasterizedText {
  pixels: ImageData; // tightly sized to the text bounds
  width: number;
  height: number;
}

// Line spacing as a multiple of font size (typical default leading).
const LINE_HEIGHT = 1.25;

/**
 * Render `text` into a tightly-sized ImageData. Supports multiple lines split
 * on '\n'. The result's origin is the top-left of the text block; the caller
 * positions it in the document. Returns null if the text is empty or measures
 * to nothing.
 */
export function rasterizeText(opts: TextOptions): RasterizedText | null {
  const lines = opts.text.split('\n');
  if (opts.text.length === 0) return null;

  const fontSpec = `${opts.size}px ${opts.font}`;
  // First pass: measure on a scratch context.
  const measure = new OffscreenCanvas(1, 1).getContext('2d')!;
  measure.font = fontSpec;
  let maxW = 0;
  for (const line of lines) {
    const w = measure.measureText(line).width;
    if (w > maxW) maxW = w;
  }
  const lineH = opts.size * LINE_HEIGHT;
  // Pad by the font size so descenders/overhangs aren't clipped.
  const pad = Math.ceil(opts.size * 0.3);
  const width = Math.max(1, Math.ceil(maxW) + pad * 2);
  const height = Math.max(1, Math.ceil(lineH * lines.length) + pad * 2);

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  ctx.font = fontSpec;
  ctx.textBaseline = 'top';
  const { r, g, b } = opts.color;
  ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], pad, pad + i * lineH);
  }

  const pixels = ctx.getImageData(0, 0, width, height);
  return { pixels, width, height };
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
