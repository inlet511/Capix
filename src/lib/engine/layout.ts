/**
 * Panel docking layout model.
 *
 * Every dockable panel (color / layers / console) has one PanelState telling
 * which zone it lives in (left/right/bottom docked, floating, or hidden), its
 * order within a docked zone, and its floating rect. The whole LayoutState is
 * one object persisted to localStorage so the user's arrangement survives
 * reloads. The store (editor) owns a $state<LayoutState> and mutates it through
 * movePanel/showPanel/etc.; App.svelte renders panels by reading it.
 */

export type DockZone = 'left' | 'right' | 'bottom' | 'floating' | 'hidden';

export interface FloatRect { x: number; y: number; w: number; h: number }

export interface PanelState {
  id: string;
  zone: DockZone;
  order: number;            // vertical order within a docked zone
  float: FloatRect;         // used when zone === 'floating'
}

export interface LayoutState {
  panels: Record<string, PanelState>;
  leftWidth: number;
  rightWidth: number;
  bottomHeight: number;
}

// The panels that exist, with their display titles. New panels added here get
// merged into a saved layout on load (see mergeLayout).
export const PANEL_IDS = ['color', 'layers', 'console'] as const;
export type PanelId = (typeof PANEL_IDS)[number];

export const PANEL_TITLES: Record<string, string> = {
  color: '颜色',
  layers: '图层',
  console: '命令控制台',
};

export function defaultLayout(): LayoutState {
  return {
    panels: {
      color:   { id: 'color',   zone: 'right',  order: 0, float: { x: 200, y: 100, w: 220, h: 300 } },
      layers:  { id: 'layers',  zone: 'right',  order: 1, float: { x: 120, y: 80,  w: 260, h: 360 } },
      console: { id: 'console', zone: 'hidden', order: 0, float: { x: 160, y: 120, w: 640, h: 260 } },
    },
    leftWidth: 220,
    rightWidth: 260,
    bottomHeight: 240,
  };
}

// Merge a saved (possibly older) layout over the defaults so newly-added panels
// still appear and missing fields are filled.
export function mergeLayout(saved: Partial<LayoutState> | null): LayoutState {
  const base = defaultLayout();
  if (!saved) return base;
  const out: LayoutState = {
    leftWidth: saved.leftWidth ?? base.leftWidth,
    rightWidth: saved.rightWidth ?? base.rightWidth,
    bottomHeight: saved.bottomHeight ?? base.bottomHeight,
    panels: { ...base.panels },
  };
  if (saved.panels) {
    for (const id of PANEL_IDS) {
      const s = saved.panels[id];
      if (s) out.panels[id] = { ...base.panels[id], ...s, id };
    }
  }
  return out;
}
