<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { editor } from '../stores/editor.svelte';
  import { Renderer } from '../canvas/renderer';
  import { StrokeSession, hexToRgb, bucketFill, solidFill, blendModeToInt, type StrokeOptions } from '../engine';
  import { rasterizeShape, rasterizeBezier, type ShapeStyle } from '../engine/shapes';
  import { shiftPixels, liftSelection, pasteFloat, invertAffine, type Affine } from '../engine/transform';
  import { rasterizeText, blitText } from '../engine/text';
  import {
    rasterizeRect, rasterizeEllipse, rasterizePolygon, magicWandSelect, boundarySegments,
    type SelectionOp,
  } from '../engine/selection';
  import type { PixelEditToken } from '../engine/history-pixels';
  import { bridge } from '../bridge';

  // Snapshot token for the in-progress interactive pixel edit (brush/move),
  // captured on pointer-down and committed to history on pointer-up.
  let editToken: PixelEditToken | null = null;

  // Stroke smoothing state: the "drawn position" that lags behind the mouse.
  // On each pointermove the drawn position moves toward the mouse by (1-s).
  let smoothPos: { x: number; y: number } | null = null;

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

  // Shape tool rubber-band drag (document coords); shiftKey = constrain.
  let shapeDrag: { x0: number; y0: number; x1: number; y1: number; shift: boolean } | null = null;

  // Last committed brush/pencil/eraser endpoint (document coords), for the PS
  // Shift-click straight-line-from-last-point behavior. Reset when the tool
  // changes or a fresh freehand stroke starts elsewhere.
  let lastPaint: { x: number; y: number } | null = null;

  // Pending Ctrl+Shift curve stroke (需求：曲线笔触). Two anchors + a draggable
  // control point; the brush stroke is rasterized along the quadratic Bézier on
  // release/confirm. `phase`: 'await-end' after the start point is set and we're
  // waiting for the Ctrl+Shift end click; 'adjust' once both ends exist and the
  // midpoint control handle can be dragged. $state so the DOM handle + App's
  // Enter/Esc hooks react.
  let curve = $state<{
    x0: number; y0: number; x1: number; y1: number;
    cx: number; cy: number;          // control point (starts at the midpoint)
    phase: 'adjust';
  } | null>(null);
  let curveDragging = false;          // dragging the control handle
  $effect(() => { editor.hasCurvePending = !!curve; });
  // Leaving the paint tools with a pending curve bakes it (like confirming).
  $effect(() => {
    const paint = editor.activeTool === 'brush' || editor.activeTool === 'eraser' || editor.activeTool === 'pencil';
    if (!paint) { if (curve) confirmCurve(); lastPaint = null; }
  });

  // Bézier curve tool. Anchors placed by click; each anchor has symmetric
  // control handles (out = anchor+h, in = anchor-h) built while dragging. The
  // path is committed on double-click / Enter, cancelled on Esc. $state so the
  // DOM handles + OptionsBar react.
  let bezier = $state<{ ax: number; ay: number; hx: number; hy: number }[] | null>(null);
  let bezierDrag = false;   // true while dragging out a handle for the last anchor
  // Grabbing an existing anchor or one of its handles to re-edit the pending
  // path (i = anchor index, part = which point). Independent of bezierDrag,
  // which is only the initial placement drag.
  let bezierEdit: { i: number; part: 'a' | 'in' | 'out' } | null = null;
  // Screen-space radius for grabbing an anchor/handle dot.
  const BEZIER_HIT_PX = 7;
  // True while hovering an anchor/handle so the cursor shows it's draggable.
  let bezierHoverPoint = $state(false);
  // Whether the pending path is closed (loop back to the first anchor). Set by
  // clicking near the first anchor; the path stays editable/pending until the
  // user bakes it with Enter / the options-bar button.
  let bezierClosed = $state(false);
  // Screen-space radius within which a click on the first anchor closes the path.
  const BEZIER_CLOSE_PX = 10;
  // True when the cursor is near the first anchor so a click would close the
  // path (drives a cursor hint + a highlighted close ring, like the poly lasso).
  let bezierNearStart = $state(false);
  // Mirror pending-bezier state to the store so App's Enter/Esc handler works.
  $effect(() => { editor.hasBezierPending = !!bezier && bezier.length > 0; });
  // Leaving the curve tool with an unfinished path commits it (like clicking away).
  $effect(() => {
    if (editor.activeTool !== 'curve' && bezier && bezier.length > 0) confirmBezier();
  });

  // Lasso freehand path (flat [x0,y0,x1,y1,...] in document coords).
  let lasso: number[] | null = null;

  // Polygonal lasso: vertices placed by clicking (flat [x0,y0,...] in doc
  // coords). Closed on double-click / Enter / clicking near the first vertex,
  // cancelled on Esc. $state so the overlay reacts. Screen-space distance (px)
  // within which a click on the first vertex closes the polygon.
  let polyLasso = $state<number[] | null>(null);
  const POLY_CLOSE_PX = 10;
  // True when the cursor is hovering near the polygon's first vertex (within
  // POLY_CLOSE_PX) so clicking would close it — drives a cursor hint + a
  // highlighted close ring in the overlay.
  let polyNearStart = $state(false);

  // The selection combine op captured at the start of a marquee/lasso gesture
  // (modifiers can change mid-drag, so we lock it at pointerdown). Polygon lasso
  // captures it when the first vertex is placed.
  let gestureSelOp: SelectionOp = 'new';
  // Mirror pending state to the store so App's Enter/Esc handler can drive it.
  $effect(() => { editor.hasPolyLassoPending = !!polyLasso && polyLasso.length >= 2; });
  // Leaving the lasso tool (or switching to freehand mode) with an unfinished
  // polygon closes it (like clicking away), matching the curve tool.
  $effect(() => {
    if ((editor.activeTool !== 'lasso' || editor.lassoMode !== 'polygon')
        && polyLasso && polyLasso.length > 0) confirmPolyLasso();
  });

  // Crop drag rect while first dragging out the box (document coords). Once the
  // drag ends this becomes null and `cropRect` (the pending, adjustable rect)
  // takes over.
  let crop: { x0: number; y0: number; x1: number; y1: number } | null = null;

  // Pending crop rect (normalized left/top/right/bottom in doc coords). Shown
  // with draggable handles until the user confirms (Enter) or cancels (Esc).
  // PS-style: dragging out a box doesn't crop immediately.
  let cropRect = $state<{ left: number; top: number; right: number; bottom: number } | null>(null);
  // Which handle is being dragged: corner/edge id, or 'move' for the whole box.
  let cropDrag: { handle: string; startX: number; startY: number;
                  start: { left: number; top: number; right: number; bottom: number } } | null = null;

  // Text tool: an active input box placed at a document point.
  // `boxed` = true means user dragged a fixed-size box; false = click → auto-width.
  let textEntry = $state<{ docX: number; docY: number; docW: number; docH: number; boxed: boolean; value: string } | null>(null);
  let textInputEl = $state<HTMLElement | undefined>();

  // Each committed-but-not-yet-confirmed text block lives here as a PendingFloat.
  // Multiple can coexist; each has its own ✥✓✕ handle bar on screen.
  // `origin` is the GPU layer offsetX/offsetY.
  // `anchor` is the doc-space point that aligns with the textarea top-left.
  // `topOffset` is the number of transparent rows above first ink in the raster —
  // origin.y = anchor.y + topOffset so GPU ink aligns with the textarea top edge.
  interface PendingFloat {
    id: string;
    pixels: ImageData;
    origin: { x: number; y: number };
    anchor: { x: number; y: number };
    topOffset: number;
  }
  let pendingFloats = $state<PendingFloat[]>([]);
  let floatSeq = 0; // monotonically increasing ID counter

  // Move-tool drag state. Records the screen point where the drag began and the
  // layer being moved; the live offset accumulates into editor.moveOffset*.
  // When a selection is active, the selected pixels are "lifted" into `float`
  // (a document-sized ImageData) on first real movement and rendered as a
  // temporary layer that follows the offset; the layer buffer shows the vacated
  // hole underneath. `lifted` guards the one-time lift.
  let moving:
    | { startX: number; startY: number; layerId: string; hasSelection: boolean }
    | null = null;

  // Free-transform drag gesture. `mode` names what the pointer grabbed:
  //   scale-<corner|edge> | rotate | move | pivot. `start` snapshots the
  //   transform params + pointer at grab so deltas are computed from a fixed base.
  let tfDrag: {
    mode: string;
    startSx: number; startSy: number;         // pointer at grab (screen px)
    startParams: { tx: number; ty: number; scaleX: number; scaleY: number; angle: number; pivotX: number; pivotY: number };
  } | null = null;
  // Screen-space hit radius for transform handles/pivot.
  const TF_HIT_PX = 9;
  let float: ImageData | null = null;
  let lifted = false;
  const FLOAT_ID = '__move_float__';
  const TRANSFORM_FLOAT_ID = '__transform_float__';

  // Convert a forward affine (src→dst) into its inverse as a column-major mat3
  // (what the composite vertex shader expects: dst doc pixel → src doc pixel).
  function invertAffineToMat3(fwd: Affine): number[] {
    const m = invertAffine(fwd);
    // column-major: [a, b, 0, c, d, 0, e, f, 1]
    return [m.a, m.b, 0, m.c, m.d, 0, m.e, m.f, 1];
  }

  // Apply a forward affine to a doc-space point.
  function applyAffine(m: Affine, x: number, y: number): { x: number; y: number } {
    return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
  }

  // The transform box's 8 control points + pivot in SCREEN space, derived from
  // the current transformState (srcRect corners pushed through the affine). The
  // box follows scale/rotation/translation so handles sit on the live preview.
  type TfPoints = {
    corners: { x: number; y: number }[];   // 4, order: TL, TR, BR, BL
    edges: { x: number; y: number }[];      // 4, order: T, R, B, L (midpoints)
    pivot: { x: number; y: number };
    center: { x: number; y: number };
  } | null;
  function transformPoints(vw: number, vh: number): TfPoints {
    const s = editor.transformState;
    if (!s) return null;
    const fwd = editor.transformMatrix();
    if (!fwd) return null;
    const r = s.srcRect;
    const docCorners = [
      { x: r.x, y: r.y }, { x: r.x + r.w, y: r.y },
      { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h },
    ].map(p => applyAffine(fwd, p.x, p.y));
    const corners = docCorners.map(p => docToScreen(p.x, p.y, vw, vh));
    const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const edges = [
      mid(corners[0], corners[1]), mid(corners[1], corners[2]),
      mid(corners[2], corners[3]), mid(corners[3], corners[0]),
    ];
    const pivot = docToScreen(s.pivotX, s.pivotY, vw, vh);
    const center = mid(corners[0], corners[2]);
    return { corners, edges, pivot, center };
  }

  // Hit-test the transform handles/pivot at screen (sx,sy). Returns the drag
  // mode or null. Priority: pivot > corners > edges > inside(move) > outside(rotate).
  function transformHitTest(sx: number, sy: number): string | null {
    const pts = transformPoints(editor.viewportW, editor.viewportH);
    if (!pts) return null;
    if (Math.hypot(sx - pts.pivot.x, sy - pts.pivot.y) <= TF_HIT_PX) return 'pivot';
    const cornerNames = ['scale-tl', 'scale-tr', 'scale-br', 'scale-bl'];
    for (let i = 0; i < 4; i++) {
      if (Math.hypot(sx - pts.corners[i].x, sy - pts.corners[i].y) <= TF_HIT_PX) return cornerNames[i];
    }
    const edgeNames = ['scale-t', 'scale-r', 'scale-b', 'scale-l'];
    for (let i = 0; i < 4; i++) {
      if (Math.hypot(sx - pts.edges[i].x, sy - pts.edges[i].y) <= TF_HIT_PX) return edgeNames[i];
    }
    // Inside the (possibly rotated) quad → move; otherwise rotate.
    return pointInQuad(sx, sy, pts.corners) ? 'move' : 'rotate';
  }

  // Even-odd point-in-polygon for the 4-corner (possibly rotated) box.
  function pointInQuad(px: number, py: number, q: { x: number; y: number }[]): boolean {
    let inside = false;
    for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
      const xi = q[i].x, yi = q[i].y, xj = q[j].x, yj = q[j].y;
      if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  // Cached selection boundary (doc-space segments) + the version it was built
  // from, so we only re-extract when the selection actually changes.
  let boundary: Float32Array = new Float32Array(0);
  let boundaryVersion = -1;
  let antsPhase = 0; // animated dash offset for marching ants

  // Last cursor position in doc space, for the brush/pencil shape preview
  // (需求4). Null when the pointer is outside the canvas.
  let cursorDoc: { x: number; y: number } | null = null;

  onMount(() => {
    renderer = new Renderer(canvasEl);
    renderer.resize(editor.doc.width, editor.doc.height);
    for (const layer of editor.doc.layers) {
      if (layer.pixels) renderer.updateLayerTexture(layer.id, layer.pixels);
    }
    // Expose the renderer so the command bridge can push pixel updates.
    bridge.attachRenderer(renderer);
    editor.cancelTextFloatFn  = cancelTextFloat;
    editor.confirmTextFloatFn = confirmTextFloat;
    editor.confirmCropFn = confirmCrop;
    editor.cancelCropFn  = cancelCrop;
    editor.resizeCropFn  = (w, h) => {
      if (!cropRect) return;
      const newW = Math.max(1, Math.round(w ?? (cropRect.right - cropRect.left)));
      const newH = Math.max(1, Math.round(h ?? (cropRect.bottom - cropRect.top)));
      const newRect = {
        left: cropRect.left,
        top:  cropRect.top,
        right:  cropRect.left + Math.min(newW, editor.doc.width  - cropRect.left),
        bottom: cropRect.top  + Math.min(newH, editor.doc.height - cropRect.top),
      };
      setCropPending(newRect);
    };
    editor.confirmBezierFn = confirmBezier;
    editor.cancelBezierFn  = cancelBezier;
    editor.confirmPolyLassoFn = confirmPolyLasso;
    editor.cancelPolyLassoFn  = cancelPolyLasso;
    editor.confirmCurveFn = confirmCurve;
    editor.cancelCurveFn  = cancelCurve;
    editor.confirmTransformFn = () => editor.commitFreeTransform();
    editor.cancelTransformFn  = () => editor.cancelFreeTransform();
    editor.beginTextFn = (x, y, w, h) => {
      textEntry = { docX: x, docY: y, docW: w || 200, docH: h || 60, boxed: !!(w && h), value: '' };
      editor.activeTool = 'text';
      tick().then(() => textInputEl?.focus());
    };
    editor.setTextValueFn = (value) => {
      if (textEntry) textEntry = { ...textEntry, value };
    };
    editor.getTextStateFn = () => ({
      entry: textEntry ? { x: textEntry.docX, y: textEntry.docY, w: textEntry.docW, h: textEntry.docH, value: textEntry.value } : null,
      hasFloat: pendingFloats.length > 0,
    });
    startLoop();
    return () => {
      cancelAnimationFrame(animId);
      bridge.attachRenderer(null);
      editor.cancelTextFloatFn = null;
      editor.confirmTextFloatFn = null;
      editor.confirmCropFn = null;
      editor.cancelCropFn = null;
      renderer.destroy();
    };
  });

  // 共享的渲染函数，rAF 循环和笔触 flush 都可以调用
  function renderFrame() {
    const rect = containerEl.getBoundingClientRect();
    if (rect.width !== editor.viewportW) editor.viewportW = rect.width;
    if (rect.height !== editor.viewportH) editor.viewportH = rect.height;
    const activeId = editor.doc.activeLayerId;
    const layerFollows = (id: string) => !float && pendingFloats.length === 0 && id === activeId;
    const list: { id: string; visible: boolean; opacity: number; blendMode: number; offsetX?: number; offsetY?: number; matrix?: number[] }[] = [];
    for (const l of editor.doc.layers) {
      const ox = layerFollows(l.id) ? editor.moveOffsetX : 0;
      const oy = layerFollows(l.id) ? editor.moveOffsetY : 0;
      // Layer styles composite normal (blendMode 0); only the layer body uses
      // its own blend mode, matching the CPU export path.
      if (l._fxBelow) {
        list.push({ id: editor.fxBelowId(l.id), visible: l.visible, opacity: l.opacity, blendMode: 0, offsetX: ox, offsetY: oy });
      }
      list.push({ id: l.id, visible: l.visible, opacity: l.opacity, blendMode: blendModeToInt(l.blendMode), offsetX: ox, offsetY: oy });
      if (l._fxAbove) {
        list.push({ id: editor.fxAboveId(l.id), visible: l.visible, opacity: l.opacity, blendMode: 0, offsetX: ox, offsetY: oy });
      }
    }
    if (editor.transformState) {
      // Free transform: inject the float above the active layer, previewed via
      // the INVERSE affine (dst→src) as a column-major mat3 for the shader.
      const idx = list.findIndex(l => l.id === activeId);
      const fwd = editor.transformMatrix();
      if (fwd) {
        const m = invertAffineToMat3(fwd);
        list.splice(idx + 1, 0, {
          id: TRANSFORM_FLOAT_ID, visible: true, opacity: 1, blendMode: 0, matrix: m,
        });
      }
    } else if (float) {
      const idx = list.findIndex(l => l.id === activeId);
      list.splice(idx + 1, 0, {
        id: FLOAT_ID, visible: true, opacity: 1, blendMode: 0,
        offsetX: editor.moveOffsetX, offsetY: editor.moveOffsetY,
      });
    } else if (pendingFloats.length > 0) {
      const idx = list.findIndex(l => l.id === activeId);
      for (let i = pendingFloats.length - 1; i >= 0; i--) {
        const pf = pendingFloats[i];
        list.splice(idx + 1, 0, {
          id: pf.id, visible: true, opacity: 1, blendMode: 0,
          offsetX: pf.origin.x, offsetY: pf.origin.y,
        });
      }
    }
    renderer.render(list, editor.zoom, editor.panX, editor.panY, rect.width, rect.height);
    return rect;
  }

  function startLoop() {
    const frame = () => {
      const rect = renderFrame();
      antsPhase = (antsPhase + 1) % 16;
      drawOverlay(rect.width, rect.height);
      animId = requestAnimationFrame(frame);
    };
    animId = requestAnimationFrame(frame);
  }

  // The selection combine op for a gesture: keyboard modifiers override the
  // OptionsBar mode (PS-style — Shift adds, Alt subtracts), so power users can
  // add/subtract without leaving 'new' mode. Falls back to editor.selectionMode.
  function selectionOpFor(e: { shiftKey: boolean; altKey: boolean }): SelectionOp {
    if (e.shiftKey && e.altKey) return 'intersect';
    if (e.shiftKey) return 'add';
    if (e.altKey) return 'subtract';
    return editor.selectionMode;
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

    // Live shape preview while dragging (需求8).
    if (shapeDrag) {
      const sd = constrainShape(shapeDrag);
      const a = docToScreen(sd.x0, sd.y0, vw, vh);
      const b = docToScreen(sd.x1, sd.y1, vw, vh);
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
      const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      ctx.save();
      ctx.lineWidth = 1;
      const drawPath = () => {
        ctx.beginPath();
        if (editor.shapeKind === 'line') { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }
        else if (editor.shapeKind === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
        else if (editor.shapeKind === 'roundRect') {
          const r = Math.min(editor.shapeRadius * editor.zoom, w / 2, h / 2);
          ctx.roundRect(x, y, w, h, r);
        } else ctx.rect(x, y, w, h);
      };
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 3; drawPath(); ctx.stroke();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1; drawPath(); ctx.stroke();
      ctx.restore();
    }

    // Bézier path preview + control handles (需求9).
    if (bezier && bezier.length > 0) {
      const scr = bezier.map(p => ({
        a: docToScreen(p.ax, p.ay, vw, vh),
        out: docToScreen(p.ax + p.hx, p.ay + p.hy, vw, vh),
        in: docToScreen(p.ax - p.hx, p.ay - p.hy, vw, vh),
      }));
      // Curve through anchors using each anchor's out/in handles. When closed,
      // also draw the segment from the last anchor back to the first.
      const drawCurve = () => {
        ctx.beginPath();
        ctx.moveTo(scr[0].a.x, scr[0].a.y);
        for (let i = 0; i + 1 < scr.length; i++) {
          ctx.bezierCurveTo(scr[i].out.x, scr[i].out.y, scr[i + 1].in.x, scr[i + 1].in.y, scr[i + 1].a.x, scr[i + 1].a.y);
        }
        if (bezierClosed && scr.length >= 2) {
          const a = scr[scr.length - 1], n = scr[0];
          ctx.bezierCurveTo(a.out.x, a.out.y, n.in.x, n.in.y, n.a.x, n.a.y);
        }
      };
      ctx.save();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 3; drawCurve(); ctx.stroke();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1; drawCurve(); ctx.stroke();
      // Handle lines + dots.
      ctx.strokeStyle = 'rgba(56,139,253,0.9)'; ctx.fillStyle = '#388bfd'; ctx.lineWidth = 1;
      for (const s of scr) {
        ctx.beginPath(); ctx.moveTo(s.in.x, s.in.y); ctx.lineTo(s.out.x, s.out.y); ctx.stroke();
        for (const pt of [s.a, s.in, s.out]) {
          ctx.beginPath(); ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2); ctx.fill();
        }
      }
      // Highlight the first anchor when hovering it would close the path.
      if (bezierNearStart && scr.length >= 2) {
        ctx.strokeStyle = '#3fb950'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(scr[0].a.x, scr[0].a.y, 6, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    }

    // Ctrl+Shift curve-stroke preview: quadratic through (x0,y0)-control-(x1,y1),
    // with a draggable control handle and dashed guide lines to the endpoints.
    if (curve) {
      const a = docToScreen(curve.x0, curve.y0, vw, vh);
      const b = docToScreen(curve.x1, curve.y1, vw, vh);
      const c = docToScreen(curve.cx, curve.cy, vw, vh);
      const draw = () => { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(c.x, c.y, b.x, b.y); };
      ctx.save();
      // The curve path (halo + white) to preview where the stroke lands.
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 3; draw(); ctx.stroke();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1; draw(); ctx.stroke();
      // Guide lines from the control point to each endpoint.
      ctx.strokeStyle = 'rgba(56,139,253,0.7)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.setLineDash([]);
      // Endpoint dots + the draggable control handle.
      ctx.fillStyle = '#388bfd';
      for (const pt of [a, b]) { ctx.beginPath(); ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2); ctx.fill(); }
      ctx.beginPath(); ctx.arc(c.x, c.y, 6, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(c.x, c.y, 6, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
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

    // Polygonal lasso preview: placed edges + a rubber-band segment to the
    // cursor, with a marker on each vertex and a ring on the first (click there
    // to close). Dashed white/black so it reads on any background.
    if (polyLasso && polyLasso.length >= 2) {
      const pts: { x: number; y: number }[] = [];
      for (let i = 0; i < polyLasso.length; i += 2)
        pts.push(docToScreen(polyLasso[i], polyLasso[i + 1], vw, vh));

      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      // Rubber-band line from the last vertex to the current cursor.
      if (cursorDoc) {
        const c = docToScreen(cursorDoc.x, cursorDoc.y, vw, vh);
        ctx.lineTo(c.x, c.y);
      }
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#ffffff'; ctx.lineDashOffset = 0; ctx.stroke();
      ctx.strokeStyle = '#000000'; ctx.lineDashOffset = 4; ctx.stroke();
      ctx.setLineDash([]);

      // Vertex markers; the first vertex is the close target — it grows and
      // turns accent-colored when the cursor is near enough to close.
      for (let i = 0; i < pts.length; i++) {
        const isCloseTarget = i === 0 && polyNearStart && pts.length >= 2;
        const r = i === 0 ? (isCloseTarget ? 6 : 4) : 2.5;
        ctx.beginPath();
        ctx.arc(pts[i].x, pts[i].y, r, 0, Math.PI * 2);
        ctx.fillStyle = isCloseTarget ? '#4aa3ff' : '#ffffff'; ctx.fill();
        ctx.lineWidth = isCloseTarget ? 2 : 1; ctx.strokeStyle = '#000000'; ctx.stroke();
      }
    }

    // Crop preview: darken everything outside the crop rect, outline the rect,
    // draw rule-of-thirds guides. Works for both the live rubber-band drag
    // (`crop`) and the pending adjustable rect (`cropRect`).
    let cropScreen: { x: number; y: number; w: number; h: number } | null = null;
    if (crop) {
      const a = docToScreen(crop.x0, crop.y0, vw, vh);
      const b = docToScreen(crop.x1, crop.y1, vw, vh);
      cropScreen = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
                     w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
    } else if (cropRect) {
      const a = docToScreen(cropRect.left, cropRect.top, vw, vh);
      const b = docToScreen(cropRect.right, cropRect.bottom, vw, vh);
      cropScreen = { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
    }
    if (cropScreen) {
      const { x, y, w, h } = cropScreen;
      // Dim overlay with a clear "hole" for the kept region.
      ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
      ctx.beginPath();
      ctx.rect(0, 0, vw, vh);
      ctx.rect(x, y, w, h);
      ctx.fill('evenodd');
      // Rule-of-thirds guides inside the kept region.
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i <= 2; i++) {
        ctx.moveTo(x + (w * i) / 3, y); ctx.lineTo(x + (w * i) / 3, y + h);
        ctx.moveTo(x, y + (h * i) / 3); ctx.lineTo(x + w, y + (h * i) / 3);
      }
      ctx.stroke();
      // Outline.
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    }

    // Free-transform box: outline + 8 scale handles + draggable pivot.
    const tf = transformPoints(vw, vh);
    if (tf) {
      ctx.save();
      // Box outline (black halo + white line).
      const drawBox = () => {
        ctx.beginPath();
        ctx.moveTo(tf.corners[0].x, tf.corners[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(tf.corners[i].x, tf.corners[i].y);
        ctx.closePath();
      };
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.5)'; drawBox(); ctx.stroke();
      ctx.lineWidth = 1; ctx.strokeStyle = '#ffffff'; drawBox(); ctx.stroke();
      // Handles: small white squares with a dark border.
      const handle = (p: { x: number; y: number }) => {
        ctx.beginPath(); ctx.rect(p.x - 4, p.y - 4, 8, 8);
        ctx.fillStyle = '#ffffff'; ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = '#333'; ctx.stroke();
      };
      for (const c of tf.corners) handle(c);
      for (const e2 of tf.edges) handle(e2);
      // Pivot: a crosshair ring (the settable rotation/scale center).
      ctx.beginPath(); ctx.arc(tf.pivot.x, tf.pivot.y, 6, 0, Math.PI * 2);
      ctx.lineWidth = 2; ctx.strokeStyle = '#388bfd'; ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(tf.pivot.x - 8, tf.pivot.y); ctx.lineTo(tf.pivot.x + 8, tf.pivot.y);
      ctx.moveTo(tf.pivot.x, tf.pivot.y - 8); ctx.lineTo(tf.pivot.x, tf.pivot.y + 8);
      ctx.lineWidth = 1; ctx.strokeStyle = '#388bfd'; ctx.stroke();
      ctx.restore();
    }

    // Brush/pencil shape preview following the cursor (需求4). Draws the head
    // outline (circle or square) sized by the current brush diameter and zoom.
    const paintTool = editor.activeTool === 'brush' || editor.activeTool === 'eraser' || editor.activeTool === 'pencil';
    if (paintTool && cursorDoc) {
      const c = docToScreen(cursorDoc.x, cursorDoc.y, vw, vh);
      const rad = (editor.brushSize / 2) * editor.zoom;
      const isSquare = editor.activeTool === 'pencil'
        ? editor.pencilShape === 'square'
        : editor.brushType === 'square';
      const drawShape = () => {
        ctx.beginPath();
        if (isSquare) ctx.rect(c.x - rad, c.y - rad, rad * 2, rad * 2);
        else ctx.ellipse(c.x, c.y, Math.max(0.5, rad), Math.max(0.5, rad), 0, 0, Math.PI * 2);
        ctx.stroke();
      };
      // Black halo (2px) under a white 1px line for contrast on any background.
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 2;
      drawShape();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      drawShape();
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

  // Measure the client-Y of the first line's alphabetic baseline by briefly
  // inserting a zero-height inline-block (vertical-align:baseline) at the very
  // start of the content. Such a box's top edge sits on the line's baseline.
  // The probe is inserted and removed within one synchronous layout, so the
  // user never sees it and the content is left unchanged.
  function measureFirstBaseline(el: HTMLElement): number | null {
    const probe = document.createElement('span');
    probe.style.cssText =
      'display:inline-block;width:0;height:0;vertical-align:baseline;';
    el.insertBefore(probe, el.firstChild);
    const top = probe.getBoundingClientRect().top;
    el.removeChild(probe);
    return Number.isFinite(top) ? top : null;
  }

  // Rasterize the open text entry into a new PendingFloat.
  // The text is NOT baked into the layer yet; each float has its own ✓✕ handle.
  function commitText() {
    const entry = textEntry;
    if (!entry) return;
    const value = entry.value.trim();
    if (!value) { textEntry = null; return; }

    // Ask the browser where the live text actually sits — no guessing about
    // line-height, half-leading, or font metrics. From one Range measurement
    // we take two numbers, both in the same client-coordinate frame:
    //   - line box top  → back-projected to doc space as `inkDocY` (positions
    //     raster row 0, which is the line box top)
    //   - first baseline → distance from that top, handed to the rasterizer so
    //     canvas draws glyphs at the exact same offset the browser used.
    // Because both come from the same measurement, the raster overlays the
    // preview pixel-for-pixel regardless of DPI or metric-table differences.
    let inkDocY = entry.docY;
    let firstBaseline: number | undefined;
    const el = textInputEl;
    if (el) {
      const containerRect = containerEl.getBoundingClientRect();
      const range = document.createRange();
      const textNode = el.firstChild;
      if (textNode && textNode.nodeType === Node.TEXT_NODE) {
        range.setStart(textNode, 0);
        range.setEnd(textNode, 1);
        const rr = range.getBoundingClientRect();
        if (rr.height > 0) {
          const screenY = rr.top - containerRect.top;
          const viewCY = editor.viewportH / 2;
          const docCY  = editor.doc.height / 2;
          inkDocY = (screenY - viewCY - editor.panY) / editor.zoom + docCY;
          // Read the alphabetic baseline of the first line via a zero-width
          // probe span, then express it in doc px (divide out zoom).
          const bl = measureFirstBaseline(el);
          if (bl != null) firstBaseline = (bl - rr.top) / editor.zoom;
        }
      }
    }

    textEntry = null;

    const raster = rasterizeText({
      text: value,
      font: editor.textFont,
      size: editor.textSize,
      color: hexToRgb(editor.foregroundColor),
      firstBaseline,
    });
    if (!raster) return;

    const docW = editor.doc.width, docH = editor.doc.height;
    const buf = new ImageData(docW, docH);
    blitText(buf, docW, docH, raster, 0, 0);
    const id = `__text_float_${floatSeq++}__`;
    const anchor = { x: entry.docX, y: entry.docY };
    // origin: GPU renders buf starting at origin. First ink row is at topOffset
    // inside buf, so origin.y = inkDocY - topOffset places ink at inkDocY.
    const origin = {
      x: entry.docX,
      y: inkDocY,
    };

    pendingFloats = [...pendingFloats, { id, pixels: buf, origin, anchor, topOffset: raster.topOffset }];
    editor.hasTextFloat = pendingFloats.length > 0;
    renderer.updateLayerTexture(id, buf);
  }

  // Bake a single pending float into the active layer.
  function confirmFloat(pf: PendingFloat) {
    const layer = editor.activeLayer;
    if (!layer?.pixels || layer.locked) {
      cancelFloat(pf);
      return;
    }
    const { origin, pixels } = pf;
    pendingFloats = pendingFloats.filter(f => f.id !== pf.id);
    editor.hasTextFloat = pendingFloats.length > 0;
    renderer.removeLayerTexture(pf.id);
    editor.recordPixelEdit('文字', () => {
      pasteFloat(layer.pixels!, editor.doc.width, editor.doc.height, pixels, origin.x, origin.y);
      renderer.updateLayerTexture(layer.id, layer.pixels!);
    }, layer);
  }

  // Discard a single pending float without baking.
  function cancelFloat(pf: PendingFloat) {
    pendingFloats = pendingFloats.filter(f => f.id !== pf.id);
    editor.hasTextFloat = pendingFloats.length > 0;
    renderer.removeLayerTexture(pf.id);
  }

  // Confirm all pending floats at once (used by App.svelte Enter shortcut).
  function confirmTextFloat() {
    for (const pf of [...pendingFloats]) confirmFloat(pf);
  }

  // Cancel all pending floats at once (Esc shortcut).
  function cancelTextFloat() {
    for (const pf of [...pendingFloats]) cancelFloat(pf);
  }

  function cancelText() { textEntry = null; }

  // ---- Crop pending-rect adjustment (需求2) ------------------------------
  function setCropPending(rect: { left: number; top: number; right: number; bottom: number }) {
    cropRect = rect;
    editor.hasCropPending = true;
    editor.cropPendingSize = {
      w: Math.round(rect.right - rect.left),
      h: Math.round(rect.bottom - rect.top),
    };
  }

  function confirmCrop() {
    if (!cropRect) return;
    const { left, top, right, bottom } = cropRect;
    cropRect = null;
    editor.hasCropPending = false;
    editor.cropPendingSize = null;
    const l = Math.max(0, Math.min(left, right));
    const t = Math.max(0, Math.min(top, bottom));
    const r = Math.min(editor.doc.width, Math.max(left, right));
    const b = Math.min(editor.doc.height, Math.max(top, bottom));
    if (r - l >= 1 && b - t >= 1) editor.cropDocument(l, t, r - l, b - t);
  }

  function cancelCrop() {
    cropRect = null;
    cropDrag = null;
    editor.hasCropPending = false;
    editor.cropPendingSize = null;
  }

  // Pointer-down on a crop handle. `handle` is one of the 8 handles ('nw','n',
  // 'ne','e','se','s','sw','w') or 'move' for dragging the whole rect.
  function onCropHandleDown(e: PointerEvent, handle: string) {
    e.stopPropagation();
    e.preventDefault();
    if (!cropRect) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    cropDrag = { handle, startX: e.clientX, startY: e.clientY, start: { ...cropRect } };
  }

  function onCropHandleMove(e: PointerEvent) {
    if (!cropDrag || !cropRect) return;
    const dx = (e.clientX - cropDrag.startX) / editor.zoom;
    const dy = (e.clientY - cropDrag.startY) / editor.zoom;
    const s = cropDrag.start;
    let { left, top, right, bottom } = s;
    const h = cropDrag.handle;
    if (h === 'move') {
      left = s.left + dx; right = s.right + dx;
      top = s.top + dy; bottom = s.bottom + dy;
    } else {
      if (h.includes('w')) left = s.left + dx;
      if (h.includes('e')) right = s.right + dx;
      if (h.includes('n')) top = s.top + dy;
      if (h.includes('s')) bottom = s.bottom + dy;
    }
    // Keep left<right, top<bottom (allow flipping past each other gracefully).
    setCropPending({
      left: Math.min(left, right), right: Math.max(left, right),
      top: Math.min(top, bottom), bottom: Math.max(top, bottom),
    });
  }

  function onCropHandleUp(e: PointerEvent) {
    cropDrag = null;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
  }

  // Measure and resize the textarea synchronously so the browser never gets a
  // chance to auto-scroll before the new size is applied.
  // Called from oninput (every keystroke/paste) and whenever font/zoom changes.
  function resizeTextarea() {
    const el = textInputEl;
    if (!el || !textEntry) return;
    const zoom     = editor.zoom;
    const font     = editor.textFont;
    const size     = editor.textSize;
    const fontSpec = `${size * zoom}px '${font}'`;
    const ctx      = new OffscreenCanvas(1, 1).getContext('2d')!;
    ctx.font       = fontSpec;
    // contenteditable div: read innerText. Normalize line endings.
    const text     = el.innerText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines    = text === '' ? [''] : text.split('\n');
    const m        = ctx.measureText('Ag|');
    const lineH    = (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) * 1.25;
    const maxLineW = lines.reduce((w, l) => Math.max(w, ctx.measureText(l).width), 0);
    const totalH   = lines.length * lineH;
    el.style.width  = Math.ceil(maxLineW) + 8 + 'px';
    el.style.height = Math.ceil(totalH)   + 4 + 'px';
  }

  // Re-run resize when font or zoom changes (value changes are handled by oninput).
  $effect(() => {
    if (!textEntry || !textInputEl) return;
    void editor.textFont;
    void editor.textSize;
    void editor.zoom;
    resizeTextarea();
  });
  let handleDrag: { startX: number; startY: number; originX: number; originY: number; floatId: string | null } | null = null;

  function onHandlePointerDown(e: PointerEvent, floatId: string | null = null) {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    let originX: number, originY: number;
    if (floatId) {
      const pf = pendingFloats.find(f => f.id === floatId);
      originX = pf?.origin.x ?? 0;
      originY = pf?.origin.y ?? 0;
    } else {
      originX = textEntry?.docX ?? 0;
      originY = textEntry?.docY ?? 0;
    }
    handleDrag = { startX: e.clientX, startY: e.clientY, originX, originY, floatId };
  }

  function onHandlePointerMove(e: PointerEvent) {
    if (!handleDrag) return;
    const dx = (e.clientX - handleDrag.startX) / editor.zoom;
    const dy = (e.clientY - handleDrag.startY) / editor.zoom;
    if (handleDrag.floatId) {
      const id = handleDrag.floatId;
      pendingFloats = pendingFloats.map(f => {
        if (f.id !== id) return f;
        const newOriginX = handleDrag!.originX + dx;
        const newOriginY = handleDrag!.originY + dy;
        return {
          ...f,
          origin: { x: newOriginX, y: newOriginY },
          anchor: { x: newOriginX, y: newOriginY },
        };
      });
    } else if (textEntry) {
      textEntry = {
        ...textEntry,
        docX: handleDrag.originX + dx,
        docY: handleDrag.originY + dy,
      };
    }
  }

  function onHandlePointerUp(e: PointerEvent) {
    handleDrag = null;
  }

  function onTextKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancelText();
      return;
    }
    if (e.key === 'Enter') {
      const shouldCommit = textEntry?.boxed ? e.shiftKey : !e.shiftKey;
      if (shouldCommit) {
        e.preventDefault();
        commitText();
      } else {
        // Insert a plain newline into the contenteditable div.
        e.preventDefault();
        document.execCommand('insertText', false, '\n');
      }
    }
  }

  function flushStroke(layerId: string) {
    if (!stroke || !stroke.hasDirty) return;
    const layer = editor.activeLayer;
    if (!layer?.pixels) return;
    const d = stroke.dirty;
    renderer.updateLayerTextureRegion(
      layerId, layer.pixels,
      d.minX, d.minY, d.maxX - d.minX + 1, d.maxY - d.minY + 1
    );
    renderFrame();
  }

  // Current brush/pencil/eraser options as a StrokeOptions object. Shared by the
  // freehand stroke, the Shift straight-line, and the Ctrl+Shift curve so all
  // three paint with identical dynamics.
  function currentStrokeOptions(): StrokeOptions {
    const pencil = editor.activeTool === 'pencil';
    // Dynamics (笔触: spacing + jitter/scatter) apply to both the brush and the
    // eraser so the eraser can use the same textured strokes; the pencil keeps
    // its classic hard behavior. Color jitter is a no-op while erasing (the
    // erase composite ignores dab color), but is passed through so a saved 笔触
    // preset behaves identically on either tool.
    const dynamics = editor.activeTool === 'brush' || editor.activeTool === 'eraser';
    return {
      size: editor.brushSize,
      hardness: pencil ? 100 : editor.brushHardness,
      color: hexToRgb(editor.foregroundColor),
      mask: editor.selectionData,
      erase: editor.activeTool === 'eraser',
      brushType: pencil ? editor.pencilShape : editor.brushType,
      spacing: editor.brushSpacing,
      pencil,
      opacity: editor.foregroundAlpha,
      stamp: pencil ? null : editor.activeBrushStamp,
      positionJitter: dynamics ? editor.brushPositionJitter : 0,
      sizeJitter: dynamics ? editor.brushSizeJitter : 0,
      sizePositionLink: dynamics ? editor.brushSizePositionLink : 0,
      angleJitter: dynamics ? editor.brushAngleJitter : 0,
      hueJitter: dynamics ? editor.brushHueJitter : 0,
      saturationJitter: dynamics ? editor.brushSaturationJitter : 0,
      brightnessJitter: dynamics ? editor.brushBrightnessJitter : 0,
      opacityJitter: dynamics ? editor.brushOpacityJitter : 0,
    };
  }

  // Paint a full poly-line path (document points) as one committed, undoable
  // stroke via a StrokeSession. Used by Shift-line and the curve bake.
  function paintPath(points: { x: number; y: number }[]) {
    const layer = editor.activeLayer;
    if (!layer || !layer.pixels || layer.locked || points.length === 0) return;
    editor.recordPixelEdit(editor.activeTool === 'eraser' ? '橡皮擦' : (editor.activeTool === 'pencil' ? '铅笔' : '画笔'), () => {
      const s = new StrokeSession(layer.pixels!, editor.doc.width, editor.doc.height, currentStrokeOptions());
      s.begin(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) s.to(points[i].x, points[i].y);
      renderer.updateLayerTexture(layer.id, layer.pixels!);
      return s.hasDirty ? { ...s.dirty } : null;
    }, layer);
  }

  // Sample a quadratic Bézier (p0, control, p1) into a dense poly-line so the
  // brush dabs follow a smooth curve.
  function sampleQuadratic(x0: number, y0: number, cx: number, cy: number, x1: number, y1: number): { x: number; y: number }[] {
    const approx = Math.hypot(cx - x0, cy - y0) + Math.hypot(x1 - cx, y1 - cy);
    const steps = Math.max(8, Math.min(512, Math.ceil(approx / 2)));
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, mt = 1 - t;
      pts.push({
        x: mt * mt * x0 + 2 * mt * t * cx + t * t * x1,
        y: mt * mt * y0 + 2 * mt * t * cy + t * t * y1,
      });
    }
    return pts;
  }

  // Bake the pending Ctrl+Shift curve into pixels and finish. The curve's end
  // becomes the new lastPaint anchor so a following Shift-click chains from it.
  function confirmCurve() {
    const c = curve;
    curve = null; curveDragging = false;
    if (!c) return;
    paintPath(sampleQuadratic(c.x0, c.y0, c.cx, c.cy, c.x1, c.y1));
    lastPaint = { x: c.x1, y: c.y1 };
  }
  function cancelCurve() { curve = null; curveDragging = false; }

  // Build the shape's stroke/fill style from the current tool options. Stroke
  // uses foreground, fill uses background (需求8).
  function shapeStyleFromOptions(): ShapeStyle {
    return {
      stroke: editor.shapeStroke,
      strokeColor: hexToRgb(editor.foregroundColor),
      strokeWidth: editor.shapeStrokeWidth,
      strokeAlpha: editor.foregroundAlpha,
      lineStyle: editor.shapeLineStyle,
      fill: editor.shapeKind !== 'line' && editor.shapeFill,
      fillColor: hexToRgb(editor.backgroundColor),
      fillAlpha: editor.backgroundAlpha,
      mask: editor.selectionData,
    };
  }

  // Apply Shift-constrain: square/circle for box shapes, 45° snap for lines.
  function constrainShape(sd: { x0: number; y0: number; x1: number; y1: number; shift: boolean }) {
    if (!sd.shift) return sd;
    if (editor.shapeKind === 'line') {
      const dx = sd.x1 - sd.x0, dy = sd.y1 - sd.y0;
      const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(dx, dy);
      return { ...sd, x1: sd.x0 + Math.cos(ang) * len, y1: sd.y0 + Math.sin(ang) * len };
    }
    const w = sd.x1 - sd.x0, h = sd.y1 - sd.y0;
    const s = Math.max(Math.abs(w), Math.abs(h));
    return { ...sd, x1: sd.x0 + Math.sign(w || 1) * s, y1: sd.y0 + Math.sign(h || 1) * s };
  }

  function commitShape(sd: { x0: number; y0: number; x1: number; y1: number; shift: boolean }) {
    const layer = editor.activeLayer;
    if (!layer || !layer.pixels || layer.locked) return;
    const c = constrainShape(sd);
    // Ignore a click with no drag.
    if (Math.abs(c.x1 - c.x0) < 1 && Math.abs(c.y1 - c.y0) < 1) return;
    editor.recordPixelEdit('形状', () => {
      const dirty = rasterizeShape(layer.pixels!, editor.doc.width, editor.doc.height, {
        kind: editor.shapeKind,
        x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1,
        radius: editor.shapeRadius,
      }, shapeStyleFromOptions());
      if (dirty) {
        renderer.updateLayerTextureRegion(
          layer.id, layer.pixels!,
          dirty.minX, dirty.minY, dirty.maxX - dirty.minX + 1, dirty.maxY - dirty.minY + 1,
        );
      }
      return dirty;
    }, layer);
  }

  // Confirm the pending Bézier path: flatten anchors+handles into the poly-cubic
  // control list and rasterize (需求9).
  function confirmBezier() {
    const b = bezier;
    const close = bezierClosed;
    bezier = null; bezierDrag = false; bezierNearStart = false; bezierClosed = false;
    if (!b || b.length < 2) return;
    const layer = editor.activeLayer;
    if (!layer || !layer.pixels || layer.locked) return;
    // Control list: for each segment i→i+1 use out-handle of i and in-handle of i+1.
    const points: { x: number; y: number }[] = [{ x: b[0].ax, y: b[0].ay }];
    for (let i = 0; i + 1 < b.length; i++) {
      const a = b[i], n = b[i + 1];
      points.push({ x: a.ax + a.hx, y: a.ay + a.hy });   // a out
      points.push({ x: n.ax - n.hx, y: n.ay - n.hy });   // n in
      points.push({ x: n.ax, y: n.ay });                 // n anchor
    }
    // Closing segment: last anchor's out-handle → first anchor's in-handle → first.
    if (close && b.length >= 2) {
      const a = b[b.length - 1], n = b[0];
      points.push({ x: a.ax + a.hx, y: a.ay + a.hy });
      points.push({ x: n.ax - n.hx, y: n.ay - n.hy });
      points.push({ x: n.ax, y: n.ay });
    }
    editor.recordPixelEdit('曲线', () => {
      const dirty = rasterizeBezier(layer.pixels!, editor.doc.width, editor.doc.height,
        { points }, {
          stroke: true,
          strokeColor: hexToRgb(editor.foregroundColor),
          strokeWidth: editor.curveWidth,
          strokeAlpha: editor.foregroundAlpha,
          lineStyle: editor.curveLineStyle,
          fill: false,
          fillColor: hexToRgb(editor.backgroundColor),
          mask: editor.selectionData,
        });
      if (dirty) {
        renderer.updateLayerTextureRegion(
          layer.id, layer.pixels!,
          dirty.minX, dirty.minY, dirty.maxX - dirty.minX + 1, dirty.maxY - dirty.minY + 1,
        );
      }
      return dirty;
    }, layer);
  }

  function cancelBezier() { bezier = null; bezierDrag = false; bezierNearStart = false; bezierClosed = false; }

  // Close the pending polygonal lasso into a selection. Needs at least 3 points
  // to enclose an area; fewer is treated as a stray click and clears nothing.
  function confirmPolyLasso() {
    const pts = polyLasso;
    polyLasso = null;
    polyNearStart = false;
    if (!pts || pts.length < 6) return;
    editor.applySelection(rasterizePolygon(editor.doc.width, editor.doc.height, pts), gestureSelOp);
  }

  function cancelPolyLasso() { polyLasso = null; polyNearStart = false; }

  // Drive a free-transform drag. Translates screen deltas into affine param
  // updates depending on which handle was grabbed. Scale is computed in the
  // box's own (unrotated, pivot-centered) frame so it feels intuitive at any
  // rotation. Shift constrains: uniform scale on corners, angle to 15° steps.
  function handleTransformDrag(sx: number, sy: number, shift: boolean) {
    const s = editor.transformState!;
    const base = tfDrag!.startParams;
    const zoom = editor.zoom;
    const dxs = sx - tfDrag!.startSx;   // screen delta
    const dys = sy - tfDrag!.startSy;

    if (tfDrag!.mode === 'move') {
      // Screen delta → doc delta (undo zoom).
      editor.updateTransform({ tx: base.tx + dxs / zoom, ty: base.ty + dys / zoom });
      return;
    }
    if (tfDrag!.mode === 'pivot') {
      // Move the pivot in doc space (independent of tx/ty).
      const p = screenToDoc(sx, sy);
      editor.updateTransform({ pivotX: p.x, pivotY: p.y });
      return;
    }
    if (tfDrag!.mode === 'rotate') {
      // Angle from pivot to pointer, minus angle at grab.
      const pivotScr = docToScreen(base.pivotX, base.pivotY, editor.viewportW, editor.viewportH);
      const a0 = Math.atan2(tfDrag!.startSy - pivotScr.y, tfDrag!.startSx - pivotScr.x);
      const a1 = Math.atan2(sy - pivotScr.y, sx - pivotScr.x);
      let angle = base.angle + (a1 - a0);
      if (shift) angle = Math.round(angle / (Math.PI / 12)) * (Math.PI / 12); // 15° steps
      editor.updateTransform({ angle });
      return;
    }

    // Scale handles. Work in the box's local frame: undo rotation so the drag
    // maps to axis-aligned scale about the pivot.
    const cos = Math.cos(base.angle), sin = Math.sin(base.angle);
    // Pointer position now and at grab, in doc space, relative to the pivot,
    // rotated back into the unrotated box frame.
    const toLocal = (px: number, py: number) => {
      const d = screenToDoc(px, py);
      const rx = d.x - base.pivotX, ry = d.y - base.pivotY;
      return { x: rx * cos + ry * sin, y: -rx * sin + ry * cos };
    };
    const now = toLocal(sx, sy);
    const start = toLocal(tfDrag!.startSx, tfDrag!.startSy);
    const m = tfDrag!.mode;
    let scaleX = base.scaleX, scaleY = base.scaleY;
    const horiz = m === 'scale-l' || m === 'scale-r' || m === 'scale-tl' || m === 'scale-tr' || m === 'scale-bl' || m === 'scale-br';
    const vert  = m === 'scale-t' || m === 'scale-b' || m === 'scale-tl' || m === 'scale-tr' || m === 'scale-bl' || m === 'scale-br';
    // Ratio of current to grab-time local distance from the pivot = scale factor.
    // Guard against divide-by-zero when the grab started on the pivot axis.
    if (horiz && Math.abs(start.x) > 1e-3) scaleX = base.scaleX * (now.x / start.x);
    if (vert && Math.abs(start.y) > 1e-3) scaleY = base.scaleY * (now.y / start.y);
    // Shift = uniform scale on corner handles.
    const corner = m === 'scale-tl' || m === 'scale-tr' || m === 'scale-bl' || m === 'scale-br';
    if (shift && corner) {
      const k = Math.max(Math.abs(scaleX), Math.abs(scaleY));
      scaleX = Math.sign(scaleX || 1) * k;
      scaleY = Math.sign(scaleY || 1) * k;
    }
    editor.updateTransform({ scaleX, scaleY });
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

    // Free transform is a modal state: it captures the pointer regardless of the
    // active tool. Grab a handle/pivot, or move/rotate the box.
    if (e.button === 0 && editor.transformState) {
      const mode = transformHitTest(sx, sy);
      if (mode) {
        const s = editor.transformState;
        canvasEl.setPointerCapture(e.pointerId);
        tfDrag = {
          mode, startSx: sx, startSy: sy,
          startParams: { tx: s.tx, ty: s.ty, scaleX: s.scaleX, scaleY: s.scaleY, angle: s.angle, pivotX: s.pivotX, pivotY: s.pivotY },
        };
      }
      return;
    }

    if (e.button === 0 && editor.activeTool === 'move') {
      canvasEl.setPointerCapture(e.pointerId);
      const layer = editor.activeLayer;
      if (!layer || !layer.pixels || layer.locked) return;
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

    if (e.button === 0 && editor.activeTool === 'text') {
      // Capture the pointer so the subsequent pointerup also lands here (not on body).
      canvasEl.setPointerCapture(e.pointerId);
      return;
    }

    if (e.button === 0 && editor.activeTool === 'marquee') {
      canvasEl.setPointerCapture(e.pointerId);
      const p = screenToDoc(sx, sy);
      gestureSelOp = selectionOpFor(e);
      marquee = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
      return;
    }

    if (e.button === 0 && editor.activeTool === 'shape') {
      const layer = editor.activeLayer;
      if (!layer || !layer.pixels || layer.locked) return;
      canvasEl.setPointerCapture(e.pointerId);
      const p = screenToDoc(sx, sy);
      shapeDrag = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, shift: e.shiftKey };
      return;
    }

    if (e.button === 0 && editor.activeTool === 'curve') {
      const layer = editor.activeLayer;
      if (!layer || !layer.pixels || layer.locked) return;
      // Grabbing an existing handle always re-edits curvature (takes priority
      // over closing/appending), so the path stays adjustable after placing or
      // closing it. Screen-space thresholds keep this zoom-independent.
      if (bezier && bezier.length > 0) {
        for (let i = 0; i < bezier.length; i++) {
          const pt = bezier[i];
          const out = docToScreen(pt.ax + pt.hx, pt.ay + pt.hy, rect.width, rect.height);
          const inn = docToScreen(pt.ax - pt.hx, pt.ay - pt.hy, rect.width, rect.height);
          if (Math.hypot(sx - out.x, sy - out.y) <= BEZIER_HIT_PX) { bezierEdit = { i, part: 'out' }; canvasEl.setPointerCapture(e.pointerId); return; }
          if (Math.hypot(sx - inn.x, sy - inn.y) <= BEZIER_HIT_PX) { bezierEdit = { i, part: 'in' }; canvasEl.setPointerCapture(e.pointerId); return; }
        }
      }

      // Clicking near the first anchor closes the path (PS style). This only
      // marks it closed and keeps it pending/editable — baking happens later on
      // Enter / the options-bar button.
      if (bezier && bezier.length >= 2 && !bezierClosed) {
        const first = docToScreen(bezier[0].ax, bezier[0].ay, rect.width, rect.height);
        if (Math.hypot(sx - first.x, sy - first.y) <= BEZIER_CLOSE_PX) {
          bezierClosed = true;
          bezierNearStart = false;
          return;
        }
      }

      // Grabbing an anchor body moves it (after handles/closing are ruled out).
      if (bezier && bezier.length > 0) {
        for (let i = 0; i < bezier.length; i++) {
          const a = docToScreen(bezier[i].ax, bezier[i].ay, rect.width, rect.height);
          if (Math.hypot(sx - a.x, sy - a.y) <= BEZIER_HIT_PX) { bezierEdit = { i, part: 'a' }; canvasEl.setPointerCapture(e.pointerId); return; }
        }
      }

      // Once closed, the path is a fixed loop — no new anchors get appended.
      if (bezierClosed) return;
      canvasEl.setPointerCapture(e.pointerId);
      const p = screenToDoc(sx, sy);
      // Add a new anchor with zero-length handles; dragging shapes its curvature.
      if (!bezier) bezier = [];
      bezier = [...bezier, { ax: p.x, ay: p.y, hx: 0, hy: 0 }];
      bezierDrag = true;
      return;
    }

    if (e.button === 0 && editor.activeTool === 'lasso' && editor.lassoMode === 'polygon') {
      const p = screenToDoc(sx, sy);
      // Clicking near the first vertex closes the polygon (PS style). Use a
      // screen-space threshold so it's zoom-independent.
      if (polyLasso && polyLasso.length >= 4) {
        const first = docToScreen(polyLasso[0], polyLasso[1], rect.width, rect.height);
        if (Math.hypot(sx - first.x, sy - first.y) <= POLY_CLOSE_PX) {
          confirmPolyLasso();
          return;
        }
      }
      // Capture the combine op on the first vertex (modifiers held then win).
      if (!polyLasso || polyLasso.length === 0) gestureSelOp = selectionOpFor(e);
      polyLasso = [...(polyLasso ?? []), p.x, p.y];
      return;
    }

    if (e.button === 0 && editor.activeTool === 'lasso') {
      canvasEl.setPointerCapture(e.pointerId);
      gestureSelOp = selectionOpFor(e);
      const p = screenToDoc(sx, sy);
      lasso = [p.x, p.y];
      return;
    }

    if (e.button === 0 && editor.activeTool === 'crop') {
      // While a pending crop rect is being adjusted, canvas clicks are ignored
      // (handles sit on top and handle their own pointer events). Re-dragging a
      // new box requires confirming/cancelling the current one first.
      if (cropRect) return;
      canvasEl.setPointerCapture(e.pointerId);
      const p = screenToDoc(sx, sy);
      crop = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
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
      editor.applySelection(mask, selectionOpFor(e));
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

    if (e.button === 0 && (editor.activeTool === 'brush' || editor.activeTool === 'eraser' || editor.activeTool === 'pencil')) {
      const layer = editor.activeLayer;
      if (!layer || !layer.pixels || layer.locked) return;
      const p = screenToDoc(sx, sy);

      // --- Ctrl+Shift curve mode -----------------------------------------
      // If a curve is already being adjusted, a press near the control handle
      // grabs it; a press elsewhere confirms the current curve first.
      if (curve) {
        const h = docToScreen(curve.cx, curve.cy, editor.viewportW, editor.viewportH);
        if (Math.hypot(sx - h.x, sy - h.y) <= 12) {
          canvasEl.setPointerCapture(e.pointerId);
          curveDragging = true;
          return;
        }
        confirmCurve();
        return;
      }
      // Ctrl+Shift + a known last point → start a curve between them, with the
      // control point seeded at the midpoint so the handle is ready to drag.
      if (e.ctrlKey && e.shiftKey && lastPaint) {
        canvasEl.setPointerCapture(e.pointerId);
        curve = {
          x0: lastPaint.x, y0: lastPaint.y, x1: p.x, y1: p.y,
          cx: (lastPaint.x + p.x) / 2, cy: (lastPaint.y + p.y) / 2,
          phase: 'adjust',
        };
        curveDragging = true;   // let the user immediately drag from the end click
        return;
      }

      // --- Shift straight-line from the last point (PS behavior) ----------
      if (e.shiftKey && !e.ctrlKey && lastPaint) {
        paintPath([{ x: lastPaint.x, y: lastPaint.y }, { x: p.x, y: p.y }]);
        lastPaint = { x: p.x, y: p.y };
        return;
      }

      // --- Normal freehand stroke ----------------------------------------
      canvasEl.setPointerCapture(e.pointerId);
      editToken = editor.beginPixelEdit(layer);
      stroke = new StrokeSession(layer.pixels, editor.doc.width, editor.doc.height, currentStrokeOptions());
      smoothPos = { x: p.x, y: p.y };
      stroke.begin(p.x, p.y);
      flushStroke(layer.id);
    }
  }

  function handlePointerMove(e: PointerEvent) {
    const containerRect = containerEl.getBoundingClientRect();
    const sx = e.clientX - containerRect.left;
    const sy = e.clientY - containerRect.top;

    // Track the cursor for the brush shape preview (all tools; overlay only
    // draws the ring for paint tools).
    cursorDoc = screenToDoc(sx, sy);

    // Free transform: drive the active drag gesture.
    if (tfDrag && editor.transformState) {
      handleTransformDrag(sx, sy, e.shiftKey);
      return;
    }

    // Polygonal lasso: flag when the cursor is close enough to the first vertex
    // that a click would close the path (cursor hint + overlay ring highlight).
    if (polyLasso && polyLasso.length >= 4) {
      const first = docToScreen(polyLasso[0], polyLasso[1], containerRect.width, containerRect.height);
      polyNearStart = Math.hypot(sx - first.x, sy - first.y) <= POLY_CLOSE_PX;
    } else if (polyNearStart) {
      polyNearStart = false;
    }

    // Bézier curve: flag hovering an anchor/handle (draggable cursor), and
    // whether the cursor is near the first anchor so a click would close the
    // path (cursor hint + overlay ring highlight).
    if (bezier && bezier.length > 0 && editor.activeTool === 'curve' && !bezierDrag && !bezierEdit) {
      let onPoint = false;
      for (const pt of bezier) {
        const a = docToScreen(pt.ax, pt.ay, containerRect.width, containerRect.height);
        const out = docToScreen(pt.ax + pt.hx, pt.ay + pt.hy, containerRect.width, containerRect.height);
        const inn = docToScreen(pt.ax - pt.hx, pt.ay - pt.hy, containerRect.width, containerRect.height);
        if (Math.hypot(sx - a.x, sy - a.y) <= BEZIER_HIT_PX ||
            Math.hypot(sx - out.x, sy - out.y) <= BEZIER_HIT_PX ||
            Math.hypot(sx - inn.x, sy - inn.y) <= BEZIER_HIT_PX) { onPoint = true; break; }
      }
      bezierHoverPoint = onPoint;
      // Close-ring: only when not already closed and hovering the first anchor.
      if (bezier.length >= 2 && !bezierClosed) {
        const first = docToScreen(bezier[0].ax, bezier[0].ay, containerRect.width, containerRect.height);
        bezierNearStart = Math.hypot(sx - first.x, sy - first.y) <= BEZIER_CLOSE_PX;
      } else {
        bezierNearStart = false;
      }
    } else {
      if (bezierNearStart) bezierNearStart = false;
      if (bezierHoverPoint) bezierHoverPoint = false;
    }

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

    if (shapeDrag && editor.activeTool === 'shape') {
      const p = screenToDoc(sx, sy);
      shapeDrag.x1 = p.x;
      shapeDrag.y1 = p.y;
      shapeDrag.shift = e.shiftKey;
      return;
    }

    if (bezierDrag && bezier && editor.activeTool === 'curve') {
      const p = screenToDoc(sx, sy);
      const a = bezier[bezier.length - 1];
      a.hx = p.x - a.ax;
      a.hy = p.y - a.ay;
      bezier = [...bezier]; // trigger overlay/handles
      return;
    }

    // Re-editing an existing anchor/handle of the pending path.
    if (bezierEdit && bezier && editor.activeTool === 'curve') {
      const p = screenToDoc(sx, sy);
      const a = bezier[bezierEdit.i];
      if (bezierEdit.part === 'a') {
        a.ax = p.x; a.ay = p.y;                    // move the anchor, handles ride along
      } else if (bezierEdit.part === 'out') {
        a.hx = p.x - a.ax; a.hy = p.y - a.ay;      // out handle drives symmetric in handle
      } else {
        a.hx = a.ax - p.x; a.hy = a.ay - p.y;      // in handle is the mirror of out
      }
      bezier = [...bezier];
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

    // Dragging the curve control handle bends the pending curve live.
    if (curveDragging && curve) {
      const p = screenToDoc(sx, sy);
      curve = { ...curve, cx: p.x, cy: p.y };
      return;
    }

    if (stroke && (editor.activeTool === 'brush' || editor.activeTool === 'eraser' || editor.activeTool === 'pencil')) {
      const layer = editor.activeLayer;
      if (!layer) return;
      const events = e.getCoalescedEvents?.() ?? [e];
      const s = editor.brushSmoothing;
      for (const ce of events) {
        const mp = screenToDoc(ce.clientX - containerRect.left, ce.clientY - containerRect.top);
        let tp: { x: number; y: number };
        if (s > 0 && smoothPos) {
          // SAI-style EMA: drawn position moves toward mouse at rate (1-s).
          // Higher smoothing = more lag = smoother curve.
          const t = 1 - s;
          smoothPos = { x: smoothPos.x + (mp.x - smoothPos.x) * t, y: smoothPos.y + (mp.y - smoothPos.y) * t };
          tp = smoothPos;
        } else {
          tp = mp;
        }
        stroke.to(tp.x, tp.y);
      }
      flushStroke(layer.id);
    }
  }

  function handlePointerUp(e: PointerEvent) {
    const rect = containerEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (isPanning) { isPanning = false; }

    if (tfDrag) {
      // End the transform drag; the box stays pending (commit on Enter/button).
      tfDrag = null;
      canvasEl.releasePointerCapture(e.pointerId);
      return;
    }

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

    if (e.button === 0 && editor.activeTool === 'text') {
      canvasEl.releasePointerCapture(e.pointerId);
      // Commit any open entry (becomes a new pending float), then open a new entry.
      commitText();
      const rect2 = containerEl.getBoundingClientRect();
      const p = screenToDoc(e.clientX - rect2.left, e.clientY - rect2.top);
      textEntry = { docX: p.x, docY: p.y, docW: 0, docH: 0, boxed: false, value: '' };
      tick().then(() => textInputEl?.focus());
      return;
    }

    if (marquee) {
      const { x0, y0, x1, y1 } = marquee;
      marquee = null;
      // A click without a drag clears the selection (only in 'new' op; in
      // add/subtract a stray click leaves the existing selection alone). A real
      // drag combines per the op captured at gesture start.
      if (Math.abs(x1 - x0) < 1 || Math.abs(y1 - y0) < 1) {
        if (gestureSelOp === 'new') editor.clearSelection();
      } else {
        const feather = editor.marqueeFeather;
        const mask = editor.marqueeShape === 'ellipse'
          ? rasterizeEllipse(editor.doc.width, editor.doc.height, x0, y0, x1, y1, feather)
          : rasterizeRect(editor.doc.width, editor.doc.height, x0, y0, x1, y1, feather);
        editor.applySelection(mask, gestureSelOp);
      }
    }

    if (shapeDrag) {
      const sd = shapeDrag;
      shapeDrag = null;
      commitShape(sd);
    }

    if (bezierDrag) {
      // Finished dragging the current anchor's handle; keep collecting anchors.
      bezierDrag = false;
    }

    if (bezierEdit) {
      // Finished re-editing an existing anchor/handle.
      bezierEdit = null;
    }

    if (lasso) {
      const pts = lasso;
      lasso = null;
      // Fewer than 6 values (3 points) can't enclose an area; treat as click
      // (clears only in 'new' op, matching the marquee).
      if (pts.length < 6) {
        if (gestureSelOp === 'new') editor.clearSelection();
      } else {
        editor.applySelection(rasterizePolygon(editor.doc.width, editor.doc.height, pts), gestureSelOp);
      }
    }

    if (crop) {
      const { x0, y0, x1, y1 } = crop;
      crop = null;
      const left = Math.max(0, Math.min(x0, x1));
      const top = Math.max(0, Math.min(y0, y1));
      const right = Math.min(editor.doc.width, Math.max(x0, x1));
      const bottom = Math.min(editor.doc.height, Math.max(y0, y1));
      // Ignore a tiny drag (accidental click); require a real rectangle. A real
      // drag enters the pending state with adjustable handles (PS-style) — it
      // does NOT crop until the user confirms.
      if (right - left >= 2 && bottom - top >= 2) {
        setCropPending({ left, top, right, bottom });
      }
    }

    // Finished dragging the curve control handle — stay in adjust mode so the
    // user can re-drag it or confirm with Enter/click.
    if (curveDragging) {
      curveDragging = false;
      canvasEl.releasePointerCapture(e.pointerId);
      return;
    }

    if (stroke) {
      const layer = editor.activeLayer;
      if (layer?.pixels && stroke.hasDirty) {
        // Final composite over full dirty rect, restoring cov=0 from snapshot.
        stroke.compositeForCommit();
        const d = stroke.dirty;
        renderer.updateLayerTextureRegion(
          layer.id, layer.pixels,
          d.minX, d.minY, d.maxX - d.minX + 1, d.maxY - d.minY + 1,
        );
        if (editToken) editToken.dirtyHint = { ...stroke.dirty };
      }
      stroke = null;
      smoothPos = null;
      const p = screenToDoc(sx, sy);
      lastPaint = { x: p.x, y: p.y };
      const label = editor.activeTool === 'eraser' ? '橡皮擦' : editor.activeTool === 'pencil' ? '铅笔' : '画笔';
      editor.commitPixelEdit(editToken, label);
      editToken = null;
    }
    canvasEl.releasePointerCapture(e.pointerId);
  }
</script>

<div class="canvas-container" bind:this={containerEl}>
  <canvas bind:this={canvasEl}
          class:brush-cursor={editor.activeTool === 'brush' || editor.activeTool === 'eraser' || editor.activeTool === 'pencil'}
          class:poly-close={polyNearStart || bezierNearStart}
          class:point-grab={bezierHoverPoint}
          onwheel={handleWheel}
          onpointerdown={handlePointerDown}
          onpointermove={handlePointerMove}
          onpointerup={handlePointerUp}
          ondblclick={(e) => {
            if (editor.transformState) {
              const r = containerEl.getBoundingClientRect();
              const sx = e.clientX - r.left, sy = e.clientY - r.top;
              const tf = transformPoints(editor.viewportW, editor.viewportH);
              // Double-click the pivot resets it to the box center; elsewhere commits.
              if (tf && Math.hypot(sx - tf.pivot.x, sy - tf.pivot.y) <= TF_HIT_PX) {
                const s = editor.transformState;
                const c = screenToDoc(tf.center.x, tf.center.y);
                editor.updateTransform({ pivotX: c.x, pivotY: c.y });
                void s;
              } else {
                editor.commitFreeTransform();
              }
              return;
            }
            if (editor.activeTool === 'curve') confirmBezier();
            else if (editor.activeTool === 'lasso' && editor.lassoMode === 'polygon') confirmPolyLasso();
          }}
          onpointerleave={() => { cursorDoc = null; }}></canvas>
  <canvas class="overlay" bind:this={overlayEl}></canvas>

  {#if cropRect}
    {@const tl = docToScreen(cropRect.left, cropRect.top, editor.viewportW, editor.viewportH)}
    {@const br = docToScreen(cropRect.right, cropRect.bottom, editor.viewportW, editor.viewportH)}
    {@const bw = br.x - tl.x}
    {@const bh = br.y - tl.y}
    <!-- Move region (whole box). Handles sit on top of it. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="crop-move"
         style="left:{tl.x}px; top:{tl.y}px; width:{bw}px; height:{bh}px;"
         onpointerdown={(e) => onCropHandleDown(e, 'move')}
         onpointermove={onCropHandleMove}
         onpointerup={onCropHandleUp}></div>
    {#each [['nw',0,0],['n',0.5,0],['ne',1,0],['e',1,0.5],['se',1,1],['s',0.5,1],['sw',0,1],['w',0,0.5]] as [h, fx, fy]}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="crop-handle crop-{h}"
           style="left:{tl.x + bw * (fx as number)}px; top:{tl.y + bh * (fy as number)}px;"
           onpointerdown={(e) => onCropHandleDown(e, h as string)}
           onpointermove={onCropHandleMove}
           onpointerup={onCropHandleUp}></div>
    {/each}
    <!-- Confirm / cancel bar below the box. -->
    <div class="crop-bar" style="left:{tl.x}px; top:{br.y + 6}px;">
      <span class="crop-size">{editor.cropPendingSize?.w} × {editor.cropPendingSize?.h}</span>
      <button class="text-handle-btn confirm" title="确定 (Enter)"
              onpointerdown={(e) => e.stopPropagation()}
              onpointerup={(e) => { e.stopPropagation(); confirmCrop(); }}>✓</button>
      <button class="text-handle-btn cancel" title="取消 (Esc)"
              onpointerdown={(e) => e.stopPropagation()}
              onpointerup={(e) => { e.stopPropagation(); cancelCrop(); }}>✕</button>
    </div>
  {/if}

  {#each pendingFloats as pf (pf.id)}
    {@const hp = docToScreen(pf.anchor.x, pf.anchor.y, editor.viewportW, editor.viewportH)}
    <div class="text-handle-bar" style="left:{hp.x}px; top:{hp.y - 26}px;">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="text-handle-drag"
           onpointerdown={(e) => onHandlePointerDown(e, pf.id)}
           onpointermove={onHandlePointerMove}
           onpointerup={onHandlePointerUp}>
        ✥
      </div>
      <button class="text-handle-btn confirm" title="确定"
              onpointerdown={(e) => e.stopPropagation()}
              onpointerup={(e) => { e.stopPropagation(); confirmFloat(pf); }}>✓</button>
      <button class="text-handle-btn cancel" title="取消"
              onpointerdown={(e) => e.stopPropagation()}
              onpointerup={(e) => { e.stopPropagation(); cancelFloat(pf); }}>✕</button>
    </div>
  {/each}

  {#if textEntry}
    {@const hp = docToScreen(textEntry.docX, textEntry.docY, editor.viewportW, editor.viewportH)}
    <div class="text-handle-bar" style="left:{hp.x}px; top:{hp.y - 26}px;">
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="text-handle-drag"
           onpointerdown={(e) => onHandlePointerDown(e, null)}
           onpointermove={onHandlePointerMove}
           onpointerup={onHandlePointerUp}>
        ✥
      </div>
      <button class="text-handle-btn confirm" title="确定 (Enter)"
              onpointerdown={(e) => e.stopPropagation()}
              onpointerup={(e) => { e.stopPropagation(); commitText(); }}>✓</button>
      <button class="text-handle-btn cancel" title="取消 (Esc)"
              onpointerdown={(e) => e.stopPropagation()}
              onpointerup={(e) => { e.stopPropagation(); cancelText(); }}>✕</button>
    </div>
  {/if}

  {#if textEntry}
    {@const sp = docToScreen(textEntry.docX, textEntry.docY, editor.viewportW, editor.viewportH)}
    {@const fontSpec = `${editor.textSize * editor.zoom}px '${editor.textFont}'`}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      bind:this={textInputEl as any}
      class="text-input"
      contenteditable="plaintext-only"
      role="textbox"
      aria-multiline="true"
      spellcheck="false"
      oninput={(e) => {
        const el = e.currentTarget as HTMLElement;
        const v = el.innerText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (textEntry) textEntry = { ...textEntry, value: v };
        resizeTextarea();
      }}
      onkeydown={onTextKeydown}
      style="left:{sp.x}px; top:{sp.y}px; font:{fontSpec}; color:{editor.foregroundColor};"
    ></div>
  {/if}
</div>

<style>
  .canvas-container {
    width: 100%;
    height: 100%;
    position: relative;
    cursor: crosshair;
  }
  /* Paint tools hide the OS cursor so only the brush ring shows (PS-style). */
  canvas.brush-cursor { cursor: none; }
  /* Hovering the polygon lasso's start vertex: hint that a click will close it. */
  canvas.poly-close { cursor: pointer; }
  /* Hovering a Bézier anchor/handle: hint that it's draggable. */
  canvas.point-grab { cursor: move; }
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
  .text-handle-bar {
    position: absolute;
    display: flex;
    align-items: center;
    gap: 2px;
    z-index: 10;
    user-select: none;
  }
  /* Crop pending-rect handles (需求2). */
  .crop-move {
    position: absolute;
    z-index: 9;
    cursor: move;
  }
  .crop-handle {
    position: absolute;
    width: 12px;
    height: 12px;
    margin-left: -6px;
    margin-top: -6px;
    background: #fff;
    border: 1px solid #333;
    border-radius: 2px;
    z-index: 11;
  }
  .crop-nw, .crop-se { cursor: nwse-resize; }
  .crop-ne, .crop-sw { cursor: nesw-resize; }
  .crop-n, .crop-s { cursor: ns-resize; }
  .crop-e, .crop-w { cursor: ew-resize; }
  .crop-bar {
    position: absolute;
    display: flex;
    align-items: center;
    gap: 4px;
    z-index: 12;
    user-select: none;
  }
  .crop-size {
    background: rgba(0,0,0,0.7);
    color: #fff;
    font-size: 11px;
    padding: 3px 8px;
    border-radius: 3px;
    white-space: nowrap;
  }
  .text-handle-drag {
    background: var(--accent);
    color: var(--text-active);
    font-size: 13px;
    padding: 2px 6px;
    border-radius: 3px;
    cursor: move;
    white-space: nowrap;
  }
  .text-handle-btn {
    width: 20px;
    height: 20px;
    border: none;
    border-radius: 3px;
    font-size: 12px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    line-height: 1;
  }
  .text-handle-btn.confirm {
    background: #2e7d32;
    color: #fff;
  }
  .text-handle-btn.confirm:hover { background: #388e3c; }
  .text-handle-btn.cancel {
    background: #555;
    color: #ccc;
  }
  .text-handle-btn.cancel:hover { background: #c62828; color: #fff; }
  /* Floating text-entry box: transparent background + dashed border. */
  .text-input {
    position: absolute;
    background: transparent;
    border: none;
    outline: none;
    box-shadow: 0 0 0 1px var(--accent);
    padding: 0;
    margin: 0;
    box-sizing: content-box;
    white-space: pre;
    line-height: 1.25;
    /* Offset the CSS half-leading so the first ink row aligns with top:0.
       half-leading = (line-height - 1) / 2 * font-size = 0.125em */
    margin-top: -0.125em;
    caret-color: var(--accent);
    min-width: 4px;
    min-height: 1em;
    user-select: text;
    word-break: keep-all;
    overflow: visible;
  }
</style>
