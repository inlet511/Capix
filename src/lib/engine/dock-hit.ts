/**
 * Drop-target hit testing for panel drag-and-drop.
 *
 * Strategy:
 *   - Cursor over a tab-strip (data-nid + within TAB_STRIP_HIT px from top)
 *     → 'tab' merge, regardless of position along the strip.
 *   - Cursor over the body of a leaf (data-nid, below the strip) → edge split,
 *     using the dominant-axis rule to pick left/right/top/bottom.
 *   - Cursor over an empty region wrapper → 'region-empty'.
 *   - Cursor over a non-empty region wrapper → 'region-edge' split.
 *   - Anywhere else → floating.
 */

import type { DropTarget, RegionId, Edge } from './layout';

export interface DropHit {
  target: DropTarget;
  rect: { x: number; y: number; w: number; h: number } | null;
}

// Pixel height from the top of a leaf within which the cursor is treated as
// "over the tab-strip" → tab-merge drop. Intentionally larger than the actual
// 26px strip to give a comfortable target.
const TAB_STRIP_HIT = 40;

// Below the tab strip, this fraction of the remaining leaf height / width is
// treated as the split-edge zone. Anything outside → center tab zone.
// NOTE: We still keep a center zone for the body area so that dragging onto
// the middle of a panel body also merges (avoids accidental splits).
const EDGE_FRAC = 0.25;

function edgeHalf(r: DOMRect, edge: Edge): { x: number; y: number; w: number; h: number } {
  switch (edge) {
    case 'left':   return { x: r.left,               y: r.top,                w: r.width / 2,  h: r.height };
    case 'right':  return { x: r.left + r.width / 2, y: r.top,                w: r.width / 2,  h: r.height };
    case 'top':    return { x: r.left,               y: r.top,                w: r.width,       h: r.height / 2 };
    case 'bottom': return { x: r.left,               y: r.top + r.height / 2, w: r.width,       h: r.height / 2 };
  }
}

export function computeDropTarget(x: number, y: number): DropHit {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;

  // 1) Over a tab-group leaf (data-nid).
  const leafEl = el?.closest('[data-nid]') as HTMLElement | null;
  if (leafEl) {
    const nid    = leafEl.dataset.nid!;
    const region = leafEl.dataset.region as RegionId;
    const r      = leafEl.getBoundingClientRect();

    // Cursor within TAB_STRIP_HIT px of the leaf top → merge into tab group.
    if (y - r.top <= TAB_STRIP_HIT) {
      return {
        target: { kind: 'tab', region, nid },
        rect:   { x: r.left, y: r.top, w: r.width, h: r.height },
      };
    }

    // Cursor in the body of the leaf: use normalized position to pick an edge,
    // but keep a generous center zone that also tab-merges.
    const u = (x - r.left) / r.width;
    const v = (y - r.top)  / r.height;
    const inEdgeH = u < EDGE_FRAC || u > 1 - EDGE_FRAC;
    const inEdgeV = v < EDGE_FRAC || v > 1 - EDGE_FRAC;

    if (!inEdgeH && !inEdgeV) {
      // Center of the body → tab-merge as well.
      return {
        target: { kind: 'tab', region, nid },
        rect:   { x: r.left, y: r.top, w: r.width, h: r.height },
      };
    }

    // Edge zone: dominant axis decides the edge.
    const distU = Math.min(u, 1 - u);
    const distV = Math.min(v, 1 - v);
    const edge: Edge = distU < distV ? (u < 0.5 ? 'left' : 'right') : (v < 0.5 ? 'top' : 'bottom');
    return { target: { kind: 'split', region, nid, edge }, rect: edgeHalf(r, edge) };
  }

  // 2) Over a region wrapper (possibly empty).
  const regionEl = el?.closest('[data-region-root]') as HTMLElement | null;
  if (regionEl) {
    const region = regionEl.dataset.region as RegionId;
    const empty  = regionEl.dataset.empty === 'true';
    const r      = regionEl.getBoundingClientRect();
    if (empty) {
      return { target: { kind: 'region-empty', region }, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
    }
    const u = (x - r.left) / r.width;
    const v = (y - r.top)  / r.height;
    const distU = Math.min(u, 1 - u);
    const distV = Math.min(v, 1 - v);
    const edge: Edge = distU < distV ? (u < 0.5 ? 'left' : 'right') : (v < 0.5 ? 'top' : 'bottom');
    return { target: { kind: 'region-edge', region, edge }, rect: edgeHalf(r, edge) };
  }

  // 3) Anywhere else → floating.
  return { target: { kind: 'float' }, rect: null };
}
