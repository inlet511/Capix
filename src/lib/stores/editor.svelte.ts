import { createDocument, HistoryManager } from '../engine';
import type { Document, Layer, Command } from '../engine';
import {
  beginPixelEdit, commit as commitPixelEdit, type PixelEditToken,
} from '../engine/history-pixels';
import {
  cropPixels, resamplePixels, applyPixelTransform,
  transformLayerCentered, transformSelectedPixels, transformMask,
} from '../engine/transform';
import { createDocumentFromLayer } from '../engine/document';
import {
  type LayoutState, type DockZone, defaultLayout, mergeLayout,
} from '../engine/layout';
import { bridge } from '../bridge';
import {
  selectAll as maskSelectAll, invert as maskInvert, isEmpty as maskIsEmpty,
  shift as maskShift, type SelectionMask,
} from '../engine/selection';

class EditorState {
  doc = $state<Document>(createDocument(1920, 1080));
  history = new HistoryManager();
  zoom = $state(1);
  panX = $state(0);
  panY = $state(0);
  activeTool = $state<string>('brush');
  foregroundColor = $state('#000000');
  backgroundColor = $state('#ffffff');
  brushSize = $state(10);
  brushHardness = $state(100);

  // Marquee tool options.
  marqueeShape = $state<'rect' | 'ellipse'>('rect');
  marqueeFeather = $state(0);

  // Paint-bucket tool options.
  bucketTolerance = $state(32);
  // 'similar' = flood fill connected pixels within tolerance (default).
  // 'fill'    = overwrite the whole selection (or layer) regardless of color.
  bucketMode = $state<'similar' | 'fill'>('similar');

  // Magic-wand tool: color tolerance for the flood selection.
  wandTolerance = $state(32);

  // Text tool options (text color is the foreground color).
  textFont = $state('sans-serif');
  textSize = $state(48);
  systemFonts = $state<{ label: string; family: string }[]>([]);

  // Live move-tool drag offset for the active layer, in document pixels. The
  // render loop reads this each frame to translate the layer on the GPU; on
  // pointer-up it's baked into the layer's pixels and reset to zero. Which
  // layer it applies to is always the active layer during a drag.
  moveOffsetX = $state(0);
  moveOffsetY = $state(0);

  // ---- Panel layout ------------------------------------------------------
  // A single unified docking layout for every panel (color/layers/console):
  // each panel's zone (left/right/bottom/floating/hidden), order, and float
  // rect. Persisted to localStorage. See engine/layout.ts.
  layout = $state<LayoutState>(defaultLayout());

  // Panel drag-and-drop state (managed by App's document-level listeners). When
  // dragPanelId is set, a panel titlebar is being dragged; dropZone is the zone
  // the cursor is currently over (highlighted). Panel only sets dragPanelId on
  // pointerdown; App drives the rest.
  dragPanelId = $state<string | null>(null);
  dropZone = $state<DockZone | null>(null);
  dragStartX = 0;
  dragStartY = 0;

  // Last-known canvas viewport size in CSS px, published by Canvas each frame.
  // Used for fit-to-window zoom (the store itself has no DOM access).
  viewportW = $state(800);
  viewportH = $state(600);

  // Named dialog currently open (keybindings / canvas-size / image-size /
  // adjustment id). Null = none. App.svelte renders the matching component.
  dialog = $state<string | null>(null);
  openDialog(name: string) { this.dialog = name; }
  closeDialog() { this.dialog = null; }

  // User-customizable keyboard shortcuts (需求1): actionId → combo string.
  // Loaded from localStorage on construction, saved on every change.
  keybindings = $state<Record<string, string>>({});

  // Color swatches (需求10). Persisted to localStorage.
  swatches = $state<string[]>([]);

  // Swap foreground and background colors (X in PS).
  swapColors() {
    const fg = this.foregroundColor;
    this.foregroundColor = this.backgroundColor;
    this.backgroundColor = fg;
  }
  // Reset to default black/white (D in PS).
  resetColors() {
    this.foregroundColor = '#000000';
    this.backgroundColor = '#ffffff';
  }
  loadSwatches(defaults: string[]) {
    let saved: string[] | null = null;
    try {
      const raw = localStorage.getItem('capix.swatches');
      if (raw) saved = JSON.parse(raw);
    } catch { /* ignore */ }
    this.swatches = saved ?? defaults;
  }
  addSwatch(color: string) {
    if (this.swatches.includes(color)) return;
    this.swatches = [...this.swatches, color];
    this.saveSwatches();
  }
  removeSwatch(color: string) {
    this.swatches = this.swatches.filter(c => c !== color);
    this.saveSwatches();
  }
  private saveSwatches() {
    try { localStorage.setItem('capix.swatches', JSON.stringify(this.swatches)); } catch { /* ignore */ }
  }

