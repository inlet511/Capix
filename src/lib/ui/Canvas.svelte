<script lang="ts">
  import { onMount } from 'svelte';
  import { editor } from '../stores/editor.svelte';
  import { Renderer } from '../canvas/renderer';
  import { StrokeSession, hexToRgb, bucketFill, solidFill } from '../engine';
  import { shiftPixels, liftSelection, pasteFloat } from '../engine/transform';
  import { rasterizeText, blitText } from '../engine/text';
  import {
    rasterizeRect, rasterizeEllipse, rasterizePolygon, magicWandSelect, boundarySegments,
  } from '../engine/selection';
  import type { PixelEditToken } from '../engine/history-pixels';
  import { bridge } from '../bridge';

  // Snapshot token for the in-progress interactive pixel edit (brush/move),
  // captured on pointer-down and committed to history on pointer-up.
  let editToken: PixelEditToken | null = null;

  let containerEl: HTMLDivElement;
  let canvasEl: HTMLCanvasElement;
  let overlayEl: HTMLCanvasElement;   // 2D overlay for selection marching ants + preview
  let renderer: Renderer;
  let animId = 0;
  let isPanning = false;
  let lastMouse = { x: 0, y: 0 };
  let stroke: StrokeSession | null = null;

  // Marquee drag state (document coords).
  let marquee: { x0: number; y0: number; x1: number; y1: number } | null = null;

  // Lasso freehand path (flat [x0,y0,x1,y1,...] in document coords).
  let lasso: number[] | null = null;

  // Crop drag rect (document coords).
  let crop: { x0: number; y0: number; x1: number; y1: number } | null = null;

  // Text tool: an active input box placed at a document point. `textEntry` holds
  // the document-space anchor + current draft while the floating <textarea> is
  // open; committing rasterizes it into the active layer.
  let textEntry = $state<{ docX: number; docY: number; value: string } | null>(null);
  let textInputEl = $state<HTMLTextAreaElement | undefined>();

  // Move-tool drag state. Records the screen point where the drag began and the
  // layer being moved; the live offset accumulates into editor.moveOffset*.
  // When a selection is active, the selected pixels are "lifted" into `float`
  // (a document-sized ImageData) on first real movement and rendered as a
  // temporary layer that follows the offset; the layer buffer shows the vacated
  // hole underneath. `lifted` guards the one-time lift.
  let moving:
    | { startX: number; startY: number; layerId: string; hasSelection: boolean }
    | null = null;
  let float: ImageData | null = null;
  let lifted = false;
  const FLOAT_ID = '__move_float__';

  // Cached selection boundary (doc-space segments) + the version it was built
  // from, so we only re-extract when the selection actually changes.
  let boundary: Float32Array = new Float32Array(0);
  let boundaryVersion = -1;
  let antsPhase = 0; // animated dash offset for marching ants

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
      // Publish viewport size so the store can compute fit-to-window zoom.
      if (rect.width !== editor.viewportW) editor.viewportW = rect.width;
      if (rect.height !== editor.viewportH) editor.viewportH = rect.height;
      const activeId = editor.doc.activeLayerId;
      // When a selection has been lifted, the offset rides on the floating
      // buffer and the layer (with its hole) stays put; otherwise the whole
      // active layer follows the drag offset.
      const layerFollows = (id: string) => !float && id === activeId;
      const list = editor.doc.layers.map(l => ({
        id: l.id, visible: l.visible,
        opacity: l.opacity, blendMode: 0,
        offsetX: layerFollows(l.id) ? editor.moveOffsetX : 0,
        offsetY: layerFollows(l.id) ? editor.moveOffsetY : 0,
      }));
      if (float) {
        // Draw the floating selection directly above the active layer.
        const idx = list.findIndex(l => l.id === activeId);
        list.splice(idx + 1, 0, {
          id: FLOAT_ID, visible: true, opacity: 1, blendMode: 0,
          offsetX: editor.moveOffsetX, offsetY: editor.moveOffsetY,
        });
      }
      renderer.render(list, editor.zoom, editor.panX, editor.panY, rect.width, rect.height);
      antsPhase = (antsPhase + 1) % 16;
      drawOverlay(rect.width, rect.height);
      animId = requestAnimationFrame(frame);
    };
    animId = requestAnimationFrame(frame);
  }

  // Map a document-space point to a screen-space point (inverse of screenToDoc).
  function docToScreen(dx: number, dy: number, vw: number, vh: number) {
    const viewCX = vw / 2;
    const viewCY = vh / 2;
    const docCX = editor.doc.width / 2;
    const docCY = editor.doc.height / 2;
    return {
      x: (dx - docCX) * editor.zoom + viewCX + editor.panX,
      y: (dy - docCY) * editor.zoom + viewCY + editor.panY,
    };
  }

  // Redraw the selection overlay: committed selection as animated marching
  // ants, plus the live marquee rectangle/ellipse while dragging.
  function drawOverlay(vw: number, vh: number) {
    if (overlayEl.width !== vw || overlayEl.height !== vh) {
      overlayEl.width = vw;
      overlayEl.height = vh;
    }
    const ctx = overlayEl.getContext('2d')!;
    ctx.clearRect(0, 0, vw, vh);

    // Crisp 1px outline around the document bounds, so the canvas content area
    // is clearly delimited from the surrounding pasteboard.
    {
      const tl = docToScreen(0, 0, vw, vh);
      const br = docToScreen(editor.doc.width, editor.doc.height, vw, vh);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)';
      ctx.lineWidth = 1;
      // +0.5 aligns the stroke to the pixel grid for a sharp line.
      ctx.strokeRect(
        Math.round(tl.x) + 0.5, Math.round(tl.y) + 0.5,
        Math.round(br.x - tl.x), Math.round(br.y - tl.y),
      );
    }

    // Rebuild the boundary path when the selection changes.
    if (editor.selectionVersion !== boundaryVersion) {
      boundary = editor.selection ? boundarySegments(editor.selection) : new Float32Array(0);
      boundaryVersion = editor.selectionVersion;
    }

    // Marching ants for the committed selection.
    if (boundary.length) {
      ctx.beginPath();
      for (let i = 0; i < boundary.length; i += 4) {
        const a = docToScreen(boundary[i], boundary[i + 1], vw, vh);
        const b = docToScreen(boundary[i + 2], boundary[i + 3], vw, vh);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      // Two overlaid dashed strokes (white then offset black) give the classic
      // high-contrast marching-ants look on any background.
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.lineDashOffset = -antsPhase / 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.lineDashOffset = -antsPhase / 2 + 4;
      ctx.strokeStyle = '#000000';
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Live marquee preview while dragging.
    if (marquee) {
      const a = docToScreen(marquee.x0, marquee.y0, vw, vh);
      const b = docToScreen(marquee.x1, marquee.y1, vw, vh);
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
      const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#ffffff';
      ctx.beginPath();
      if (editor.marqueeShape === 'ellipse') {
        ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      } else {
        ctx.rect(x, y, w, h);
      }
      ctx.stroke();
      ctx.strokeStyle = '#000000';
      ctx.lineDashOffset = 4;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Live lasso path preview while dragging.
    if (lasso && lasso.length >= 2) {
      ctx.beginPath();
      const p0 = docToScreen(lasso[0], lasso[1], vw, vh);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 2; i < lasso.length; i += 2) {
        const p = docToScreen(lasso[i], lasso[i + 1], vw, vh);
        ctx.lineTo(p.x, p.y);
      }
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.strokeStyle = '#000000';
      ctx.lineDashOffset = 4;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Crop preview: darken everything outside the crop rect, outline the rect.
    if (crop) {
      const a = docToScreen(crop.x0, crop.y0, vw, vh);
      const b = docToScreen(crop.x1, crop.y1, vw, vh);
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
      const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      // Dim overlay with a clear "hole" for the kept region.
      ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
      ctx.beginPath();
      ctx.rect(0, 0, vw, vh);
      ctx.rect(x, y, w, h);
      ctx.fill('evenodd');
      // Outline.
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    }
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

  // Zoom in/out so the given screen point (sx, sy) stays visually fixed. Used
  // by the zoom tool (click-zoom) and could be wired to the scroll wheel too.
  function zoomAtScreenPoint(sx: number, sy: number, factor: number) {
    const rect = containerEl.getBoundingClientRect();
    const vw = rect.width, vh = rect.height;
    // Document point under the cursor before the zoom.
    const docPt = screenToDoc(sx, sy);
    const newZoom = Math.max(0.1, Math.min(32, editor.zoom * factor));
    // After applying newZoom, where would docPt map to in screen space?
    // screenX = (docX - docW/2) * newZoom + vw/2 + panX
    // We want that to equal (sx). Solve for panX:
    editor.panX = sx - (docPt.x - editor.doc.width / 2) * newZoom - vw / 2;
    editor.panY = sy - (docPt.y - editor.doc.height / 2) * newZoom - vh / 2;
    editor.zoom = newZoom;
  }

  // Rasterize the open text entry into the active layer, then close it. No-op
  // if there's no entry or it's empty. Recorded as one undoable edit.
  function commitText() {
    const entry = textEntry;
    if (!entry) return;
    textEntry = null;
    const value = entry.value;
    if (!value) return;
    const layer = editor.activeLayer;
    if (!layer?.pixels || layer.locked) return;
    const raster = rasterizeText({
      text: value,
      font: editor.textFont,
      size: editor.textSize,
      color: hexToRgb(editor.foregroundColor),
    });
    if (!raster) return;
    editor.recordPixelEdit('文字', () => {
      const dirty = blitText(
        layer.pixels!, editor.doc.width, editor.doc.height,
        raster, entry.docX, entry.docY,
      );
      if (dirty) renderer.updateLayerTexture(layer.id, layer.pixels!);
    }, layer);
  }

  function cancelText() { textEntry = null; }

  function onTextKeydown(e: KeyboardEvent) {
    // Enter commits; Shift+Enter inserts a newline; Escape cancels.
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      commitText();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelText();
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

    if (e.button === 0 && editor.activeTool === 'move') {
      const layer = editor.activeLayer;
      if (!layer || !layer.pixels || layer.locked) return;
      canvasEl.setPointerCapture(e.pointerId);
      // Snapshot before the move; committed on pointer-up after the paste-back.
      editToken = editor.beginPixelEdit(layer);
      moving = {
        startX: e.clientX, startY: e.clientY, layerId: layer.id,
        hasSelection: editor.hasSelection,
      };
      float = null;
      lifted = false;
      editor.moveOffsetX = 0;
      editor.moveOffsetY = 0;
      return;
    }

    if (e.button === 0 && editor.activeTool === 'marquee') {
      canvasEl.setPointerCapture(e.pointerId);
      const p = screenToDoc(sx, sy);
      marquee = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      return;
    }

    if (e.button === 0 && editor.activeTool === 'lasso') {
      canvasEl.setPointerCapture(e.pointerId);
      const p = screenToDoc(sx, sy);
      lasso = [p.x, p.y];
      return;
    }

    if (e.button === 0 && editor.activeTool === 'crop') {
      canvasEl.setPointerCapture(e.pointerId);
      const p = screenToDoc(sx, sy);
      crop = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      return;
    }

    if (e.button === 0 && editor.activeTool === 'text') {
      // Commit any open entry first, then open a fresh input at the click point.
      commitText();
      const p = screenToDoc(sx, sy);
      textEntry = { docX: p.x, docY: p.y, value: '' };
      queueMicrotask(() => textInputEl?.focus());
      return;
    }

    if (e.button === 0 && editor.activeTool === 'eyedropper') {
      const layer = editor.activeLayer;
      if (!layer?.pixels) return;
      const p = screenToDoc(sx, sy);
      const ix = Math.floor(p.x), iy = Math.floor(p.y);
      if (ix < 0 || iy < 0 || ix >= editor.doc.width || iy >= editor.doc.height) return;
      const d = layer.pixels.data;
      const off = (iy * editor.doc.width + ix) * 4;
      editor.foregroundColor = '#' + [d[off], d[off + 1], d[off + 2]]
        .map(v => v.toString(16).padStart(2, '0')).join('');
      return;
    }

    if (e.button === 0 && editor.activeTool === 'wand') {
      const layer = editor.activeLayer;
      if (!layer?.pixels) return;
      const p = screenToDoc(sx, sy);
      const mask = magicWandSelect(
        layer.pixels.data, editor.doc.width, editor.doc.height,
        p.x, p.y, editor.wandTolerance,
      );
      editor.setSelection(mask);
      return;
    }

    if (e.button === 0 && editor.activeTool === 'zoom') {
      // Click zooms in; Alt-click zooms out. Anchor the zoom at the click point
      // so it stays put on screen (adjust pan to compensate for the scale).
      const factor = e.altKey ? 1 / 1.5 : 1.5;
      zoomAtScreenPoint(sx, sy, factor);
      return;
    }

    if (e.button === 0 && editor.activeTool === 'bucket') {
      const layer = editor.activeLayer;
      if (!layer || !layer.pixels || layer.locked) return;
      const p = screenToDoc(sx, sy);
      const rgb = hexToRgb(editor.foregroundColor);
      // Single-click edit: snapshot + fill + record in one shot.
      editor.recordPixelEdit(editor.bucketMode === 'fill' ? '填充' : '油漆桶', () => {
        const dirty = editor.bucketMode === 'fill'
          ? solidFill(
              layer.pixels!, editor.doc.width, editor.doc.height,
              rgb, 255, editor.selectionData,
            )
          : bucketFill(
              layer.pixels!, editor.doc.width, editor.doc.height,
              p.x, p.y, rgb, editor.bucketTolerance, editor.selectionData,
            );
        if (dirty) {
          renderer.updateLayerTextureRegion(
            layer.id, layer.pixels!,
            dirty.minX, dirty.minY,
            dirty.maxX - dirty.minX + 1, dirty.maxY - dirty.minY + 1,
          );
        }
      }, layer);
      return;
    }

    if (e.button === 0 && (editor.activeTool === 'brush' || editor.activeTool === 'eraser')) {
      const layer = editor.activeLayer;
      if (!layer || !layer.pixels || layer.locked) return;
      canvasEl.setPointerCapture(e.pointerId);
      // Snapshot before the stroke starts; committed on pointer-up.
      editToken = editor.beginPixelEdit(layer);
      stroke = new StrokeSession(layer.pixels, editor.doc.width, editor.doc.height, {
        size: editor.brushSize,
        hardness: editor.brushHardness,
        color: hexToRgb(editor.foregroundColor),
        mask: editor.selectionData,
        erase: editor.activeTool === 'eraser',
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

    if (moving) {
      // Screen delta -> document delta (undo the zoom). The layer follows the
      // cursor 1:1 on screen at any zoom level.
      editor.moveOffsetX = (e.clientX - moving.startX) / editor.zoom;
      editor.moveOffsetY = (e.clientY - moving.startY) / editor.zoom;

      // On the first real movement of a selection move, lift the selected
      // pixels into a floating buffer and blank the vacated area of the layer.
      // Deferred to first motion so a stray click never disturbs the pixels.
      if (moving.hasSelection && !lifted &&
          (editor.moveOffsetX !== 0 || editor.moveOffsetY !== 0)) {
        const layer = editor.doc.layers.find(l => l.id === moving!.layerId);
        const mask = editor.selectionData;
        if (layer?.pixels && mask) {
          float = liftSelection(layer.pixels, editor.doc.width, editor.doc.height, mask);
          renderer.updateLayerTexture(FLOAT_ID, float);
          renderer.updateLayerTexture(layer.id, layer.pixels); // show the hole
        }
        lifted = true;
      }
      return;
    }

    if (marquee && editor.activeTool === 'marquee') {
      const p = screenToDoc(sx, sy);
      marquee.x1 = p.x;
      marquee.y1 = p.y;
      return;
    }

    if (lasso && editor.activeTool === 'lasso') {
      const p = screenToDoc(sx, sy);
      lasso.push(p.x, p.y);
      return;
    }

    if (crop && editor.activeTool === 'crop') {
      const p = screenToDoc(sx, sy);
      crop.x1 = p.x;
      crop.y1 = p.y;
      return;
    }

    if (stroke && (editor.activeTool === 'brush' || editor.activeTool === 'eraser')) {
      const layer = editor.activeLayer;
      if (!layer) return;
      const p = screenToDoc(sx, sy);
      stroke.to(p.x, p.y);
      flushStroke(layer.id);
    }
  }

  function handlePointerUp(e: PointerEvent) {
    if (isPanning) { isPanning = false; }

    if (moving) {
      const layer = editor.doc.layers.find(l => l.id === moving!.layerId);
      const dx = editor.moveOffsetX;
      const dy = editor.moveOffsetY;
      if (layer?.pixels) {
        if (float) {
          // Selection move: paste the floating pixels back onto the (already
          // vacated) layer at the drag offset, then move the marching ants to
          // follow the pixels — matching Photoshop's move-selection behavior.
          pasteFloat(layer.pixels, editor.doc.width, editor.doc.height, float, dx, dy);
          renderer.updateLayerTexture(layer.id, layer.pixels);
          renderer.removeLayerTexture(FLOAT_ID);
          editor.shiftSelection(dx, dy);
        } else {
          // Whole-layer move: bake the offset into the buffer so it stays
          // aligned to document space for every other tool.
          shiftPixels(layer.pixels, editor.doc.width, editor.doc.height, dx, dy);
          renderer.updateLayerTexture(layer.id, layer.pixels);
        }
      }
      editor.moveOffsetX = 0;
      editor.moveOffsetY = 0;
      moving = null;
      float = null;
      lifted = false;
      // Record the whole move (hole + paste) as one undoable edit.
      editor.commitPixelEdit(editToken, '移动');
      editToken = null;
      canvasEl.releasePointerCapture(e.pointerId);
      return;
    }

    if (marquee) {
      const { x0, y0, x1, y1 } = marquee;
      marquee = null;
      // A click without a drag clears the selection; a real drag commits it.
      if (Math.abs(x1 - x0) < 1 || Math.abs(y1 - y0) < 1) {
        editor.clearSelection();
      } else {
        const feather = editor.marqueeFeather;
        const mask = editor.marqueeShape === 'ellipse'
          ? rasterizeEllipse(editor.doc.width, editor.doc.height, x0, y0, x1, y1, feather)
          : rasterizeRect(editor.doc.width, editor.doc.height, x0, y0, x1, y1, feather);
        editor.setSelection(mask);
      }
    }

    if (lasso) {
      const pts = lasso;
      lasso = null;
      // Fewer than 6 values (3 points) can't enclose an area; treat as click.
      if (pts.length < 6) {
        editor.clearSelection();
      } else {
        editor.setSelection(rasterizePolygon(editor.doc.width, editor.doc.height, pts));
      }
    }

    if (crop) {
      const { x0, y0, x1, y1 } = crop;
      crop = null;
      const left = Math.max(0, Math.min(x0, x1));
      const top = Math.max(0, Math.min(y0, y1));
      const right = Math.min(editor.doc.width, Math.max(x0, x1));
      const bottom = Math.min(editor.doc.height, Math.max(y0, y1));
      const w = right - left, h = bottom - top;
      // Ignore a tiny drag (accidental click); require a real rectangle.
      if (w >= 2 && h >= 2) {
        editor.cropDocument(left, top, w, h);
      }
    }

    if (stroke) {
      const layer = editor.activeLayer;
      if (layer?.pixels) renderer.updateLayerTexture(layer.id, layer.pixels);
      stroke = null;
      // Record the completed stroke as one undoable edit.
      editor.commitPixelEdit(editToken, editor.activeTool === 'eraser' ? '橡皮擦' : '画笔');
      editToken = null;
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
  <canvas class="overlay" bind:this={overlayEl}></canvas>

  {#if textEntry}
    {@const sp = docToScreen(textEntry.docX, textEntry.docY, editor.viewportW, editor.viewportH)}
    <textarea
      bind:this={textInputEl}
      class="text-input"
      bind:value={textEntry.value}
      onkeydown={onTextKeydown}
      onblur={commitText}
      spellcheck="false"
      style="left:{sp.x}px; top:{sp.y}px;
             font: {editor.textSize * editor.zoom}px {editor.textFont};
             color: {editor.foregroundColor};"
      placeholder="输入文字…回车确认"></textarea>
  {/if}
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
  /* The overlay sits above the WebGL canvas but must not eat pointer events. */
  .overlay {
    pointer-events: none;
  }
  /* Floating text-entry box, aligned to the click point in document space.
     Transparent background + no border so the on-screen text reads like it's
     being typed straight onto the canvas at the target size. */
  .text-input {
    position: absolute;
    transform: translateY(-0.1em);
    min-width: 40px;
    background: transparent;
    border: 1px dashed var(--accent);
    outline: none;
    padding: 0;
    margin: 0;
    resize: none;
    overflow: hidden;
    white-space: pre;
    line-height: 1.25;
    caret-color: var(--accent);
  }
</style>
