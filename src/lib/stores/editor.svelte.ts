import { createDocument, createLayer, HistoryManager } from '../engine';
import type { Document, Layer, Command, LayerStyle } from '../engine';
import { buildEffectTextures, hasActiveStyle } from '../engine/layer-effects';
import { solidFill } from '../engine/fill';
import { hexToRgb } from '../engine/stroke';
import { blendModeToInt, compositeBlendInto } from '../engine/blending';
import {
  beginPixelEdit, commit as commitPixelEdit, type PixelEditToken,
} from '../engine/history-pixels';
import { untrack } from 'svelte';
import {
  cropPixels, resamplePixels, applyPixelTransform,
  transformLayerCentered, transformSelectedPixels, transformMask,
  liftSelection, composeTransform, resampleAffine, transformMaskAffine,
  type TransformParams, type Affine,
} from '../engine/transform';
import { createDocumentFromLayer } from '../engine/document';
import {
  type LayoutState, type DockZone, type RegionId, type DockNode, type SplitNode, type Edge,
  type DropTarget,
  defaultLayout, mergeLayout, cloneTree, collectPanelIds, findLeafOf, findNode,
  removePanelFromTree, normalizeSizes, nextNid, firstLeafNid,
} from '../engine/layout';
import { bridge } from '../bridge';
import {
  selectAll as maskSelectAll, invert as maskInvert, isEmpty as maskIsEmpty,
  shift as maskShift, combineMasks, type SelectionMask, type SelectionOp,
} from '../engine/selection';

// Re-blit a layer's off-canvas source cache into the canvas region it now
// covers, filling only pixels that are still transparent so on-canvas edits are
// preserved (需求5). `src.x/y` is the image's top-left in current doc coords.
function reblitSource(
  pixels: ImageData, dstW: number, dstH: number,
  src: { data: Uint8ClampedArray; w: number; h: number; x: number; y: number },
) {
  const d = pixels.data;
  for (let sy = 0; sy < src.h; sy++) {
    const dy = sy + src.y;
    if (dy < 0 || dy >= dstH) continue;
    for (let sx = 0; sx < src.w; sx++) {
      const dx = sx + src.x;
      if (dx < 0 || dx >= dstW) continue;
      const di = (dy * dstW + dx) * 4;
      if (d[di + 3] !== 0) continue; // keep existing (edited) pixels
      const si = (sy * src.w + sx) * 4;
      d[di] = src.data[si]; d[di + 1] = src.data[si + 1]; d[di + 2] = src.data[si + 2]; d[di + 3] = src.data[si + 3];
    }
  }
}

// A saved brush-dynamics preset. Deliberately excludes the brush head (round/
// square/custom) — heads are picked separately from dynamics (用户需求).
export interface BrushPreset {
  label: string;
  size: number;
  hardness: number;
  spacing: number;
  positionJitter: number;
  sizeJitter: number;
  sizePositionLink: number;
  angleJitter: number;
  hueJitter: number;
  saturationJitter: number;
  brightnessJitter: number;
  opacityJitter: number;
}

class EditorState {
  // doc is $state.raw so Svelte never deep-proxies layer.pixels (8MB ImageData).
  // Structural changes (add/remove/replace layers, resize) must reassign doc
  // or a top-level field to trigger reactive updates in consuming components.
  doc = $state.raw<Document>(createDocument(1, 1));
  hasDocument = $state(false);
  // Filesystem path of the currently-open .capix (for plain Save; null = never
  // saved, so Save falls back to Save-As). 需求3.
  currentPath = $state<string | null>(null);
  // Filesystem path of the plain image (png/jpg/…) this document was opened
  // from, if any. Lets "保存" default to overwriting that original image (with a
  // confirm) until the user has saved a .capix. Cleared once a .capix path is
  // set or a new/replaced document has no source image.
  imagePath = $state<string | null>(null);
  history = new HistoryManager();
  zoom = $state(1);
  panX = $state(0);
  panY = $state(0);
  activeTool = $state<string>('brush');
  foregroundColor = $state('#000000');
  backgroundColor = $state('#ffffff');
  // Alpha/opacity for foreground/background (0..1), used by brush + shapes (需求10).
  foregroundAlpha = $state(1);
  backgroundAlpha = $state(1);
  brushSize = $state(10);
  brushHardness = $state(100);
  // Stroke smoothing 0..1 (0=off, 1=max). SAI-style EMA: each new point is
  // interpolated toward the mouse position at rate (1-smoothing).
  brushSmoothing = $state(0);

  // Marquee tool options.
  marqueeShape = $state<'rect' | 'ellipse'>('rect');
  marqueeFeather = $state(0);

  // Lasso tool mode: 'free' = drag a freehand path (default);
  // 'polygon' = click to place straight-edge vertices (PS polygonal lasso).
  lassoMode = $state<'free' | 'polygon'>('free');

  // Shared across all selection tools (marquee / lasso / wand): how a freshly
  // drawn selection combines with the existing one. 'new' replaces (default),
  // 'add' unions, 'subtract' removes.
  selectionMode = $state<SelectionOp>('new');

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

  // Shape tool options (需求8). Stroke uses foreground, fill uses background.
  shapeKind = $state<'line' | 'rect' | 'roundRect' | 'ellipse'>('rect');
  shapeStroke = $state(true);
  shapeFill = $state(false);
  shapeStrokeWidth = $state(3);
  shapeRadius = $state(16);          // roundRect corner radius
  shapeLineStyle = $state<'solid' | 'dashed' | 'dotted'>('solid');

  // Bézier curve tool options (需求9).
  curveWidth = $state(3);
  curveLineStyle = $state<'solid' | 'dashed' | 'dotted'>('solid');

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
  // dragPanelId is set, a panel tab/titlebar is being dragged; dropTarget is the
  // structured landing spot under the cursor and dropRect is its preview
  // geometry. Panel/DockNode only set dragPanelId on pointerdown; App drives the
  // rest via computeDropTarget (see engine/dock-hit.ts).
  dragPanelId = $state<string | null>(null);
  dropTarget = $state<DropTarget | null>(null);
  dropRect = $state<{ x: number; y: number; w: number; h: number } | null>(null);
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

