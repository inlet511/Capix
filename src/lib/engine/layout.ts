/**
 * Panel docking layout model — nested split tree + tab groups.
 *
 * Each docked region (left / right / bottom) holds a tree of DockNodes. A tree
 * is either a TabGroupNode leaf (one or more panels shown as tabs) or a
 * SplitNode (children laid out row/col with adjustable size fractions). This
 * lets panels tab together (drop on center) or split in any direction (drop on
 * an edge), with draggable splitters between siblings.
 *
 * Every panel id lives in exactly one place: inside some region tree's
 * TabGroupNode.panels, OR in floating[], OR in hidden[]. Mutators (in the
 * editor store) preserve that invariant. The whole LayoutState is one object
 * persisted to localStorage so the arrangement survives reloads; mergeLayout
 * keeps it forward-compatible when the panel set changes.
 */

export type DockZone = 'left' | 'right' | 'bottom' | 'floating' | 'hidden';
export type RegionId = 'left' | 'right' | 'bottom';
export type SplitDir = 'row' | 'col'; // row = children left→right; col = top→bottom
export type Edge = 'top' | 'bottom' | 'left' | 'right';

export interface FloatRect { x: number; y: number; w: number; h: number }

export interface TabGroupNode {
  kind: 'tabs';
  nid: string;         // stable node id: {#each} keying + DOM→leaf hit-test
  panels: string[];    // panel ids in tab order (>= 1 when persisted)
  active: string;      // shown panel id (must be in panels)
}

export interface SplitNode {
  kind: 'split';
  nid: string;
  dir: SplitDir;
  children: DockNode[]; // length >= 2 after normalization
  sizes: number[];      // same length as children; fractions summing to ~1
}

export type DockNode = TabGroupNode | SplitNode;

// Where a dragged panel will land, resolved from the pointer by computeDropTarget.
export type DropTarget =
  | { kind: 'region-empty'; region: RegionId }
  | { kind: 'tab'; region: RegionId; nid: string }
  | { kind: 'split'; region: RegionId; nid: string; edge: Edge }
  | { kind: 'region-edge'; region: RegionId; edge: Edge }
  | { kind: 'float' };

export interface LayoutState {
  version: 2;
  regions: Record<RegionId, DockNode | null>; // null = empty region, renders nothing
  leftWidth: number;
  rightWidth: number;
  bottomHeight: number;
  floating: string[];                    // panel ids currently floating
  hidden: string[];                      // panel ids currently hidden
  floats: Record<string, FloatRect>;     // per-panel float rect (always present)
  home: Record<string, RegionId>;        // last docked region (for un-hide/un-float)
}

// The panels that exist, with their display titles. New panels added here get
// merged into a saved layout on load (see mergeLayout).
export const PANEL_IDS = ['color', 'layers', 'brushes', 'console'] as const;
export type PanelId = (typeof PANEL_IDS)[number];

export const PANEL_TITLES: Record<string, string> = {
  color: '颜色',
  layers: '图层',
  brushes: '笔触',
  console: '命令控制台',
};

// ---- Node id minting ----------------------------------------------------
// Monotonic counter, reseeded above the max nid seen in a loaded layout so
// freshly-minted ids never collide with persisted ones.
let nidCounter = 0;
export function nextNid(): string {
  nidCounter += 1;
  return `n${nidCounter}`;
}
function seedNidCounter(root: DockNode | null) {
  const visit = (node: DockNode | null) => {
    if (!node) return;
    const n = Number(node.nid.replace(/^n/, ''));
    if (Number.isFinite(n) && n > nidCounter) nidCounter = n;
    if (node.kind === 'split') node.children.forEach(visit);
  };
  visit(root);
}

// ---- Tree helpers -------------------------------------------------------

export function cloneTree(root: DockNode | null): DockNode | null {
  if (!root) return null;
  if (root.kind === 'tabs') {
    return { kind: 'tabs', nid: root.nid, panels: [...root.panels], active: root.active };
  }
  return {
    kind: 'split',
    nid: root.nid,
    dir: root.dir,
    children: root.children.map(c => cloneTree(c)!),
    sizes: [...root.sizes],
  };
}

// All panel ids referenced in a tree, in tab order, depth-first.
export function collectPanelIds(root: DockNode | null): string[] {
  if (!root) return [];
  if (root.kind === 'tabs') return [...root.panels];
  return root.children.flatMap(collectPanelIds);
}

