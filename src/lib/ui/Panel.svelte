<script lang="ts">
  import type { Snippet } from 'svelte';

  interface FloatState { floating: boolean; x: number; y: number; w: number; h: number }

  interface Props {
    title: string;
    dockEdge: 'right' | 'bottom';      // which screen edge the panel docks to
    dockedSize: number;                 // width (right) or height (bottom) when docked
    float: FloatState;                  // floating position/size + flag
    onToggleFloat: () => void;
    onClose?: () => void;
    children: Snippet;
  }

  let {
    title, dockEdge, dockedSize = $bindable(), float = $bindable(), onToggleFloat, onClose,
    children,
  }: Props = $props();

  // Minimum docked/floating sizes so a panel can't be dragged to nothing.
  const MIN = 160;

  // ---- Docked resize: drag the inner edge to change dockedSize ----------
  let resizingDock = false;
  function startDockResize(e: PointerEvent) {
    resizingDock = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function moveDockResize(e: PointerEvent) {
    if (!resizingDock) return;
    if (dockEdge === 'right') {
      // Panel is on the right; dragging left (smaller clientX) grows it.
      dockedSize = Math.max(MIN, window.innerWidth - e.clientX);
    } else {
      dockedSize = Math.max(MIN, window.innerHeight - e.clientY);
    }
  }
  function endDockResize(e: PointerEvent) {
    resizingDock = false;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
  }

  // ---- Floating drag (title bar) ----------------------------------------
  let dragging = false;
  let dragDX = 0, dragDY = 0;
  function startDrag(e: PointerEvent) {
    if (!float.floating) return;
    dragging = true;
    dragDX = e.clientX - float.x;
    dragDY = e.clientY - float.y;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }
  function moveDrag(e: PointerEvent) {
    if (!dragging) return;
    // Keep the panel within the window bounds.
    float.x = Math.max(0, Math.min(window.innerWidth - 40, e.clientX - dragDX));
    float.y = Math.max(0, Math.min(window.innerHeight - 24, e.clientY - dragDY));
  }
  function endDrag(e: PointerEvent) {
    dragging = false;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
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
    float.w = Math.max(MIN, e.clientX - float.x);
    float.h = Math.max(120, e.clientY - float.y);
  }
  function endFloatResize(e: PointerEvent) {
    resizingFloat = false;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
  }
</script>

{#if float.floating}
  <!-- Floating overlay panel -->
  <div class="panel-frame floating"
       style="left:{float.x}px; top:{float.y}px; width:{float.w}px; height:{float.h}px;">
    <div class="titlebar" role="toolbar" tabindex="-1"
         onpointerdown={startDrag}
         onpointermove={moveDrag}
         onpointerup={endDrag}>
      <span class="title">{title}</span>
      <div class="tb-actions">
        <button class="tb-btn" title="停靠回去" onclick={onToggleFloat}>⧉</button>
        {#if onClose}
          <button class="tb-btn" title="关闭" onclick={onClose}>✕</button>
        {/if}
      </div>
    </div>
    <div class="body">
      {@render children()}
    </div>
    <div class="resize-corner" role="separator" aria-label="调整面板大小"
         onpointerdown={startFloatResize}
         onpointermove={moveFloatResize}
         onpointerup={endFloatResize}></div>
  </div>
{:else}
  <!-- Docked panel -->
  <div class="panel-frame docked {dockEdge}"
       style={dockEdge === 'right' ? `width:${dockedSize}px` : `height:${dockedSize}px`}>
    <div class="resize-handle {dockEdge}" role="separator" aria-label="调整面板大小"
         onpointerdown={startDockResize}
         onpointermove={moveDockResize}
         onpointerup={endDockResize}></div>
    <div class="inner">
      <div class="titlebar">
        <span class="title">{title}</span>
        <div class="tb-actions">
          <button class="tb-btn" title="分离为浮动面板" onclick={onToggleFloat}>⧉</button>
          {#if onClose}
            <button class="tb-btn" title="关闭" onclick={onClose}>✕</button>
          {/if}
        </div>
      </div>
      <div class="body">
        {@render children()}
      </div>
    </div>
  </div>
{/if}

<style>
  .panel-frame {
    background: var(--bg-panel);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .docked.right {
    position: relative;
    border-left: 1px solid var(--border);
    height: 100%;
  }
  .docked.bottom {
    position: relative;
    border-top: 1px solid var(--border);
    width: 100%;
  }
  .docked .inner {
    display: flex;
    flex-direction: column;
    height: 100%;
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

  .titlebar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 26px;
    padding: 0 6px 0 10px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border);
    flex: 0 0 auto;
  }
  .floating .titlebar { cursor: move; }
  .title { font-weight: 600; font-size: 12px; color: var(--text-primary); }
  .tb-actions { display: flex; gap: 2px; }
  .tb-btn {
    background: none;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 12px;
    padding: 2px 6px;
    border-radius: 3px;
  }
  .tb-btn:hover { background: var(--bg-tertiary); color: var(--text-primary); }

  .body { flex: 1; min-height: 0; overflow: auto; }

  /* Docked resize handles sit on the inner edge (a thin hit target). */
  .resize-handle {
    position: absolute;
    z-index: 5;
    background: transparent;
  }
  .resize-handle.right {
    left: -3px; top: 0; width: 6px; height: 100%;
    cursor: ew-resize;
  }
  .resize-handle.bottom {
    top: -3px; left: 0; height: 6px; width: 100%;
    cursor: ns-resize;
  }
  .resize-handle:hover { background: var(--accent); }

  .resize-corner {
    position: absolute;
    right: 0; bottom: 0;
    width: 14px; height: 14px;
    cursor: nwse-resize;
    background:
      linear-gradient(135deg, transparent 50%, var(--border) 50%, var(--border) 60%,
      transparent 60%, transparent 70%, var(--border) 70%, var(--border) 80%, transparent 80%);
  }
</style>