  // Color swatches (需求10). Now organized into named groups so users can keep
  // several palettes, not just one preset set. Persisted to localStorage
  // 'capix.swatchGroups' (migrates the old flat 'capix.swatches' list).
  swatchGroups = $state<{ name: string; colors: string[] }[]>([]);
  activeSwatchGroup = $state(0);
  // Colors of the currently-active group (read by the color panel).
  get swatches(): string[] {
    return this.swatchGroups[this.activeSwatchGroup]?.colors ?? [];
  }

  // User preferences (需求7). Persisted to localStorage 'capix.prefs'.
  prefs = $state({
    defaultDocW: 1920,
    defaultDocH: 1080,
    accent: '#388bfd',       // UI accent color (CSS var --accent)
    brushSmoothing: false,   // reserved brush behavior toggle
  });
  loadPrefs() {
    try {
      const raw = localStorage.getItem('capix.prefs');
      if (raw) this.prefs = { ...this.prefs, ...JSON.parse(raw) };
    } catch { /* ignore */ }
    this.applyAccent();
  }
  savePrefs() {
    try { localStorage.setItem('capix.prefs', JSON.stringify(this.prefs)); } catch { /* ignore */ }
    this.applyAccent();
  }
  // Push the accent preference into the CSS variable so the whole UI updates.
  private applyAccent() {
    try { document.documentElement.style.setProperty('--accent', this.prefs.accent); } catch { /* SSR guard */ }
  }

