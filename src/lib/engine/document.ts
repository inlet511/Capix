export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  opacity: number; // 0-1
  blendMode: BlendMode;
  pixels: ImageData | null;
  // Off-canvas source cache (需求5): the full imported image and where its
  // top-left sits in current document coordinates (x/y may be negative or beyond
  // the canvas). Only the on-canvas portion lives in `pixels`; when the canvas
  // grows or is cropped outward, previously-clipped content is re-blitted from
  // here. It's a rebuildable cache — not persisted to .capix.
  source?: { data: Uint8ClampedArray; w: number; h: number; x: number; y: number } | null;
  // Layer styles (投影/描边/外发光/颜色叠加). Persisted to .capix. Effects are
  // baked to document-sized textures on demand (see engine/layer-effects) and
  // cached in the non-persistent _fx* fields below.
  style?: LayerStyle | null;
  // Rebuildable effect texture caches — NOT persisted; recomputed from `style`
  // whenever the layer pixels or the style change. `below` draws behind the
  // layer (drop shadow, outer glow), `above` draws in front (stroke, color
  // overlay). Null when that side has no active effect.
  _fxBelow?: ImageData | null;
  _fxAbove?: ImageData | null;
}

// A single layer's attached styles. Each effect is optional; when present its
// `enabled` flag gates it (so the dialog can keep params while toggling off).
export interface LayerStyle {
  dropShadow?: {
    enabled: boolean;
    color: string;      // hex
    opacity: number;    // 0-1
    offsetX: number;    // px
    offsetY: number;    // px
    blur: number;       // px gaussian radius
  };
  outerGlow?: {
    enabled: boolean;
    color: string;
    opacity: number;
    blur: number;       // px
    spread: number;     // 0-1, pushes the glow outward before blurring
  };
  stroke?: {
    enabled: boolean;
    color: string;
    opacity: number;
    width: number;      // px
    position: 'outer' | 'inner' | 'center';
  };
  colorOverlay?: {
    enabled: boolean;
    color: string;
    opacity: number;
  };
}

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'soft-light'
  | 'hard-light'
  | 'difference';

export interface Document {
  width: number;
  height: number;
  layers: Layer[];
  activeLayerId: string | null;
}

let idCounter = 0;

export function createLayer(
  width: number,
  height: number,
  name?: string
): Layer {
  const id = `layer_${++idCounter}_${Date.now()}`;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  const pixels = ctx.getImageData(0, 0, width, height);
  return {
    id,
    name: name ?? `Layer ${idCounter}`,
    visible: true,
    locked: false,
    opacity: 1,
    blendMode: 'normal',
    pixels,
  };
}

// Build a layer whose pixels come from a raw RGBA buffer (e.g. a loaded image).
export function createLayerFromPixels(
  width: number,
  height: number,
  rgba: Uint8ClampedArray | Uint8Array,
  name?: string,
): Layer {
  const layer = createLayer(width, height, name);
  if (layer.pixels) layer.pixels.data.set(rgba);
  return layer;
}

export function createDocument(width: number, height: number): Document {
  const bg = createLayer(width, height, 'Background');
  // Fill background white
  if (bg.pixels) {
    const data = bg.pixels.data;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = 255;
    }
  }
  return { width, height, layers: [bg], activeLayerId: bg.id };
}

// Build a fresh single-layer document from a raw RGBA buffer (a loaded image).
// Used when opening a plain image "as a new document" (replacing the current
// one) — the layer is exactly document-sized so the paint/selection invariant
// holds immediately.
export function createDocumentFromLayer(
  width: number, height: number,
  rgba: Uint8ClampedArray | Uint8Array, name?: string,
): Document {
  const layer = createLayerFromPixels(width, height, rgba, name ?? 'Background');
  return { width, height, layers: [layer], activeLayerId: layer.id };
}
