<script lang="ts">
  import { editor } from '../stores/editor.svelte';

  let zoomPercent = $derived(Math.round(editor.zoom * 100));

  let editing = $state(false);
  let draft = $state('');
  let inputEl = $state<HTMLInputElement | undefined>();

  function startEdit() {
    draft = String(zoomPercent);
    editing = true;
    queueMicrotask(() => { inputEl?.focus(); inputEl?.select(); });
  }

  function commitEdit() {
    const v = parseFloat(draft);
    if (!isNaN(v)) editor.zoomAtCenter(v / 100);
    editing = false;
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') { e.preventDefault(); commitEdit(); }
    else if (e.key === 'Escape') { e.preventDefault(); editing = false; }
  }

  // Step through common zoom stops multiplicatively for the +/- buttons.
  function zoomBy(factor: number) {
    editor.zoomAtCenter(editor.zoom * factor);
  }
</script>

<div class="statusbar">
  <span>{editor.hasDocument ? `${editor.doc.width} × ${editor.doc.height} px` : '无文档'}</span>

  <div class="zoom">
    <button class="z-btn" title="缩小" onclick={() => zoomBy(0.8)}>−</button>
    {#if editing}
      <input
        bind:this={inputEl}
        class="z-input"
        bind:value={draft}
        onkeydown={onKeydown}
        onblur={commitEdit}
        spellcheck="false" />
    {:else}
      <button class="z-value" title="点击输入缩放比例" onclick={startEdit}>
        {zoomPercent}%
      </button>
    {/if}
    <button class="z-btn" title="放大" onclick={() => zoomBy(1.25)}>+</button>
    <button class="z-preset" title="适应窗口" onclick={() => editor.fitToWindow()}>适应</button>
    <button class="z-preset" title="实际像素 (100%)" onclick={() => editor.actualPixels()}>100%</button>
  </div>

  <span>工具: {editor.activeTool}</span>
</div>

<style>
  .statusbar {
    display: flex;
    align-items: center;
    gap: 24px;
    height: 22px;
    padding: 0 12px;
    background: var(--bg-secondary);
    border-top: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: 11px;
  }
  .zoom {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .z-btn {
    width: 18px;
    height: 16px;
    line-height: 1;
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-primary);
    cursor: pointer;
    font-size: 12px;
    padding: 0;
  }
  .z-btn:hover { background: var(--accent); color: var(--text-active); }
  .z-value {
    min-width: 44px;
    background: none;
    border: 1px solid transparent;
    border-radius: 3px;
    color: var(--text-primary);
    cursor: text;
    font-size: 11px;
    padding: 1px 4px;
  }
  .z-value:hover { border-color: var(--border); background: var(--bg-tertiary); }
  .z-input {
    width: 44px;
    background: var(--bg-tertiary);
    border: 1px solid var(--accent);
    border-radius: 3px;
    color: var(--text-primary);
    font-size: 11px;
    padding: 1px 4px;
    text-align: center;
  }
  .z-input:focus { outline: none; }
  .z-preset {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-secondary);
    cursor: pointer;
    font-size: 11px;
    padding: 1px 6px;
  }
  .z-preset:hover { background: var(--accent); color: var(--text-active); }
</style>
