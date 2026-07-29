<script lang="ts">
  import type { Snippet } from 'svelte';
  import { editor } from '../stores/editor.svelte';

  interface Props {
    id: string;
    title: string;
    dragging?: boolean;   // true while this floating panel is being dragged
    children: Snippet;
  }

  let { id, title, dragging = false, children }: Props = $props();

  const float = $derived(editor.floatRect(id));

  const MIN = 160;

  // ---- Title-bar drag ----------------------------------------------------
  // On pointerdown we just flag "this panel is being dragged" in the store; the
  // App owns document-level pointermove/up listeners and drives both the
  // floating-move and the dock-drop. Centralizing the move/up there avoids the
  // per-panel listener attach/detach that proved flaky in WebView2.
  function onTitleDown(e: PointerEvent) {
    if ((e.target as HTMLElement).closest('.tb-btn')) return;
    e.preventDefault();
    e.stopPropagation();
    editor.dragStartX = e.clientX;
    editor.dragStartY = e.clientY;
    editor.dragPanelId = id;
    editor.dropTarget = null;
    editor.dropRect = null;
  }

  // ---- Floating resize (bottom-right corner) ----------------------------
  let resizingFloat = false;
  function startFloatResize(e: PointerEvent) {
    resizingFloat = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    e.stopPropagation();
  }
  function moveFloatResize(e: PointerEvent) {
    if (!resizingFloat) return;
    editor.setPanelFloatRect(id, {
      ...float,
      w: Math.max(MIN, e.clientX - float.x),
      h: Math.max(120, e.clientY - float.y),
    });
  }
  function endFloatResize(e: PointerEvent) {
    resizingFloat = false;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
  }

  // ⧉ button: dock this floating panel back to its last/right region.
  function dockBack() { editor.movePanel(id, editor.layout.home[id] ?? 'right'); }
  function closePanel() { editor.hidePanel(id); }
</script>

<!-- Floating panels only. Docked panels are rendered by DockNode's tab groups.
     While dragging, disable pointer-events so elementFromPoint hit-tests the
     dock targets underneath rather than this panel itself. -->
<div class="panel-frame floating" class:dragging
     style="left:{float.x}px; top:{float.y}px; width:{float.w}px; height:{float.h}px;">
  <div class="titlebar" role="toolbar" tabindex="-1" onpointerdown={onTitleDown}>
    <span class="title">{title}</span>
    <div class="tb-actions">
      <button class="tb-btn" title="停靠回去" onclick={dockBack}>⧉</button>
      <button class="tb-btn" title="关闭" onclick={closePanel}>✕</button>
    </div>
  </div>
  <div class="body">{@render children()}</div>
  <div class="resize-corner" role="separator" aria-label="调整面板大小"
       onpointerdown={startFloatResize} onpointermove={moveFloatResize} onpointerup={endFloatResize}></div>
</div>

<style>
  .panel-frame {
    background: var(--bg-panel);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .floating {
    position: fixed;
    z-index: 200;
    border: 1px solid var(--border);
    border-radius: 6px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.5);
    overflow: hidden;
  }
  /* Let drop hit-testing see through the panel being dragged. */
  .floating.dragging { pointer-events: none; opacity: 0.85; }

  .titlebar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 26px;
    padding: 0 6px 0 10px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border);
    flex: 0 0 auto;
    cursor: move;
    user-select: none;
    touch-action: none;
  }
  .title { font-weight: 600; font-size: 12px; color: var(--text-primary); }
  .tb-actions { display: flex; gap: 2px; }
  .tb-btn {
    background: none; border: none; color: var(--text-secondary);
    cursor: pointer; font-size: 12px; padding: 2px 6px; border-radius: 3px;
  }
  .tb-btn:hover { background: var(--bg-tertiary); color: var(--text-primary); }
  .body { flex: 1; min-height: 0; overflow: auto; }
  .resize-corner {
    position: absolute; right: 0; bottom: 0;
    width: 14px; height: 14px; cursor: nwse-resize;
    background:
      linear-gradient(135deg, transparent 50%, var(--border) 50%, var(--border) 60%,
      transparent 60%, transparent 70%, var(--border) 70%, var(--border) 80%, transparent 80%);
  }
</style>
