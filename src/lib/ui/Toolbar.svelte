<script lang="ts">
  import { editor } from '../stores/editor.svelte';

  const tools = [
    { id: 'move', label: '移动 (V)', icon: '✥' },
    { id: 'marquee', label: '选框 (M)', icon: '▭' },
    { id: 'lasso', label: '套索 (L)', icon: '◠' },
    { id: 'wand', label: '魔棒 (W)', icon: '✦' },
    { id: 'crop', label: '裁剪 (C)', icon: '⌗' },
    { id: 'eyedropper', label: '吸管 (I)', icon: '⚲' },
    { id: 'brush', label: '画笔 (B)', icon: '✎' },
    { id: 'pencil', label: '铅笔 (N)', icon: '✐' },
    { id: 'eraser', label: '橡皮擦 (E)', icon: '⌫' },
    { id: 'bucket', label: '油漆桶 (G)', icon: '⬗' },
    { id: 'text', label: '文字 (T)', icon: 'T' },
    { id: 'zoom', label: '缩放 (Z)', icon: '⚲' },
  ];

  function selectTool(id: string) {
    editor.activeTool = id;
  }
</script>

<!-- hidden native color inputs, triggered by clicking the swatches -->


<div class="toolbar">
  {#each tools as tool}
    <button
      class="tool-btn"
      class:active={editor.activeTool === tool.id}
      title={tool.label}
      onclick={() => selectTool(tool.id)}
    >
      {tool.icon}
    </button>
  {/each}
  <div class="spacer"></div>
  <!-- SAI/PS-style overlapping foreground/background swatches with swap + reset. -->
  <div class="color-block">
    <div class="swatch-stack">
      <input class="swatch fg" type="color" bind:value={editor.foregroundColor} title="前景色" />
      <input class="swatch bg" type="color" bind:value={editor.backgroundColor} title="背景色" />
    </div>
    <div class="color-ctrls">
      <button class="mini" title="交换 (X)" onclick={() => editor.swapColors()}>⇄</button>
      <button class="mini" title="默认黑白 (D)" onclick={() => editor.resetColors()}>◐</button>
    </div>
  </div>
</div>

<style>
  .toolbar {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: var(--toolbox-width);
    background: var(--bg-secondary);
    border-right: 1px solid var(--border);
    padding: 4px 0;
    gap: 2px;
  }
  .tool-btn {
    width: 32px;
    height: 32px;
    background: none;
    border: 1px solid transparent;
    border-radius: 4px;
    color: var(--text-primary);
    font-size: 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .tool-btn:hover { background: var(--bg-tertiary); }
  .tool-btn.active {
    background: var(--accent);
    color: var(--text-active);
  }
  .spacer { flex: 1; }
  .color-block {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding-bottom: 6px;
  }
  /* Overlapping foreground (front) + background (behind) swatches. */
  .swatch-stack {
    position: relative;
    width: 34px;
    height: 34px;
  }
  .swatch {
    position: absolute;
    width: 22px;
    height: 22px;
    border: 1px solid var(--border);
    border-radius: 3px;
    padding: 0;
    cursor: pointer;
    background: none;
  }
  .swatch.fg { top: 0; left: 0; z-index: 2; }
  .swatch.bg { bottom: 0; right: 0; z-index: 1; }
  .color-ctrls { display: flex; gap: 2px; }
  .mini {
    width: 16px; height: 16px;
    background: none; border: none;
    color: var(--text-secondary);
    cursor: pointer; font-size: 11px;
    padding: 0; line-height: 1;
  }
  .mini:hover { color: var(--text-primary); }
</style>
