<script lang="ts">
  import { onMount } from 'svelte';
  import { editor } from '../stores/editor.svelte';
  import { Renderer } from '../canvas/renderer';
  import { StrokeSession, hexToRgb } from '../engine';
  import { bridge } from '../bridge';

  let containerEl: HTMLDivElement;
  let canvasEl: HTMLCanvasElement;
  let renderer: Renderer;
  let animId = 0;
  let isPanning = false;
  let lastMouse = { x: 0, y: 0 };
  let stroke: StrokeSession | null = null;

  onMount(() => {
    renderer = new Renderer(canvasEl);
    renderer.resize(editor.doc.width, editor.doc.height);
    for (const layer of editor.doc.layers) {
      if (layer.pixels) renderer.updateLayerTexture(layer.id, layer.pixels);
    }
    // Expose the renderer so the command bridge can push pixel updates.
    bridge.attachRenderer(renderer);
    startLoop();
    return () => {
      cancelAnimationFrame(animId);
      bridge.attachRenderer(null);
      renderer.destroy();
    };
  });

  function startLoop() {
    const frame = () => {
      const rect = containerEl.getBoundingClientRect();
      renderer.render(
        editor.doc.layers.map(l => ({
          id: l.id, visible: l.visible,
          opacity: l.opacity, blendMode: 0
        })),
        editor.zoom, editor.panX, editor.panY,
        rect.width, rect.height
      );
      animId = requestAnimationFrame(frame);
    };
    animId = requestAnimationFrame(frame);
  }

  function screenToDoc(sx: number, sy: number): { x: number; y: number } {
    const rect = containerEl.getBoundingClientRect();
    const viewCX = rect.width / 2;
    const viewCY = rect.height / 2;
    const docCX = editor.doc.width / 2;
    const docCY = editor.doc.height / 2;
    const x = (sx - viewCX - editor.panX) / editor.zoom + docCX;
    const y = (sy - viewCY - editor.panY) / editor.zoom + docCY;
    return { x, y };
  }

  function handleWheel(e: WheelEvent) {
    e.preventDefault();
    if (e.ctrlKey) {
      const factor = e.deltaY > 0 ? 0.9 : 1.1;
      editor.setZoom(editor.zoom * factor);
    } else {
      editor.panX -= e.deltaX;
      editor.panY -= e.deltaY;
    }
  }

  // Push the stroke's dirty region to the GPU, then reset it.
  function flushStroke(layerId: string) {
    if (!stroke || !stroke.hasDirty) return;
    const layer = editor.activeLayer;
    if (!layer?.pixels) return;
    const d = stroke.dirty;
    renderer.updateLayerTextureRegion(
      layerId, layer.pixels,
      d.minX, d.minY, d.maxX - d.minX + 1, d.maxY - d.minY + 1
    );
    stroke.clearDirty();
  }

  function handlePointerDown(e: PointerEvent) {
    const rect = containerEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    lastMouse = { x: e.clientX, y: e.clientY };

    if (e.button === 1) {
      isPanning = true;
      canvasEl.setPointerCapture(e.pointerId);
      return;
    }

    if (e.button === 0 && editor.activeTool === 'brush') {
      const layer = editor.activeLayer;
      if (!layer || !layer.pixels || layer.locked) return;
      canvasEl.setPointerCapture(e.pointerId);
      stroke = new StrokeSession(layer.pixels, editor.doc.width, editor.doc.height, {
        size: editor.brushSize,
        hardness: editor.brushHardness,
        color: hexToRgb(editor.foregroundColor),
      });
      const p = screenToDoc(sx, sy);
      stroke.begin(p.x, p.y);
      flushStroke(layer.id);
    }
  }

  function handlePointerMove(e: PointerEvent) {
    const rect = containerEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (isPanning) {
      editor.panX += e.clientX - lastMouse.x;
      editor.panY += e.clientY - lastMouse.y;
      lastMouse = { x: e.clientX, y: e.clientY };
      return;
    }

    if (stroke && editor.activeTool === 'brush') {
      const layer = editor.activeLayer;
      if (!layer) return;
      const p = screenToDoc(sx, sy);
      stroke.to(p.x, p.y);
      flushStroke(layer.id);
    }
  }

  function handlePointerUp(e: PointerEvent) {
    if (isPanning) { isPanning = false; }
    if (stroke) {
      const layer = editor.activeLayer;
      if (layer?.pixels) renderer.updateLayerTexture(layer.id, layer.pixels);
      stroke = null;
    }
    canvasEl.releasePointerCapture(e.pointerId);
  }
</script>

<div class="canvas-container" bind:this={containerEl}>
  <canvas bind:this={canvasEl}
          onwheel={handleWheel}
          onpointerdown={handlePointerDown}
          onpointermove={handlePointerMove}
          onpointerup={handlePointerUp}></canvas>
</div>

<style>
  .canvas-container {
    width: 100%;
    height: 100%;
    position: relative;
    cursor: crosshair;
  }
  canvas {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
  }
</style>
