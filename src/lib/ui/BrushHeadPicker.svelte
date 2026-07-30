<script lang="ts">
  import { editor } from '../stores/editor.svelte';

  // Visual brush-head picker: a small button showing the current head, which
  // opens a NON-MODAL floating panel of head tiles (procedural round/square as
  // SVG, plus custom image heads by thumbnail). The panel floats and can be
  // dragged aside; it does NOT close when you click the canvas, so you can keep
  // painting while trying heads. Replaces the old text <select>.

  let open = $state(false);
  // Floating panel position (fixed, screen coords). Null until first opened,
  // then anchored just below the trigger.
  let pos = $state<{ x: number; y: number } | null>(null);
  let triggerEl: HTMLButtonElement;

  const currentKey = $derived(editor.brushHeadId || `proc:${editor.brushType}`);
  const currentHead = $derived(
    editor.brushHeadId ? editor.brushHeads.find(b => b.name === editor.brushHeadId) : null,
  );

  function toggle() {
    if (!open && !pos && triggerEl) {
      const r = triggerEl.getBoundingClientRect();
      pos = { x: r.left, y: r.bottom + 4 };
    }
    open = !open;
  }

  function pick(key: string) {
    if (key.startsWith('proc:')) {
      editor.brushHeadId = '';
      editor.brushType = key.slice(5) as 'round' | 'square';
    } else {
      editor.brushHeadId = key;
    }
    // Stay open (non-modal): let the user try several heads without reopening.
  }

  // Drag the panel by its header.
  let drag: { dx: number; dy: number } | null = null;
  function onHeaderDown(e: PointerEvent) {
    if (!pos) return;
    // Don't drag/capture when pressing the close button, or its click is lost.
    if ((e.target as HTMLElement).closest('button')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { dx: e.clientX - pos.x, dy: e.clientY - pos.y };
  }
  function onHeaderMove(e: PointerEvent) {
    if (!drag) return;
    pos = { x: e.clientX - drag.dx, y: e.clientY - drag.dy };
  }
  function onHeaderUp() { drag = null; }
</script>

<span class="pick-inline">
  <span class="pick-label">笔形</span>
  <button class="trigger" bind:this={triggerEl} onclick={toggle} title="选择笔形">
    {#if currentHead}
      <img class="trig-preview" src={currentHead.thumb} alt={currentHead.name} />
    {:else if editor.brushType === 'square'}
      <svg viewBox="0 0 24 24" class="trig-preview"><rect x="4" y="4" width="16" height="16" rx="1" /></svg>
    {:else}
      <svg viewBox="0 0 24 24" class="trig-preview"><circle cx="12" cy="12" r="8" /></svg>
    {/if}
    <span class="caret">▾</span>
  </button>
</span>

{#if open && pos}
  <div class="panel" style="left:{pos.x}px; top:{pos.y}px">
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="panel-head"
         onpointerdown={onHeaderDown}
         onpointermove={onHeaderMove}
         onpointerup={onHeaderUp}>
      <span class="panel-title">笔形</span>
      <button class="panel-close" onclick={() => (open = false)} title="关闭">✕</button>
    </div>
    <div class="grid">
      <button class="tile" class:sel={currentKey === 'proc:round'}
              onclick={() => pick('proc:round')} title="圆形">
        <svg viewBox="0 0 24 24" class="tile-svg"><circle cx="12" cy="12" r="8" /></svg>
      </button>
      <button class="tile" class:sel={currentKey === 'proc:square'}
              onclick={() => pick('proc:square')} title="方形">
        <svg viewBox="0 0 24 24" class="tile-svg"><rect x="4" y="4" width="16" height="16" rx="1" /></svg>
      </button>
      {#each editor.brushHeads as bh}
        <button class="tile" class:sel={currentKey === bh.name}
                onclick={() => pick(bh.name)} title={bh.name}>
          <img class="tile-img" src={bh.thumb} alt={bh.name} />
        </button>
      {/each}
    </div>
    {#if editor.brushHeads.length === 0}
      <div class="hint">把 PNG 放进笔形文件夹以添加自定义笔形（首选项里刷新）</div>
    {/if}
  </div>
{/if}

<style>
  .pick-inline { display: inline-flex; align-items: center; gap: 8px; }
  .pick-label { color: var(--text-secondary); font-size: 11px; white-space: nowrap; }
  .trigger {
    display: inline-flex; align-items: center; gap: 4px;
    background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; padding: 2px 6px 2px 4px; cursor: pointer;
    color: var(--text-primary);
  }
  .trigger:hover { border-color: var(--accent); }
  /* Fixed small preview in the bar — never grows with the container. */
  .trig-preview {
    width: 18px; height: 18px; flex: 0 0 auto;
    object-fit: contain; fill: #ddd;
    background: repeating-conic-gradient(#333 0% 25%, #444 0% 50%) 50% / 6px 6px;
    border-radius: 2px;
  }
  .caret { font-size: 8px; color: var(--text-secondary); }

  .panel {
    position: fixed;
    background: var(--bg-secondary); border: 1px solid var(--border);
    border-radius: 6px; box-shadow: 0 6px 20px rgba(0,0,0,0.5);
    z-index: 300; width: 268px;
  }
  .panel-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 5px 6px 5px 10px; cursor: move;
    border-bottom: 1px solid var(--border); user-select: none;
    background: var(--bg-tertiary); border-radius: 6px 6px 0 0;
  }
  .panel-title { font-size: 11px; color: var(--text-secondary); }
  .panel-close {
    background: none; border: none; color: var(--text-secondary);
    cursor: pointer; font-size: 11px; padding: 0 4px; line-height: 1;
  }
  .panel-close:hover { color: var(--text-primary); }
  .grid {
    display: grid; grid-template-columns: repeat(5, 44px); gap: 8px;
    max-height: 260px; overflow-y: auto; padding: 10px;
  }
  .tile {
    width: 44px; height: 44px; padding: 4px;
    background: repeating-conic-gradient(#333 0% 25%, #444 0% 50%) 50% / 10px 10px;
    border: 1px solid var(--border); border-radius: 4px; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
  }
  .tile:hover { border-color: var(--accent); }
  .tile.sel { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
  .tile-img { max-width: 100%; max-height: 100%; object-fit: contain; }
  .tile-svg { width: 100%; height: 100%; fill: #ddd; }
  .hint { color: var(--text-secondary); font-size: 10px; padding: 0 10px 10px; max-width: 248px; }
</style>