// Locate the tab-group leaf that holds panelId, plus its parent split (for
// removal/collapse). parent === null means leaf is the region root.
export function findLeafOf(
  root: DockNode | null,
  panelId: string,
): { leaf: TabGroupNode; parent: SplitNode | null; index: number } | null {
  const walk = (
    node: DockNode,
    parent: SplitNode | null,
    index: number,
  ): { leaf: TabGroupNode; parent: SplitNode | null; index: number } | null => {
    if (node.kind === 'tabs') {
      return node.panels.includes(panelId) ? { leaf: node, parent, index } : null;
    }
    for (let i = 0; i < node.children.length; i++) {
      const hit = walk(node.children[i], node, i);
      if (hit) return hit;
    }
    return null;
  };
  if (!root) return null;
  return walk(root, null, 0);
}

// The nid of the first tab-group leaf, depth-first (for plain "dock here").
export function firstLeafNid(root: DockNode | null): string {
  if (!root) return '';
  if (root.kind === 'tabs') return root.nid;
  return firstLeafNid(root.children[0]);
}

// Find any node by its nid.
export function findNode(root: DockNode | null, nid: string): DockNode | null {
  if (!root) return null;
  if (root.nid === nid) return root;
  if (root.kind === 'split') {
    for (const c of root.children) {
      const hit = findNode(c, nid);
      if (hit) return hit;
    }
  }
  return null;
}

// Coerce a sizes array to length n, clamp each to >= MIN, renormalize to sum 1.
const MIN_FRACTION = 0.05;
export function normalizeSizes(sizes: number[], n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(sizes[i] != null && sizes[i] > 0 ? sizes[i] : 1 / n);
  for (let i = 0; i < n; i++) out[i] = Math.max(MIN_FRACTION, out[i]);
  const sum = out.reduce((a, b) => a + b, 0);
  return out.map(s => s / sum);
}

// Remove panelId from a tree, collapsing empty leaves and single-child splits.
// Returns the new (possibly null) root. Pure: caller passes a clone.
export function removePanelFromTree(root: DockNode | null, panelId: string): DockNode | null {
  if (!root) return null;
  if (root.kind === 'tabs') {
    if (!root.panels.includes(panelId)) return root;
    const panels = root.panels.filter(p => p !== panelId);
    if (panels.length === 0) return null; // leaf emptied → caller collapses
    if (root.active === panelId) root.active = panels[Math.max(0, root.panels.indexOf(panelId) - 1)] ?? panels[0];
    root.panels = panels;
    return root;
  }
  // Split: recurse into children, drop any that collapsed to null.
  const kept: DockNode[] = [];
  const keptSizes: number[] = [];
  root.children.forEach((child, i) => {
    const nc = removePanelFromTree(child, panelId);
    if (nc) { kept.push(nc); keptSizes.push(root.sizes[i]); }
  });
  if (kept.length === 0) return null;
  if (kept.length === 1) {
    // Single child left → collapse this split, flattening it into its parent.
    return kept[0];
  }
  root.children = kept;
  root.sizes = normalizeSizes(keptSizes, kept.length);
  // Flatten a nested split that shares this split's direction (keeps tree shallow).
  return flattenSameDir(root);
}

// If any child is a split with the same dir, splice its children in place so we
// don't accumulate redundant nesting (matches Photoshop's flat-ish layouts).
function flattenSameDir(split: SplitNode): SplitNode {
  const children: DockNode[] = [];
  const sizes: number[] = [];
  split.children.forEach((c, i) => {
    if (c.kind === 'split' && c.dir === split.dir) {
      c.children.forEach((gc, j) => { children.push(gc); sizes.push(split.sizes[i] * c.sizes[j]); });
    } else {
      children.push(c); sizes.push(split.sizes[i]);
    }
  });
  split.children = children;
  split.sizes = normalizeSizes(sizes, children.length);
  return split;
}

// ---- Defaults + merge ---------------------------------------------------

function defaultFloats(): Record<string, FloatRect> {
  return {
    color: { x: 200, y: 100, w: 220, h: 300 },
    layers: { x: 120, y: 80, w: 260, h: 360 },
    brushes: { x: 180, y: 90, w: 240, h: 320 },
    console: { x: 160, y: 120, w: 640, h: 260 },
  };
}
function defaultHome(): Record<string, RegionId> {
  return { color: 'right', layers: 'right', brushes: 'right', console: 'bottom' };
}