  // ---- Panel layout management ------------------------------------------
  loadLayout() {
    let saved: LayoutState | null = null;
    try {
      const raw = localStorage.getItem('capix.layout');
      if (raw) saved = JSON.parse(raw);
    } catch { /* ignore corrupt storage */ }
    this.layout = mergeLayout(saved);
  }
  private saveLayout() {
    try { localStorage.setItem('capix.layout', JSON.stringify(this.layout)); } catch { /* ignore */ }
  }

  // Panels currently in a docked zone, sorted by order.
  panelsInZone(zone: DockZone): string[] {
    return Object.values(this.layout.panels)
      .filter(p => p.zone === zone)
      .sort((a, b) => a.order - b.order)
      .map(p => p.id);
  }

  // Move a panel into a docked zone at the end (or given order). Reflows orders.
  movePanel(id: string, zone: DockZone, order?: number) {
    const panels = { ...this.layout.panels };
    const p = panels[id];
    if (!p) return;
    const dest = this.panelsInZone(zone).filter(pid => pid !== id);
    const insertAt = order ?? dest.length;
    dest.splice(insertAt, 0, id);
    panels[id] = { ...p, zone };
    // Renumber the destination zone.
    dest.forEach((pid, i) => { panels[pid] = { ...panels[pid], order: i }; });
    this.layout = { ...this.layout, panels };
    this.saveLayout();
  }

  setPanelFloat(id: string) {
    const panels = { ...this.layout.panels };
    const p = panels[id];
    if (!p) return;
    panels[id] = { ...p, zone: 'floating' };
    this.layout = { ...this.layout, panels };
    this.saveLayout();
  }

  setPanelFloatRect(id: string, rect: { x: number; y: number; w: number; h: number }) {
    const panels = { ...this.layout.panels };
    const p = panels[id];
    if (!p) return;
    panels[id] = { ...p, float: rect };
    this.layout = { ...this.layout, panels };
    this.saveLayout();
  }

  hidePanel(id: string) {
    const panels = { ...this.layout.panels };
    const p = panels[id];
    if (!p) return;
    panels[id] = { ...p, zone: 'hidden' };
    this.layout = { ...this.layout, panels };
    this.saveLayout();
  }

  // Toggle a panel: hide if visible, else show in its last/default docked zone.
  togglePanel(id: string, defaultZone: DockZone = 'right') {
    const p = this.layout.panels[id];
    if (!p) return;
    if (p.zone === 'hidden') this.movePanel(id, defaultZone);
    else this.hidePanel(id);
  }

  isPanelVisible(id: string): boolean {
    return this.layout.panels[id]?.zone !== 'hidden';
  }

  setZoneSize(zone: 'left' | 'right' | 'bottom', px: number) {
    const key = zone === 'left' ? 'leftWidth' : zone === 'right' ? 'rightWidth' : 'bottomHeight';
    this.layout = { ...this.layout, [key]: Math.max(160, px) };
    this.saveLayout();
  }

  resetLayout() {
    this.layout = defaultLayout();
    this.saveLayout();
  }

  // Pencil / brush head options (需求4, 需求6).
  brushType = $state<'round' | 'square'>('round');
  brushSpacing = $state(0);      // 0 = auto (hardness-derived); >0 = fraction override
  pencilShape = $state<'round' | 'square'>('round');

  // Unsaved-changes flag. Set on every committed pixel edit and structural
  // change; cleared on replaceDocument and after a successful .capix save. The
  // menu's "open" flow reads it to prompt before discarding.
  dirty = $state(false);

  // Set to true by Canvas when a text float is pending; App.svelte's global
  // Esc handler reads this and calls the registered cancelTextFloat callback.
  hasTextFloat = $state(false);
  cancelTextFloatFn: (() => void) | null = null;
  confirmTextFloatFn: (() => void) | null = null;

