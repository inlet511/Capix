import { editor } from '../stores/editor.svelte';

/**
 * Central keyboard-shortcut registry (需求1).
 *
 * Each bindable action has a stable id, a display label, and a run() callback.
 * The actual key assigned to each action lives in `editor.keybindings`
 * (actionId → key-combo string), which is user-editable via KeybindingsDialog
 * and persisted to localStorage. App.svelte normalizes a KeyboardEvent to a
 * combo string and looks up the matching action here — no hard-coded keys.
 *
 * Combo string format: lowercase, modifiers first in the order
 * ctrl+alt+shift+<key>, e.g. "v", "`", "ctrl+z", "ctrl+shift+i".
 */

export interface KeyAction {
  id: string;
  label: string;
  category: string;
  defaultKey: string;
  run: () => void;
}

function tool(id: string, label: string, key: string): KeyAction {
  return {
    id: `tool.${id}`, label, category: '工具', defaultKey: key,
    run: () => { editor.activeTool = id; },
  };
}

export const ACTIONS: KeyAction[] = [
  tool('move', '移动', 'v'),
  tool('marquee', '选框', 'm'),
  tool('lasso', '套索', 'l'),
  tool('wand', '魔棒', 'w'),
  tool('crop', '裁剪', 'c'),
  tool('eyedropper', '吸管', 'i'),
  tool('brush', '画笔', 'b'),
  tool('pencil', '铅笔', 'n'),
  tool('eraser', '橡皮擦', 'e'),
  tool('bucket', '油漆桶', 'g'),
  tool('shape', '形状', 'u'),
  tool('curve', '曲线', 'p'),
  tool('text', '文字', 't'),
  tool('zoom', '缩放', 'z'),
  { id: 'edit.undo', label: '撤销', category: '编辑', defaultKey: 'ctrl+z',
    run: () => editor.undo() },
  { id: 'edit.redo', label: '重做', category: '编辑', defaultKey: 'ctrl+shift+z',
    run: () => editor.redo() },
  { id: 'select.all', label: '全选', category: '选择', defaultKey: 'ctrl+a',
    run: () => editor.selectAll() },
  { id: 'select.deselect', label: '取消选区', category: '选择', defaultKey: 'ctrl+d',
    run: () => editor.clearSelection() },
  { id: 'select.invert', label: '反选', category: '选择', defaultKey: 'ctrl+shift+i',
    run: () => editor.invertSelection() },
  { id: 'edit.fillForeground', label: '填充前景色', category: '编辑', defaultKey: 'alt+delete',
    run: () => editor.fillForeground() },
  { id: 'edit.freeTransform', label: '自由变换', category: '编辑', defaultKey: 'ctrl+t',
    run: () => editor.beginFreeTransform() },
  { id: 'view.console', label: '命令控制台', category: '视图', defaultKey: '`',
    run: () => editor.toggleConsole() },
];

export const ACTION_MAP = new Map(ACTIONS.map(a => [a.id, a]));

// Default actionId → key map (a fresh copy each call so callers can mutate it).
export function defaultKeybindings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of ACTIONS) out[a.id] = a.defaultKey;
  return out;
}

// Normalize a KeyboardEvent to a combo string. Returns '' for pure modifiers.
export function eventToCombo(e: KeyboardEvent): string {
  const k = e.key;
  if (k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta') return '';
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  // Named keys keep their name lowercased; single chars lowercased.
  let key = k.length === 1 ? k.toLowerCase() : k.toLowerCase();
  parts.push(key);
  return parts.join('+');
}

// Human-readable combo for display (e.g. "Ctrl+Shift+I").
export function comboLabel(combo: string): string {
  if (!combo) return '—';
  return combo.split('+').map(p => {
    if (p === 'ctrl') return 'Ctrl';
    if (p === 'alt') return 'Alt';
    if (p === 'shift') return 'Shift';
    if (p === '`') return '`';
    return p.length === 1 ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1);
  }).join('+');
}