  // New-document size presets, user-manageable + persisted to localStorage
  // 'capix.docPresets'. Note: sizes are in PIXELS only — the app has no DPI
  // concept, so a label like "A4 300dpi" just documents how the pixel count was
  // derived (8.27×11.69in × 300 = 2480×3508), it isn't stored as a resolution.
  docPresets = $state<{ label: string; w: number; h: number }[]>([]);
  private static DEFAULT_DOC_PRESETS = [
    { label: '默认 1920×1080', w: 1920, h: 1080 },
    { label: '正方形 1024×1024', w: 1024, h: 1024 },
    { label: '正方形 512×512', w: 512, h: 512 },
    { label: 'A4@300 2480×3508', w: 2480, h: 3508 },
    { label: '手机壁纸 1080×1920', w: 1080, h: 1920 },
    { label: '4K 3840×2160', w: 3840, h: 2160 },
    { label: '网页横幅 1200×628', w: 1200, h: 628 },
  ];
  loadDocPresets() {
    let saved: { label: string; w: number; h: number }[] | null = null;
    try {
      const raw = localStorage.getItem('capix.docPresets');
      if (raw) saved = JSON.parse(raw);
    } catch { /* ignore */ }
    this.docPresets = saved ?? EditorState.DEFAULT_DOC_PRESETS.map(p => ({ ...p }));
  }
  private saveDocPresets() {
    try { localStorage.setItem('capix.docPresets', JSON.stringify(this.docPresets)); } catch { /* ignore */ }
  }
  addDocPreset(label: string, w: number, h: number) {
    const cw = Math.max(1, Math.round(w)), ch = Math.max(1, Math.round(h));
    const name = label.trim() || `${cw}×${ch}`;
    this.docPresets = [...this.docPresets, { label: name, w: cw, h: ch }];
    this.saveDocPresets();
  }
  removeDocPreset(index: number) {
    this.docPresets = this.docPresets.filter((_, i) => i !== index);
    this.saveDocPresets();
  }
  resetDocPresets() {
    this.docPresets = EditorState.DEFAULT_DOC_PRESETS.map(p => ({ ...p }));
    this.saveDocPresets();
  }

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
    let saved: { name: string; colors: string[] }[] | null = null;
    try {
      const raw = localStorage.getItem('capix.swatchGroups');
      if (raw) saved = JSON.parse(raw);
    } catch { /* ignore */ }
    if (!saved) {
      // Migrate the old single flat swatch list, if present.
      let legacy: string[] | null = null;
      try {
        const raw = localStorage.getItem('capix.swatches');
        if (raw) legacy = JSON.parse(raw);
      } catch { /* ignore */ }
      saved = [{ name: '默认', colors: legacy ?? defaults }];
    }
    this.swatchGroups = saved.length ? saved : [{ name: '默认', colors: defaults }];
    this.activeSwatchGroup = 0;
  }
  private curGroup() { return this.swatchGroups[this.activeSwatchGroup]; }
  addSwatch(color: string) {
    const g = this.curGroup();
    if (!g || g.colors.includes(color)) return;
    g.colors = [...g.colors, color];
    this.saveSwatches();
  }
  removeSwatch(color: string) {
    const g = this.curGroup();
    if (!g) return;
    g.colors = g.colors.filter(c => c !== color);
    this.saveSwatches();
  }
  selectSwatchGroup(index: number) {
    if (index >= 0 && index < this.swatchGroups.length) this.activeSwatchGroup = index;
  }
  addSwatchGroup(name?: string) {
    const label = (name ?? '').trim() || `色板 ${this.swatchGroups.length + 1}`;
    this.swatchGroups = [...this.swatchGroups, { name: label, colors: [] }];
    this.activeSwatchGroup = this.swatchGroups.length - 1;
    this.saveSwatches();
  }
  renameSwatchGroup(index: number, name: string) {
    const g = this.swatchGroups[index];
    if (!g) return;
    g.name = name.trim() || g.name;
    this.saveSwatches();
  }
  removeSwatchGroup(index: number) {
    if (this.swatchGroups.length <= 1) return; // always keep at least one
    this.swatchGroups = this.swatchGroups.filter((_, i) => i !== index);
    if (this.activeSwatchGroup >= this.swatchGroups.length) this.activeSwatchGroup = this.swatchGroups.length - 1;
    this.saveSwatches();
  }
  private saveSwatches() {
    try { localStorage.setItem('capix.swatchGroups', JSON.stringify(this.swatchGroups)); } catch { /* ignore */ }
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

  // ---- Read helpers (read this.layout.* directly for $derived tracking) ----

  regionRoot(region: RegionId): DockNode | null {
    return this.layout.regions[region];
  }
  floatRect(id: string): { x: number; y: number; w: number; h: number } {
    return this.layout.floats[id] ?? { x: 100, y: 100, w: 240, h: 320 };
  }

  // Panel ids in a zone. Region zones collect from their tree (tab order);
  // floating/hidden are flat lists.
  panelsInZone(zone: DockZone): string[] {
    if (zone === 'floating') return [...this.layout.floating];
    if (zone === 'hidden') return [...this.layout.hidden];
    return collectPanelIds(this.layout.regions[zone]);
  }

  isPanelVisible(id: string): boolean {
    return !this.layout.hidden.includes(id);
  }

  // ---- Internal: which region currently holds a panel (or null). ----------
  private regionOf(id: string): RegionId | null {
    for (const r of ['left', 'right', 'bottom'] as RegionId[]) {
      if (findLeafOf(this.layout.regions[r], id)) return r;
    }
    return null;
  }

  // Detach a panel from wherever it lives (region tree / floating / hidden),
  // returning fresh regions + lists. Collapses emptied leaves/splits. Pure over
  // the passed-in copies; caller commits the result.
  private detach(id: string, regions: Record<RegionId, DockNode | null>, floating: string[], hidden: string[]) {
    const fi = floating.indexOf(id); if (fi >= 0) floating.splice(fi, 1);
    const hi = hidden.indexOf(id); if (hi >= 0) hidden.splice(hi, 1);
    for (const r of ['left', 'right', 'bottom'] as RegionId[]) {
      if (findLeafOf(regions[r], id)) {
        regions[r] = removePanelFromTree(cloneTree(regions[r]), id);
      }
    }
  }

  // Move a panel into a docked region. `target` (from a drag drop) refines the
  // spot: tab → merge into that leaf's tab-group; split/region-edge → split.
  // No target (e.g. MenuBar "show in right") → first leaf as a new tab, or a
  // new leaf if the region is empty.
  movePanel(id: string, region: RegionId, target?: DropTarget) {
    const regions = { ...this.layout.regions };
    const floating = [...this.layout.floating];
    const hidden = [...this.layout.hidden];
    this.detach(id, regions, floating, hidden);

    if (target?.kind === 'tab') {
      regions[target.region] = this.insertTab(cloneTree(regions[target.region]), target.nid, id);
    } else if (target?.kind === 'split') {
      regions[target.region] = this.splitAtLeaf(cloneTree(regions[target.region]), target.nid, target.edge, id);
    } else if (target?.kind === 'region-edge') {
      regions[target.region] = this.splitRegion(cloneTree(regions[target.region]), target.edge, id);
    } else {
      // Plain dock: empty region → new leaf; else add as a tab on the first leaf.
      const root = regions[region];
      if (!root) regions[region] = { kind: 'tabs', nid: nextNid(), panels: [id], active: id };
      else regions[region] = this.insertTab(cloneTree(root), firstLeafNid(root), id);
    }

    const home = { ...this.layout.home, [id]: region };
    this.layout = { ...this.layout, regions, floating, hidden, home };
    this.saveLayout();
  }

  // Insert panelId into the tab-group with the given nid; make it active.
  private insertTab(root: DockNode | null, nid: string, panelId: string): DockNode | null {
    const leaf = findNode(root, nid);
    if (leaf && leaf.kind === 'tabs') {
      if (!leaf.panels.includes(panelId)) leaf.panels.push(panelId);
      leaf.active = panelId;
      return root;
    }
    // Fallback: no such leaf → wrap as a new leaf beside the root.
    return root ?? { kind: 'tabs', nid: nextNid(), panels: [panelId], active: panelId };
  }

  // Split the leaf `nid` along `edge`, inserting panelId as a new sibling leaf.
  private splitAtLeaf(root: DockNode | null, nid: string, edge: Edge, panelId: string): DockNode | null {
    const dir = edge === 'left' || edge === 'right' ? 'row' : 'col';
    const before = edge === 'left' || edge === 'top';
    const newLeaf: DockNode = { kind: 'tabs', nid: nextNid(), panels: [panelId], active: panelId };

    const replace = (node: DockNode): DockNode => {
      if (node.kind === 'tabs') {
        const children = before ? [newLeaf, node] : [node, newLeaf];
        return { kind: 'split', nid: nextNid(), dir, children, sizes: [0.5, 0.5] };
      }
      return node;
    };

    // Walk to the target leaf; if its parent split shares dir, splice adjacently.
    const walk = (node: DockNode, parent: SplitNode | null): DockNode => {
      if (node.nid === nid && node.kind === 'tabs') {
        if (parent && parent.dir === dir) return node; // handled by parent below
        return replace(node);
      }
      if (node.kind === 'split') {
        // Same-dir parent: check for a direct child leaf match to splice in place.
        const idx = node.children.findIndex(c => c.nid === nid && c.kind === 'tabs');
        if (idx >= 0 && node.dir === dir) {
          const insertAt = before ? idx : idx + 1;
          node.children.splice(insertAt, 0, newLeaf);
          const share = node.sizes[idx] / 2;
          node.sizes[idx] = share;
          node.sizes.splice(insertAt, 0, share);
          node.sizes = normalizeSizes(node.sizes, node.children.length);
          return node;
        }
        node.children = node.children.map(c => walk(c, node));
        return node;
      }
      return node;
    };

    if (!root) return newLeaf;
    if (root.nid === nid && root.kind === 'tabs') return replace(root);
    return walk(root, null);
  }

  // Split the whole region along `edge`, wrapping the existing root.
  private splitRegion(root: DockNode | null, edge: Edge, panelId: string): DockNode | null {
    const newLeaf: DockNode = { kind: 'tabs', nid: nextNid(), panels: [panelId], active: panelId };
    if (!root) return newLeaf;
    const dir = edge === 'left' || edge === 'right' ? 'row' : 'col';
    const before = edge === 'left' || edge === 'top';
    // Same-dir root: splice into it instead of nesting.
    if (root.kind === 'split' && root.dir === dir) {
      if (before) { root.children.unshift(newLeaf); root.sizes.unshift(1 / (root.children.length)); }
      else { root.children.push(newLeaf); root.sizes.push(1 / (root.children.length)); }
      root.sizes = normalizeSizes(root.sizes, root.children.length);
      return root;
    }
    const children = before ? [newLeaf, root] : [root, newLeaf];
    return { kind: 'split', nid: nextNid(), dir, children, sizes: [0.5, 0.5] };
  }

  setPanelFloat(id: string) {
    const regions = { ...this.layout.regions };
    const floating = [...this.layout.floating];
    const hidden = [...this.layout.hidden];
    this.detach(id, regions, floating, hidden);
    floating.push(id);
    const floats = { ...this.layout.floats };
    if (!floats[id]) floats[id] = this.floatRect(id);
    this.layout = { ...this.layout, regions, floating, hidden, floats };
    this.saveLayout();
  }

  setPanelFloatRect(id: string, rect: { x: number; y: number; w: number; h: number }) {
    const floats = { ...this.layout.floats, [id]: rect };
    this.layout = { ...this.layout, floats };
    this.saveLayout();
  }

  hidePanel(id: string) {
    const regions = { ...this.layout.regions };
    const floating = [...this.layout.floating];
    const hidden = [...this.layout.hidden];
    this.detach(id, regions, floating, hidden);
    if (!hidden.includes(id)) hidden.push(id);
    this.layout = { ...this.layout, regions, floating, hidden };
    this.saveLayout();
  }

  // Toggle a panel: hide if visible, else show in its last/default docked region.
  togglePanel(id: string, defaultZone: RegionId = 'right') {
    if (this.isPanelVisible(id)) this.hidePanel(id);
    else this.movePanel(id, this.layout.home[id] ?? defaultZone);
  }

  // Make panelId the active tab in leaf `nid`.
  setActiveTab(nid: string, panelId: string) {
    const region = (['left', 'right', 'bottom'] as RegionId[]).find(r => findNode(this.layout.regions[r], nid));
    if (!region) return;
    const root = cloneTree(this.layout.regions[region]);
    const leaf = findNode(root, nid);
    if (leaf && leaf.kind === 'tabs' && leaf.panels.includes(panelId)) {
      leaf.active = panelId;
      this.layout = { ...this.layout, regions: { ...this.layout.regions, [region]: root } };
      this.saveLayout();
    }
  }

  // Update a split node's child size fractions (from a splitter drag).
  setSplitSizes(nid: string, sizes: number[]) {
    const region = (['left', 'right', 'bottom'] as RegionId[]).find(r => findNode(this.layout.regions[r], nid));
    if (!region) return;
    const root = cloneTree(this.layout.regions[region]);
    const node = findNode(root, nid);
    if (node && node.kind === 'split') {
      node.sizes = normalizeSizes(sizes, node.children.length);
      this.layout = { ...this.layout, regions: { ...this.layout.regions, [region]: root } };
      this.saveLayout();
    }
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

  // Custom image brush heads loaded from the brush-heads folder (需求7). Each has
  // a name, dimensions, a coverage mask (0..255), and a data-URL thumbnail for
  // the dropdown preview. brushHeadId '' = procedural (round/square); otherwise
  // the selected head's name.
  brushHeads = $state<{ name: string; w: number; h: number; data: Uint8Array; thumb: string }[]>([]);
  brushHeadId = $state<string>('');
  // Registered by App: re-scan the brush-heads folder (Preferences "refresh").
  reloadBrushHeadsFn: (() => void) | null = null;
  get activeBrushStamp(): { data: Uint8Array; w: number; h: number } | null {
    if (!this.brushHeadId) return null;
    const h = this.brushHeads.find(b => b.name === this.brushHeadId);
    return h ? { data: h.data, w: h.w, h: h.h } : null;
  }

  // Pencil / brush head options (需求4, 需求6).
  brushType = $state<'round' | 'square'>('round');
  brushSpacing = $state(0);      // 0 = auto (hardness-derived); >0 = fraction override
  pencilShape = $state<'round' | 'square'>('round');

  // Brush dynamics / jitter. Wired into StrokeOptions via
  // Canvas.currentStrokeOptions and the brush_stroke command.
  // positionJitter is a RADIUS IN PIXELS; the rest are 0..1 (0 = off). Color
  // jitter is split into independent HSV channels applied to the foreground.
  brushPositionJitter = $state(0);   // px radius R
  brushSizeJitter = $state(0);       // 0..1 random size reduction
  brushSizePositionLink = $state(0); // 0..1 link size jitter to position offset
  brushAngleJitter = $state(0);
  brushHueJitter = $state(0);
  brushSaturationJitter = $state(0);
  brushBrightnessJitter = $state(0);
  brushOpacityJitter = $state(0);

  // Brush dynamics presets, persisted to 'capix.brushPresets'. A preset stores
  // the dynamics + size/hardness/spacing, but NOT the brush head (per user:
  // heads are chosen separately from dynamics). Applying a preset leaves the
  // current head untouched.
  brushPresets = $state<BrushPreset[]>([]);
  loadBrushPresets() {
    try {
      const raw = localStorage.getItem('capix.brushPresets');
      if (raw) this.brushPresets = JSON.parse(raw);
    } catch { /* ignore */ }
  }
  private saveBrushPresets() {
    try { localStorage.setItem('capix.brushPresets', JSON.stringify(this.brushPresets)); } catch { /* ignore */ }
  }
  // Snapshot the current dynamics into a named preset (head excluded).
  addBrushPreset(label: string) {
    const name = label.trim() || `笔触 ${this.brushPresets.length + 1}`;
    const preset: BrushPreset = {
      label: name,
      size: this.brushSize,
      hardness: this.brushHardness,
      spacing: this.brushSpacing,
      positionJitter: this.brushPositionJitter,
      sizeJitter: this.brushSizeJitter,
      sizePositionLink: this.brushSizePositionLink,
      angleJitter: this.brushAngleJitter,
      hueJitter: this.brushHueJitter,
      saturationJitter: this.brushSaturationJitter,
      brightnessJitter: this.brushBrightnessJitter,
      opacityJitter: this.brushOpacityJitter,
    };
    this.brushPresets = [...this.brushPresets, preset];
    this.saveBrushPresets();
  }
  removeBrushPreset(index: number) {
    this.brushPresets = this.brushPresets.filter((_, i) => i !== index);
    this.saveBrushPresets();
  }
  // Apply a preset's dynamics (does NOT change the selected brush head).
  applyBrushPreset(p: BrushPreset) {
    this.brushSize = p.size;
    this.brushHardness = p.hardness;
    this.brushSpacing = p.spacing;
    this.brushPositionJitter = p.positionJitter;
    this.brushSizeJitter = p.sizeJitter ?? 0;
    this.brushSizePositionLink = p.sizePositionLink ?? 0;
    this.brushAngleJitter = p.angleJitter;
    this.brushHueJitter = p.hueJitter;
    this.brushSaturationJitter = p.saturationJitter;
    this.brushBrightnessJitter = p.brightnessJitter;
    this.brushOpacityJitter = p.opacityJitter;
  }

  // Unsaved-changes flag. Set on every committed pixel edit and structural
  // change; cleared on replaceDocument and after a successful .capix save. The
  // menu's "open" flow reads it to prompt before discarding.
  // dirty is intentionally non-reactive — UI never binds to it directly.
  // It's only read by the file-save path to decide whether to prompt.
  dirty = false;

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
  // Resize the pending crop rect by editing W or H while keeping the top-left anchor.
  resizeCropFn: ((w: number | null, h: number | null) => void) | null = null;

  // Bézier curve tool: a path is being placed. App.svelte's Enter/Esc handler
  // confirms/cancels via these callbacks (需求9).
  hasBezierPending = $state(false);
  confirmBezierFn: (() => void) | null = null;
  cancelBezierFn: (() => void) | null = null;

  // Polygonal lasso: vertices are being placed by clicking. App.svelte's
  // Enter/Esc handler closes/cancels the polygon via these callbacks.
  hasPolyLassoPending = $state(false);
  confirmPolyLassoFn: (() => void) | null = null;
  cancelPolyLassoFn: (() => void) | null = null;

  // Ctrl+Shift curve stroke on the brush/pencil/eraser: a curved stroke path is
  // being adjusted. App.svelte's Enter/Esc handler confirms/cancels via these.
  hasCurvePending = $state(false);
  confirmCurveFn: (() => void) | null = null;
  cancelCurveFn: (() => void) | null = null;

  // Free transform (移动/缩放/旋转): while active, the active layer's pixels (or
  // the lifted selection) live in `_transformFloat` and are previewed on the GPU
  // via the affine built from `transformState`. App.svelte's Enter/Esc handler
  // bakes/cancels via these callbacks (same pattern as crop/bezier).
  transformState = $state<(TransformParams & {
    hasSelection: boolean;   // true = a selection was lifted; false = whole layer
    layerId: string;
    srcRect: { x: number; y: number; w: number; h: number }; // bbox the box wraps
  }) | null>(null);
  confirmTransformFn: (() => void) | null = null;
  cancelTransformFn: (() => void) | null = null;
  get hasTransformPending(): boolean { return this.transformState !== null; }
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

  // Bumped whenever any layer's pixels change (commits, merges, transforms,
  // pixelVersion is a plain (non-reactive) counter. LayerPanel polls it via
  // its own interval rather than subscribing — this keeps pixel commits from
  // triggering a Svelte reactive flush over the 8MB ImageData buffers.
  pixelVersion = 0;

  get selection(): SelectionMask | null { return this._selection; }
  // Reads selectionVersion so reactive consumers (e.g. menu enabled-state)
  // re-run when the mask changes — _selection itself is off the reactive graph.
  get hasSelection(): boolean { this.selectionVersion; return this._selection !== null; }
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

  // Apply a freshly-drawn selection mask, combining it with the current
  // selection per the given op (defaults to the shared `selectionMode`). This
  // is the single entry point every selection tool goes through so add/subtract
  // work uniformly. Passing 'new' is equivalent to setSelection.
  applySelection(mask: SelectionMask, op: SelectionOp = this.selectionMode) {
    this.setSelection(combineMasks(this._selection, mask, op));
  }

  selectAll() {
    this.setSelection(maskSelectAll(this.doc.width, this.doc.height));
  }

  // Load a layer's pixel coverage as the selection (Ctrl+click a layer, PS
  // style): the selection mask copies the layer's ALPHA channel, so opaque
  // pixels are fully selected and semi-transparent pixels are partially
  // selected. A fully-transparent layer yields no selection.
  selectLayerPixels(layerId: string = this.doc.activeLayerId ?? '') {
    const layer = this.doc.layers.find(l => l.id === layerId);
    if (!layer?.pixels) return;
    const w = this.doc.width, h = this.doc.height;
    const mask = { data: new Uint8Array(w * h), width: w, height: h };
    const src = layer.pixels.data;
    for (let i = 0; i < mask.data.length; i++) mask.data[i] = src[i * 4 + 3];
    this.setSelection(mask); // empty (all-transparent) collapses to null in setSelection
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

  // Delete (clear to transparent) the selected pixels on the active layer, or
  // the whole layer when nothing is selected. Undoable. Respects mask coverage
  // so feathered edges fade out proportionally. Bound to the Delete key.
  deleteSelection() {
    const layer = this.activeLayer;
    if (!layer || !layer.pixels || layer.locked) return;
    const mask = this.selectionData;
    this.recordPixelEdit('删除', () => {
      const d = layer.pixels!.data;
      if (mask) {
        // Reduce alpha by the selection coverage (full coverage → fully cleared).
        for (let i = 0; i < mask.length; i++) {
          if (mask[i] === 0) continue;
          const a = i * 4 + 3;
          d[a] = Math.round(d[a] * (1 - mask[i] / 255));
        }
      } else {
        // No selection → clear the entire layer.
        d.fill(0);
      }
      bridge.uploadLayer(layer.id, layer.pixels!);
    }, layer);
  }

  // Fill the selection (or the whole layer when nothing is selected) with the
  // foreground color at the foreground alpha. Undoable. Bound to Alt+Delete
  // (like Photoshop's "fill with foreground color"). Respects mask coverage.
  fillForeground() {
    const layer = this.activeLayer;
    if (!layer || !layer.pixels || layer.locked) return;
    const mask = this.selectionData;
    const color = hexToRgb(this.foregroundColor);
    const alpha = Math.round(this.foregroundAlpha * 255);
    this.recordPixelEdit('填充前景色', () => {
      solidFill(layer.pixels!, this.doc.width, this.doc.height, color, alpha, mask);
      bridge.uploadLayer(layer.id, layer.pixels!);
      // A styled layer's baked effects depend on its pixels — rebuild them.
      this.rebuildLayerEffects(layer.id);
    }, layer);
  }

  execute(cmd: Command) {
    this.history.execute(cmd, this.doc);
  }

  // Reassign doc reference so Svelte ($state.raw) detects the change and
  // re-renders components that read editor.doc. Call after any structural
  // change: layer add/remove/reorder, canvas resize, document replace.
  notifyDocChanged() {
    this.doc = { ...this.doc };
  }

  undo() { this.history.undo(this.doc); this.pixelVersion++; }
  redo() { this.history.redo(this.doc); this.pixelVersion++; }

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
    if (cmd) {
      untrack(() => {
        this.history.push(cmd);
        this.dirty = true;
        if (token) this.rebuildLayerEffects(token.layerId);
      });
      this.pixelVersion++;
    }
  }

  // One-shot helper for the command/scripted path: snapshot, run the mutation,
  // commit — so any pixel edit becomes undoable with a single wrapper. If the
  // mutation returns its dirty rect (shapes/curves/rasterizers already know it),
  // commit skips the O(w*h) full-buffer diff scan and uses the rect directly.
  recordPixelEdit(
    description: string,
    mutate: () => { minX: number; minY: number; maxX: number; maxY: number } | null | void,
    layer: Layer | null = this.activeLayer,
  ) {
    if (!layer) { mutate(); return; }
    const token = this.beginPixelEdit(layer);
    const dirty = mutate();
    if (token && dirty) token.dirtyHint = dirty;
    this.commitPixelEdit(token, description);
  }

  setActiveLayer(id: string) {
    this.doc.activeLayerId = id;
    this.notifyDocChanged();
  }

  // ---- Layer styles (投影/描边/外发光/颜色叠加) --------------------------
  // Ids of the synthetic effect textures for a layer (drawn behind / in front).
  fxBelowId(layerId: string) { return `${layerId}__fxbelow`; }
  fxAboveId(layerId: string) { return `${layerId}__fxabove`; }

  // Replace a layer's style and rebuild its baked effect textures. Passing null
  // clears the style (and frees its effect textures).
  setLayerStyle(layerId: string, style: LayerStyle | null) {
    const layer = this.doc.layers.find(l => l.id === layerId);
    if (!layer) return;
    layer.style = style;
    this.rebuildLayerEffects(layerId);
    this.dirty = true;
  }

  // Recompute a layer's effect textures from its pixels + style and push them to
  // the GPU under the synthetic fx texture ids. No-op (and frees textures) when
  // the layer has no active style. Called after style edits, pixel commits, and
  // structural changes that alter the layer's pixels.
  rebuildLayerEffects(layerId: string) {
    const layer = this.doc.layers.find(l => l.id === layerId);
    if (!layer) return;
    if (!hasActiveStyle(layer.style)) {
      if (layer._fxBelow || layer._fxAbove) {
        layer._fxBelow = null; layer._fxAbove = null;
        bridge.removeLayer(this.fxBelowId(layerId));
        bridge.removeLayer(this.fxAboveId(layerId));
      }
      return;
    }
    const { below, above } = buildEffectTextures(layer.pixels, layer.style);
    layer._fxBelow = below;
    layer._fxAbove = above;
    if (below) bridge.uploadLayer(this.fxBelowId(layerId), below);
    else bridge.removeLayer(this.fxBelowId(layerId));
    if (above) bridge.uploadLayer(this.fxAboveId(layerId), above);
    else bridge.removeLayer(this.fxAboveId(layerId));
  }

  // Rebuild effects for every layer that has a style — used after load / resize.
  rebuildAllLayerEffects() {
    for (const l of this.doc.layers) if (hasActiveStyle(l.style)) this.rebuildLayerEffects(l.id);
  }

  // Composite two layers (src over dst) into dst's pixel buffer using src's
  // blend mode. Both must be the same size (= document size). Respects
  // src.opacity.
  private _compositeSrcOverDst(dst: Layer, src: Layer) {
    if (!dst.pixels || !src.pixels) return;
    compositeBlendInto(dst.pixels.data, src.pixels.data, src.opacity, blendModeToInt(src.blendMode));
  }

  // Duplicate a layer in place: a full pixel copy inserted directly above the
  // original, carrying over opacity / blend mode / style / source cache, and
  // made active. Like PS's "Duplicate Layer". Structural (not undoable), matches
  // add/delete layer. Returns the new layer's id.
  duplicateLayer(id: string | null = this.doc.activeLayerId): string | null {
    const idx = this.doc.layers.findIndex(l => l.id === id);
    if (idx < 0) return null;
    const src = this.doc.layers[idx];
    const copy = createLayer(this.doc.width, this.doc.height, `${src.name} 拷贝`);
    if (src.pixels && copy.pixels) copy.pixels.data.set(src.pixels.data);
    copy.visible = src.visible;
    copy.locked = src.locked;
    copy.opacity = src.opacity;
    copy.blendMode = src.blendMode;
    // Deep-clone the style so editing one layer's style won't mutate the other.
    copy.style = src.style ? structuredClone(src.style) : null;
    if (src.source) copy.source = { ...src.source, data: src.source.data.slice() };
    this.doc.layers.splice(idx + 1, 0, copy);
    this.doc.activeLayerId = copy.id;
    bridge.uploadLayer(copy.id, copy.pixels!);
    this.rebuildLayerEffects(copy.id);
    this.dirty = true;
    this.notifyDocChanged();
    return copy.id;
  }

  // Merge active layer down onto the one below it.
  mergeDown() {
    const layers = this.doc.layers;
    const idx = layers.findIndex(l => l.id === this.doc.activeLayerId);
    if (idx <= 0) return; // nothing below, or not found
    const upper = layers[idx];
    const lower = layers[idx - 1];
    if (!upper.pixels || !lower.pixels) return;

    // Snapshot both layers so the merge is undoable as one step.
    const tokLower = this.beginPixelEdit(lower);
    this._compositeSrcOverDst(lower, upper);
    this.commitPixelEdit(tokLower, '向下合并');
    bridge.uploadLayer(lower.id, lower.pixels);

    // Remove the upper layer (not undoable structurally, matches PS behavior).
    layers.splice(idx, 1);
    bridge.removeLayer(upper.id);
    this.doc.activeLayerId = lower.id;
    this.dirty = true;
    this.notifyDocChanged();
  }

  // Merge all visible layers into one, keeping the bottom-most layer.
  mergeAll() {
    const layers = this.doc.layers;
    const visible = layers.filter(l => l.visible && l.pixels);
    if (visible.length <= 1) return;

    // Composite from bottom to top into a fresh buffer.
    const w = this.doc.width, h = this.doc.height;
    const merged = new ImageData(w, h);
    const out = merged.data;
    for (const layer of visible) {
      compositeBlendInto(out, layer.pixels!.data, layer.opacity, blendModeToInt(layer.blendMode));
    }

    // Write result into the bottom visible layer and remove the rest.
    const bottom = visible[0];
    const tokBottom = this.beginPixelEdit(bottom);
    bottom.pixels!.data.set(merged.data);
    this.commitPixelEdit(tokBottom, '合并全部图层');
    bridge.uploadLayer(bottom.id, bottom.pixels!);

    const keepIds = new Set(layers.filter(l => !l.visible || !l.pixels).map(l => l.id));
    keepIds.add(bottom.id);
    const toRemove = layers.filter(l => !keepIds.has(l.id));
    for (const l of toRemove) {
      layers.splice(layers.indexOf(l), 1);
      bridge.removeLayer(l.id);
    }
    this.doc.activeLayerId = bottom.id;
    this.dirty = true;
    this.notifyDocChanged();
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
    this.rebuildAllLayerEffects();
    this.pixelVersion++;
    this.resetView();
    this.notifyDocChanged();
    this.dirty = true;
  }

  // Replace the entire document (open image as new doc / open .capix). Frees the
  // old layers' GPU textures, resets history and selection, and rebuilds the
  // renderer. This is the single funnel for "start fresh with a new document".
  replaceDocument(newDoc: Document) {
    const oldIds = this.doc.layers.map(l => l.id);
    this.doc = newDoc;
    this.hasDocument = true;
    // Fresh document: forget prior save targets. Callers (openCapix /
    // openImageAsDocument) set currentPath / imagePath again afterwards.
    this.currentPath = null;
    this.imagePath = null;
    this.clearSelection();
    this.history.clear();
    this.rebuildAfterStructuralChange(oldIds);
    this.dirty = false;
  }

  // Close the current document, returning to the empty no-document state (需求4).
  // Frees GPU textures; the placeholder doc keeps consumers null-safe.
  closeDocument() {
    for (const layer of this.doc.layers) bridge.removeLayer(layer.id);
    this.doc = createDocument(1, 1);
    this.hasDocument = false;
    this.currentPath = null;
    this.clearSelection();
    this.history.clear();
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
      // Keep any off-canvas source cache in sync: its origin shifts opposite the
      // crop, then re-blit content that's now inside the (possibly larger) canvas
      // so an outward crop / canvas-grow reveals previously-clipped pixels (需求5).
      if (layer.source) {
        layer.source = { ...layer.source, x: layer.source.x - cx, y: layer.source.y - cy };
        reblitSource(layer.pixels, cw, ch, layer.source);
      }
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

  // Bounding box of all non-transparent pixels across the visible layers, in
  // document coordinates. Returns null when the canvas is fully transparent.
  contentBounds(): { x: number; y: number; w: number; h: number } | null {
    const W = this.doc.width, H = this.doc.height;
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (const layer of this.doc.layers) {
      if (!layer.visible || !layer.pixels) continue;
      const d = layer.pixels.data;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (d[(y * W + x) * 4 + 3] !== 0) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }

  // Trim the canvas to the tightest rectangle containing non-transparent pixels
  // (裁剪工具的"按内容裁切"). No-op if there's nothing to trim or the content
  // already fills the canvas.
  trimToContent(): { width: number; height: number } | null {
    const b = this.contentBounds();
    if (!b) return null;
    if (b.x === 0 && b.y === 0 && b.w === this.doc.width && b.h === this.doc.height) {
      return { width: this.doc.width, height: this.doc.height };
    }
    return this.resizeCanvasTo(b.x, b.y, b.w, b.h);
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

  // ---- Free transform (移动/缩放/旋转，可设中心点) -----------------------
  // The floating buffer being transformed (lifted selection or a copy of the
  // whole layer) and the undo snapshot taken at begin. The GPU texture id is
  // shared with Canvas.svelte (TRANSFORM_FLOAT_ID).
  static readonly TRANSFORM_FLOAT_ID = '__transform_float__';
  private _transformFloat: ImageData | null = null;
  private _transformToken: PixelEditToken | null = null;
  // The selection mask (if any) captured at begin, so commit can transform it too.
  private _transformMask: Uint8Array | null = null;

  // Enter free-transform on the active layer. With a selection, the selected
  // pixels are lifted into a float (the layer keeps the complement); without
  // one, the whole layer is floated and the layer body hidden during preview.
  // Returns false if there's nothing to transform.
  beginFreeTransform(): boolean {
    if (this.transformState) return true; // already transforming
    const layer = this.activeLayer;
    if (!layer?.pixels || layer.locked) return false;
    const w = this.doc.width, h = this.doc.height;
    const mask = this.selectionData;

    this._transformToken = this.beginPixelEdit(layer);
    if (!this._transformToken) return false;

    let srcRect: { x: number; y: number; w: number; h: number };
    if (mask) {
      // Lift the selection into a float; the layer keeps the complement.
      this._transformFloat = liftSelection(layer.pixels, w, h, mask);
      this._transformMask = new Uint8Array(mask); // snapshot for commit
      const bbox = this.maskBBoxOf(mask, w, h) ?? { minX: 0, minY: 0, maxX: w - 1, maxY: h - 1 };
      srcRect = { x: bbox.minX, y: bbox.minY, w: bbox.maxX - bbox.minX + 1, h: bbox.maxY - bbox.minY + 1 };
      // The vacated layer shows the hole immediately.
      bridge.uploadLayer(layer.id, layer.pixels);
    } else {
      // Whole-layer transform: float a copy, blank the layer body during preview.
      this._transformFloat = new ImageData(
        new Uint8ClampedArray(layer.pixels.data), w, h,
      );
      this._transformMask = null;
      srcRect = { x: 0, y: 0, w, h };
      // Blank the on-GPU layer so only the float (transformed) is visible.
      const blank = new ImageData(w, h);
      bridge.uploadLayer(layer.id, blank);
    }

    // Upload the float with LINEAR filtering for a smooth scaled/rotated preview.
    bridge.uploadLayer(EditorState.TRANSFORM_FLOAT_ID, this._transformFloat, true);

    this.transformState = {
      hasSelection: !!mask,
      layerId: layer.id,
      srcRect,
      tx: 0, ty: 0, scaleX: 1, scaleY: 1, angle: 0,
      pivotX: srcRect.x + srcRect.w / 2,
      pivotY: srcRect.y + srcRect.h / 2,
    };
    return true;
  }

  // Merge new affine params (from handle drags or the options-bar fields) and
  // trigger a re-render (Canvas rAF reads transformState to build the matrix).
  updateTransform(partial: Partial<TransformParams>) {
    if (!this.transformState) return;
    this.transformState = { ...this.transformState, ...partial };
  }

  // Scripted one-shot free transform (AI/HTTP path): begin, apply params, bake.
  // pivot defaults to the content center. Returns whether it ran.
  applyFreeTransform(params: Partial<TransformParams>): boolean {
    if (!this.beginFreeTransform()) return false;
    this.updateTransform(params);
    this.commitFreeTransform();
    return true;
  }

  // The forward affine (src→dst, doc space) of the current transform state.
  transformMatrix(): Affine | null {
    const s = this.transformState;
    if (!s) return null;
    return composeTransform(s);
  }

  // Bake the transform: CPU-resample the float through the affine, paste it onto
  // the (vacated/blanked) layer, transform the selection mask to match, and push
  // the edit onto the undo stack.
  commitFreeTransform() {
    const s = this.transformState;
    const layer = this.doc.layers.find(l => l.id === s?.layerId);
    if (!s || !layer?.pixels || !this._transformFloat) { this.cancelFreeTransform(); return; }
    const w = this.doc.width, h = this.doc.height;
    const fwd = composeTransform(s);

    const resampled = resampleAffine(this._transformFloat, w, h, fwd);
    if (s.hasSelection) {
      // Composite the transformed float over the vacated layer (straight over).
      this.compositeStraightOver(layer.pixels, resampled);
      if (this._transformMask) {
        this.setSelection({ data: transformMaskAffine(this._transformMask, w, h, fwd), width: w, height: h });
      }
    } else {
      // Whole-layer: the resampled float becomes the layer.
      layer.pixels.data.set(resampled.data);
    }

    bridge.uploadLayer(layer.id, layer.pixels);
    bridge.removeLayer(EditorState.TRANSFORM_FLOAT_ID);
    // Record undo over the whole canvas (a transform can touch anything).
    if (this._transformToken) {
      this._transformToken.dirtyHint = { minX: 0, minY: 0, maxX: w - 1, maxY: h - 1 };
      this.commitPixelEdit(this._transformToken, '自由变换');
    }
    this._transformFloat = null;
    this._transformToken = null;
    this._transformMask = null;
    this.transformState = null;
  }

  // Cancel: restore the layer from the begin snapshot, drop the float.
  cancelFreeTransform() {
    const s = this.transformState;
    const token = this._transformToken;
    if (s && token) {
      const layer = this.doc.layers.find(l => l.id === s.layerId);
      if (layer?.pixels) {
        layer.pixels.data.set(token.before);
        bridge.uploadLayer(layer.id, layer.pixels);
      }
    }
    bridge.removeLayer(EditorState.TRANSFORM_FLOAT_ID);
    this._transformFloat = null;
    this._transformToken = null;
    this._transformMask = null;
    this.transformState = null;
  }

  // Straight (non-premultiplied) source-over of `src` onto `dst`, both
  // document-sized. Used to composite the transformed float back onto the layer.
  private compositeStraightOver(dst: ImageData, src: ImageData) {
    const d = dst.data, s = src.data;
    for (let i = 0; i < d.length; i += 4) {
      const sa = s[i + 3] / 255;
      if (sa <= 0) continue;
      const da = d[i + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) { d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0; continue; }
      const inv = 1 / outA;
      d[i] = Math.round((s[i] * sa + d[i] * da * (1 - sa)) * inv);
      d[i + 1] = Math.round((s[i + 1] * sa + d[i + 1] * da * (1 - sa)) * inv);
      d[i + 2] = Math.round((s[i + 2] * sa + d[i + 2] * da * (1 - sa)) * inv);
      d[i + 3] = Math.round(outA * 255);
    }
  }

  // Bounding box of a selection mask (>=1 coverage). Null if empty.
  private maskBBoxOf(mask: Uint8Array, w: number, h: number) {
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (mask[y * w + x] > 0) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    return { minX, minY, maxX, maxY };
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