export function defaultLayout(): LayoutState {
  return {
    version: 2,
    regions: {
      left: null,
      right: { kind: 'tabs', nid: nextNid(), panels: ['layers', 'color', 'brushes'], active: 'layers' },
      bottom: null,
    },
    leftWidth: 220,
    rightWidth: 260,
    bottomHeight: 240,
    floating: [],
    hidden: ['console'],
    floats: defaultFloats(),
    home: defaultHome(),
  };
}

// Validate a tab-group's invariants: prune dangling ids, fix active, drop empty.
function sanitizeTree(root: DockNode | null, valid: Set<string>): DockNode | null {
  if (!root) return null;
  if (root.kind === 'tabs') {
    const panels = root.panels.filter(p => valid.has(p));
    if (panels.length === 0) return null;
    const active = panels.includes(root.active) ? root.active : panels[0];
    return { kind: 'tabs', nid: root.nid || nextNid(), panels, active };
  }
  const kept: DockNode[] = [];
  const keptSizes: number[] = [];
  root.children.forEach((c, i) => {
    const nc = sanitizeTree(c, valid);
    if (nc) { kept.push(nc); keptSizes.push(root.sizes?.[i] ?? 1); }
  });
  if (kept.length === 0) return null;
  if (kept.length === 1) return kept[0];
  return flattenSameDir({ kind: 'split', nid: root.nid || nextNid(), dir: root.dir, children: kept, sizes: normalizeSizes(keptSizes, kept.length) });
}

// Merge a saved (possibly older) layout over the defaults so newly-added panels
// still appear and removed ones are pruned. v1 layouts are incompatible with
// the tree model, so a version mismatch triggers a one-time reset to default.
export function mergeLayout(saved: Partial<LayoutState> | null): LayoutState {
  const base = defaultLayout();
  if (!saved || saved.version !== 2 || !saved.regions) return base;

  const valid = new Set<string>(PANEL_IDS);
  const regions: Record<RegionId, DockNode | null> = {
    left: sanitizeTree(saved.regions.left ?? null, valid),
    right: sanitizeTree(saved.regions.right ?? null, valid),
    bottom: sanitizeTree(saved.regions.bottom ?? null, valid),
  };
  seedNidCounter(regions.left); seedNidCounter(regions.right); seedNidCounter(regions.bottom);

  const floating = (saved.floating ?? []).filter(id => valid.has(id));
  const hidden = (saved.hidden ?? []).filter(id => valid.has(id));

  // Any known panel referenced nowhere → reveal in hidden (least disruptive).
  const seen = new Set<string>([
    ...collectPanelIds(regions.left), ...collectPanelIds(regions.right), ...collectPanelIds(regions.bottom),
    ...floating, ...hidden,
  ]);
  for (const id of PANEL_IDS) if (!seen.has(id)) hidden.push(id);

  const floats = { ...base.floats, ...(saved.floats ?? {}) };
  const home = { ...base.home, ...(saved.home ?? {}) };

  return {
    version: 2,
    regions,
    leftWidth: saved.leftWidth ?? base.leftWidth,
    rightWidth: saved.rightWidth ?? base.rightWidth,
    bottomHeight: saved.bottomHeight ?? base.bottomHeight,
    floating,
    hidden,
    floats,
    home,
  };
}

// Dev-only invariant check: returns a list of problems (empty = healthy).
// Splits have >=2 children with matching sizes summing to ~1; every panel id
// appears exactly once across all regions/floating/hidden.
export function validateLayout(l: LayoutState): string[] {
  const errs: string[] = [];
  const counts = new Map<string, number>();
  const bump = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);

  const walk = (node: DockNode | null) => {
    if (!node) return;
    if (node.kind === 'tabs') {
      if (node.panels.length === 0) errs.push(`empty tab-group ${node.nid}`);
      if (!node.panels.includes(node.active)) errs.push(`bad active in ${node.nid}`);
      node.panels.forEach(bump);
    } else {
      if (node.children.length < 2) errs.push(`split ${node.nid} has <2 children`);
      if (node.sizes.length !== node.children.length) errs.push(`split ${node.nid} sizes/children mismatch`);
      const sum = node.sizes.reduce((a, b) => a + b, 0);
      if (Math.abs(sum - 1) > 0.01) errs.push(`split ${node.nid} sizes sum ${sum.toFixed(3)}`);
      node.children.forEach(walk);
    }
  };
  walk(l.regions.left); walk(l.regions.right); walk(l.regions.bottom);
  l.floating.forEach(bump); l.hidden.forEach(bump);

  for (const id of PANEL_IDS) {
    const c = counts.get(id) ?? 0;
    if (c !== 1) errs.push(`panel ${id} appears ${c} times`);
  }
  return errs;
}
