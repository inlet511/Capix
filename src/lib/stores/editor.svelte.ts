import { createDocument, HistoryManager } from '../engine';
import type { Document, Layer, Command } from '../engine';
import {
  beginPixelEdit, commit as commitPixelEdit, type PixelEditToken,
} from '../engine/history-pixels';
import { cropPixels } from '../engine/transform';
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
  consoleOpen = $state(false);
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
  // Docked sizes (px). The layer panel docks on the right (width), the command
  // console docks at the bottom (height). A drag handle adjusts these live.
  layerPanelWidth = $state(260);
  consoleHeight = $state(240);
  // Floating state per panel: when floating is true the panel is a movable,
  // resizable overlay at (x, y) with size (w, h) instead of docked.
  layerPanelFloat = $state({ floating: false, x: 120, y: 80, w: 260, h: 360 });
  consoleFloat = $state({ floating: false, x: 160, y: 120, w: 640, h: 260 });

  // Last-known canvas viewport size in CSS px, published by Canvas each frame.
  // Used for fit-to-window zoom (the store itself has no DOM access).
  viewportW = $state(800);
  viewportH = $state(600);

  // Set to true by Canvas when a text float is pending; App.svelte's global
  // Esc handler reads this and calls the registered cancelTextFloat callback.
  hasTextFloat = $state(false);
  cancelTextFloatFn: (() => void) | null = null;
  confirmTextFloatFn: (() => void) | null = null;
  // Text-tool automation hooks — registered by Canvas.svelte on mount.
  beginTextFn: ((x: number, y: number, w: number, h: number) => void) | null = null;
  setTextValueFn: ((value: string) => void) | null = null;
  getTextStateFn: (() => { entry: unknown; hasFloat: boolean }) | null = null;

  // In-app modal dialog (replaces window.confirm which is suppressed in WebView2).
  // When non-null, App.svelte renders the dialog. onConfirm/onCancel are called
  // by the dialog buttons, then cleared.
  modal = $state<{
    message: string;
    onConfirm: () => void;
    onCancel: () => void;
  } | null>(null);

  showModal(message: string, onConfirm: () => void, onCancel: () => void) {
    this.modal = { message, onConfirm, onCancel };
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
    if (cmd) this.history.push(cmd);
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

  toggleConsole() {
    this.consoleOpen = !this.consoleOpen;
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

  // Crop the whole document to (x, y, w, h): every layer's pixel buffer is
  // resized to the crop rect, the document dimensions change, and the renderer
  // is resized + all textures re-uploaded. The selection is cleared (its mask
  // was sized to the old document). This is a structural change and is NOT
  // undoable (like add/delete layer). Returns the new size.
  cropDocument(x: number, y: number, w: number, h: number) {
    const cx = Math.round(x), cy = Math.round(y);
    const cw = Math.max(1, Math.round(w)), ch = Math.max(1, Math.round(h));
    for (const layer of this.doc.layers) {
      if (!layer.pixels) continue;
      layer.pixels = cropPixels(layer.pixels, this.doc.width, this.doc.height, cx, cy, cw, ch);
    }
    this.doc.width = cw;
    this.doc.height = ch;
    this.clearSelection();
    bridge.resize(cw, ch);
    for (const layer of this.doc.layers) {
      if (layer.pixels) bridge.uploadLayer(layer.id, layer.pixels);
    }
    this.resetView();
    return { width: cw, height: ch };
  }

  // ---- Panel docking helpers --------------------------------------------
  toggleLayerFloat() {
    this.layerPanelFloat = { ...this.layerPanelFloat, floating: !this.layerPanelFloat.floating };
  }
  toggleConsoleFloat() {
    this.consoleFloat = { ...this.consoleFloat, floating: !this.consoleFloat.floating };
  }
}

export const editor = new EditorState();
