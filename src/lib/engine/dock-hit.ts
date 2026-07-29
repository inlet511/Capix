/**
 * Drop-target hit testing for panel drag-and-drop.
 *
 * Given a screen point, decide where a dragged panel would land by inspecting
 * the actual rendered DOM (data-nid tab-group leaves and data-region-root
 * regions) rather than coarse screen bands. Dropping on a leaf's center merges
 * into its tab-group; dropping on a leaf edge splits in that direction; over an
 * empty region docks; elsewhere floats. Also returns the preview rect the
 * overlay highlights.
 */

import type { DropTarget, RegionId, Edge } from './layout';

export interface DropHit {
  target: DropTarget;
  rect: { x: number; y: number; w: number; h: number } | null;
}

// Fraction of a leaf's width/height that counts as the center (tab) zone.
const CENTER_LO = 0.25;
const CENTER_HI = 0.75;

function edgeHalf(r: DOMRect, edge: Edge): { x: number; y: number; w: number; h: number } {
  switch (edge) {
    case 'left': return { x: r.left, y: r.top, w: r.width / 2, h: r.height };
    case 'right': return { x: r.left + r.width / 2, y: r.top, w: r.width / 2, h: r.height };
    case 'top': return { x: r.left, y: r.top, w: r.width, h: r.height / 2 };
    case 'bottom': return { x: r.left, y: r.top + r.height / 2, w: r.width, h: r.height / 2 };
  }
}

export function computeDropTarget(x: number, y: number): DropHit {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;

  // 1) Over a tab-group leaf → center = tab, edge = split.
  const leafEl = el?.closest('[data-nid]') as HTMLElement | null;
  if (leafEl) {
    const nid = leafEl.dataset.nid!;
    const region = leafEl.dataset.region as RegionId;
    const r = leafEl.getBoundingClientRect();
    const u = (x - r.left) / r.width;
    const v = (y - r.top) / r.height;
    if (u >= CENTER_LO && u <= CENTER_HI && v >= CENTER_LO && v <= CENTER_HI) {
      return { target: { kind: 'tab', region, nid }, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
    }
    // Dominant axis decides the edge (corners resolve to the nearer side).
    const distU = Math.min(u, 1 - u);
    const distV = Math.min(v, 1 - v);
    const edge: Edge = distU < distV ? (u < 0.5 ? 'left' : 'right') : (v < 0.5 ? 'top' : 'bottom');
    return { target: { kind: 'split', region, nid, edge }, rect: edgeHalf(r, edge) };
  }

  // 2) Over a region wrapper (possibly empty) → dock to it.
  const regionEl = el?.closest('[data-region-root]') as HTMLElement | null;
  if (regionEl) {
    const region = regionEl.dataset.region as RegionId;
    const empty = regionEl.dataset.empty === 'true';
    const r = regionEl.getBoundingClientRect();
    if (empty) {
      return { target: { kind: 'region-empty', region }, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
    }
    const u = (x - r.left) / r.width;
    const v = (y - r.top) / r.height;
    const distU = Math.min(u, 1 - u);
    const distV = Math.min(v, 1 - v);
    const edge: Edge = distU < distV ? (u < 0.5 ? 'left' : 'right') : (v < 0.5 ? 'top' : 'bottom');
    return { target: { kind: 'region-edge', region, edge }, rect: edgeHalf(r, edge) };
  }

  // 3) Anywhere else → floating (no highlight).
  return { target: { kind: 'float' }, rect: null };
}