  // Crop tool: a pending (not-yet-applied) crop rect is being adjusted (需求2).
  // App.svelte's Enter/Esc handler confirms/cancels via these callbacks, and
  // OptionsBar reads cropPendingSize to show the new dimensions.
  hasCropPending = $state(false);
  cropPendingSize = $state<{ w: number; h: number } | null>(null);
  confirmCropFn: (() => void) | null = null;
  cancelCropFn: (() => void) | null = null;
  // Text-tool automation hooks — registered by Canvas.svelte on mount.
  beginTextFn: ((x: number, y: number, w: number, h: number) => void) | null = null;
  setTextValueFn: ((value: string) => void) | null = null;
  getTextStateFn: (() => { entry: unknown; hasFloat: boolean }) | null = null;

  // In-app modal dialog (replaces window.confirm which is suppressed in WebView2).
  // When non-null, App.svelte renders the dialog. onConfirm/onCancel are called
  // by the dialog buttons, then cleared.
  modal = $state<{
    message: string;
    confirmLabel: string;
    cancelLabel: string;
    onConfirm: () => void;
    onCancel: () => void;
  } | null>(null);

  showModal(
    message: string, onConfirm: () => void, onCancel: () => void,
    confirmLabel = '确定', cancelLabel = '取消',
  ) {
    this.modal = { message, onConfirm, onCancel, confirmLabel, cancelLabel };
  }
  closeModal() { this.modal = null; }

  // The active selection mask is held off the reactive graph (it's a large
  // buffer that changes wholesale, not field-by-field). UI and the canvas
  // overlay react to `selectionVersion` instead, which bumps on every change.
  private _selection: SelectionMask | null = null;
  selectionVersion = $state(0);

  get selection(): SelectionMask | null { return this._selection; }
  get hasSelection(): boolean { return this._selection !== null; }
  // Raw mask buffer for drawing ops; null when nothing is selected.
  get selectionData(): Uint8Array | null { return this._selection?.data ?? null; }

  get activeLayer(): Layer | null {
    return this.doc.layers.find(l => l.id === this.doc.activeLayerId) ?? null;
  }

  // Install a selection mask. An empty (all-zero) mask collapses to null so
  // "nothing selected" and "everything deselected" are the same state.
  setSelection(mask: SelectionMask | null) {
    this._selection = mask && !maskIsEmpty(mask) ? mask : null;
    this.selectionVersion++;
  }

  clearSelection() {
    this._selection = null;
    this.selectionVersion++;
  }

  selectAll() {
    this.setSelection(maskSelectAll(this.doc.width, this.doc.height));
  }

  // Translate the current selection by (dx, dy) doc pixels so the marching ants
  // follow moved pixels. No-op when nothing is selected.
  shiftSelection(dx: number, dy: number) {
    if (!this._selection) return;
    this.setSelection(maskShift(this._selection, dx, dy));
  }

  invertSelection() {
    // With nothing selected, the current selection is the empty set, so its
    // inverse is the whole canvas.
    if (!this._selection) { this.selectAll(); return; }
    this.setSelection(maskInvert(this._selection));
  }

  execute(cmd: Command) {
    this.history.execute(cmd, this.doc);
  }

  undo() { this.history.undo(this.doc); }
  redo() { this.history.redo(this.doc); }

  // ---- Pixel-edit history (single line for every tool) -------------------
  // Snapshot the active layer before a pixel edit. Pass the returned token to
  // commitPixelEdit() after mutating layer.pixels to record it as undoable.
  beginPixelEdit(layer: Layer = this.activeLayer as Layer): PixelEditToken | null {
    if (!layer) return null;
    return beginPixelEdit(layer, this.doc.width, this.doc.height);
  }

  // Diff the layer against the token snapshot and, if anything changed, push a
  // reversible region-snapshot command onto the history stack.
  commitPixelEdit(token: PixelEditToken | null, description: string) {
    const cmd = commitPixelEdit(this.doc, token, description);
    if (cmd) { this.history.push(cmd); this.dirty = true; }
  }

  // One-shot helper for the command/scripted path: snapshot, run the mutation,
  // commit — so any pixel edit becomes undoable with a single wrapper.
  recordPixelEdit(description: string, mutate: () => void, layer: Layer | null = this.activeLayer) {
    if (!layer) { mutate(); return; }
    const token = this.beginPixelEdit(layer);
    mutate();
    this.commitPixelEdit(token, description);
  }

  setActiveLayer(id: string) {
    this.doc.activeLayerId = id;
  }

  // Console panel visibility (backtick key / menu). Shows it in the bottom zone.
  toggleConsole() {
    this.togglePanel('console', 'bottom');
  }
  get consoleOpen(): boolean {
    return this.isPanelVisible('console');
  }

  setZoom(z: number) {
    this.zoom = Math.max(0.1, Math.min(32, z));
  }

