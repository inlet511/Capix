import type { Renderer } from './canvas/renderer';

/**
 * Bridge between the command layer and the live WebGL renderer.
 *
 * The renderer instance lives inside Canvas.svelte; commands issued from the
 * AI/HTTP layer need a way to push pixel changes to the GPU without importing
 * Svelte component internals. Canvas registers its renderer here on mount.
 */
class Bridge {
  private renderer: Renderer | null = null;

  attachRenderer(r: Renderer | null) {
    this.renderer = r;
  }

  get hasRenderer(): boolean {
    return this.renderer !== null;
  }

  // Re-upload a full layer texture (after a scripted edit). `linear` selects
  // bilinear filtering — used by the free-transform float for a smooth preview.
  uploadLayer(layerId: string, pixels: ImageData, linear = false) {
    this.renderer?.updateLayerTexture(layerId, pixels, linear);
  }

  // Re-upload only a sub-region of a layer texture (used by undo/redo to push
  // just the changed rectangle back to the GPU).
  uploadLayerRegion(
    layerId: string, pixels: ImageData,
    x: number, y: number, width: number, height: number,
  ) {
    this.renderer?.updateLayerTextureRegion(layerId, pixels, x, y, width, height);
  }

  removeLayer(layerId: string) {
    this.renderer?.removeLayerTexture(layerId);
  }

  resize(width: number, height: number) {
    this.renderer?.resize(width, height);
  }

  // Read the currently composited canvas as raw RGBA bytes.
  readComposite(): Uint8Array | null {
    return this.renderer?.getPixels() ?? null;
  }
}

export const bridge = new Bridge();