  resetView() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
  }

  // Zoom keeping the viewport center fixed. Since pan is measured from the
  // view center, changing only the zoom already scales about that center, so
  // this is just a clamped zoom set — kept as a named intent for the UI.
  zoomAtCenter(z: number) {
    this.setZoom(z);
  }

  // Fit the whole document inside the current canvas viewport (with a small
  // margin) and recenter. Uses the viewport size published by Canvas.
  fitToWindow() {
    const margin = 0.95;
    const zx = this.viewportW / this.doc.width;
    const zy = this.viewportH / this.doc.height;
    this.setZoom(Math.min(zx, zy) * margin);
    this.panX = 0;
    this.panY = 0;
  }

  // 100% (1 document pixel = 1 screen pixel), recentered.
  actualPixels() {
    this.setZoom(1);
    this.panX = 0;
    this.panY = 0;
  }

  // Shared tail for every structural change (crop, canvas/image size, whole-doc
  // rotate, replace document): resize the renderer, drop textures for layers no
  // longer present, re-upload every current layer, and recenter the view. Pass
  // the layer ids that existed *before* the change so their stale textures are
  // freed (layer ids never collide, so leftover textures would leak otherwise).
  rebuildAfterStructuralChange(oldLayerIds: string[] = []) {
    bridge.resize(this.doc.width, this.doc.height);
    const currentIds = new Set(this.doc.layers.map(l => l.id));
    for (const id of oldLayerIds) {
      if (!currentIds.has(id)) bridge.removeLayer(id);
    }
    for (const layer of this.doc.layers) {
      if (layer.pixels) bridge.uploadLayer(layer.id, layer.pixels);
    }
    this.resetView();
    this.dirty = true;
  }

  // Replace the entire document (open image as new doc / open .capix). Frees the
  // old layers' GPU textures, resets history and selection, and rebuilds the
  // renderer. This is the single funnel for "start fresh with a new document".
  replaceDocument(newDoc: Document) {
    const oldIds = this.doc.layers.map(l => l.id);
    this.doc = newDoc;
    this.clearSelection();
    this.history.clear();
    this.rebuildAfterStructuralChange(oldIds);
    this.dirty = false;
  }

  // Resize the canvas to a rectangle (cx, cy, cw, ch) in current-document space.
  // cx/cy may be negative and cw/ch larger than the document, in which case the
  // extra area is transparent (canvas-size grow); a sub-rect crops (canvas-size
  // shrink / crop tool). Pixels are NOT scaled. Structural, non-undoable.
  resizeCanvasTo(cx: number, cy: number, cw: number, ch: number) {
    cx = Math.round(cx); cy = Math.round(cy);
    cw = Math.max(1, Math.round(cw)); ch = Math.max(1, Math.round(ch));
    for (const layer of this.doc.layers) {
      if (!layer.pixels) continue;
      layer.pixels = cropPixels(layer.pixels, this.doc.width, this.doc.height, cx, cy, cw, ch);
    }
    this.doc.width = cw;
    this.doc.height = ch;
    this.clearSelection();
    this.rebuildAfterStructuralChange();
    return { width: cw, height: ch };
  }

  // Crop the whole document to (x, y, w, h). Thin wrapper over resizeCanvasTo.
  cropDocument(x: number, y: number, w: number, h: number) {
    return this.resizeCanvasTo(x, y, w, h);
  }

  // Canvas size with a 9-box anchor. newW/newH is the target size; anchorCol and
  // anchorRow are each 0 | 0.5 | 1 selecting where the existing content sits
  // within the new canvas. Grows with transparent padding / crops accordingly.
  resizeCanvas(newW: number, newH: number, anchorCol = 0.5, anchorRow = 0.5) {
    const dw = Math.round(newW) - this.doc.width;
    const dh = Math.round(newH) - this.doc.height;
    const cx = -Math.round(dw * anchorCol);
    const cy = -Math.round(dh * anchorRow);
    return this.resizeCanvasTo(cx, cy, newW, newH);
  }

  // Image size: resample every layer to (newW, newH), scaling the pixels.
  // Structural, non-undoable. Uses bilinear (premultiplied) resampling.
  resizeImage(newW: number, newH: number) {
    const dw = Math.max(1, Math.round(newW)), dh = Math.max(1, Math.round(newH));
    const ow = this.doc.width, oh = this.doc.height;
    for (const layer of this.doc.layers) {
      if (!layer.pixels) continue;
      layer.pixels = resamplePixels(layer.pixels, ow, oh, dw, dh);
    }
    this.doc.width = dw;
    this.doc.height = dh;
    this.clearSelection();
    this.rebuildAfterStructuralChange();
    return { width: dw, height: dh };
  }

  // Rotate/flip the active layer (需求5). If a selection is active, only the
  // selected pixels are transformed (lift → transform about the selection bbox
  // center → paste), matching how move_layer branches on selection. Otherwise
  // the whole layer is transformed in place. Document dimensions never change
  // (a ±90 layer rotation is re-centered into the doc-sized buffer, clipping
  // overflow). Undoable via recordPixelEdit.
  transformLayer(op: 'cw' | 'ccw' | '180' | 'flipH' | 'flipV') {
    const layer = this.activeLayer;
    if (!layer?.pixels || layer.locked) return;
    const w = this.doc.width, h = this.doc.height;
    const mask = this.selectionData;
    this.recordPixelEdit('变换图层', () => {
      if (mask) {
        transformSelectedPixels(layer.pixels!, w, h, mask, op);
        this.setSelection(transformMask(mask, w, h, op));
      } else {
        transformLayerCentered(layer.pixels!, w, h, op);
      }
      bridge.uploadLayer(layer.id, layer.pixels!);
    }, layer);
  }

  // Rotate/flip the whole document (all layers). ±90 swaps width/height. This is
  // structural (dims may change) and non-undoable, matching crop/resize.
  transformDocument(op: 'cw' | 'ccw' | '180' | 'flipH' | 'flipV') {
    const ow = this.doc.width, oh = this.doc.height;
    for (const layer of this.doc.layers) {
      if (!layer.pixels) continue;
      layer.pixels = applyPixelTransform(layer.pixels, ow, oh, op);
    }
    if (op === 'cw' || op === 'ccw') {
      this.doc.width = oh;
      this.doc.height = ow;
    }
    this.clearSelection();
    this.rebuildAfterStructuralChange();
    return { width: this.doc.width, height: this.doc.height };
  }

  // ---- Adjustment preview (需求9) ---------------------------------------
  // The snapshot token for the adjustment dialog currently open. The dialog
  // calls previewAdjustment(fn) on every param change: it restores the pristine
  // pixels from the snapshot, runs fn to recompute from scratch (avoids
  // compounding), and re-uploads. Confirm commits to history; cancel restores.
  private _adjToken: PixelEditToken | null = null;

  beginAdjustment(): boolean {
    const layer = this.activeLayer;
    if (!layer?.pixels || layer.locked) return false;
    this._adjToken = this.beginPixelEdit(layer);
    return this._adjToken !== null;
  }

  // Recompute the preview: restore pristine pixels, run the adjustment, upload.
  previewAdjustment(apply: (img: ImageData, mask: Uint8Array | null) => void) {
    const token = this._adjToken;
    const layer = this.activeLayer;
    if (!token || !layer?.pixels) return;
    layer.pixels.data.set(token.before);
    apply(layer.pixels, this.selectionData);
    bridge.uploadLayer(layer.id, layer.pixels);
  }

  commitAdjustment(description: string) {
    const token = this._adjToken;
    this._adjToken = null;
    if (token) this.commitPixelEdit(token, description);
  }

  cancelAdjustment() {
    const token = this._adjToken;
    this._adjToken = null;
    const layer = this.activeLayer;
    if (token && layer?.pixels) {
      layer.pixels.data.set(token.before);
      bridge.uploadLayer(layer.id, layer.pixels);
    }
  }

  // ---- Keybindings (需求1) ----------------------------------------------
  // Load saved bindings merged over the defaults (so new actions added in code
  // still get their default key even if the saved map predates them).
  loadKeybindings(defaults: Record<string, string>) {
    let saved: Record<string, string> = {};
    try {
      const raw = localStorage.getItem('capix.keybindings');
      if (raw) saved = JSON.parse(raw);
    } catch { /* ignore corrupt storage */ }
    this.keybindings = { ...defaults, ...saved };
  }

  setKeybinding(actionId: string, combo: string) {
    this.keybindings = { ...this.keybindings, [actionId]: combo };
    this.saveKeybindings();
  }

  resetKeybindings(defaults: Record<string, string>) {
    this.keybindings = { ...defaults };
    this.saveKeybindings();
  }

  private saveKeybindings() {
    try {
      localStorage.setItem('capix.keybindings', JSON.stringify(this.keybindings));
    } catch { /* ignore */ }
  }

}

export const editor = new EditorState();
