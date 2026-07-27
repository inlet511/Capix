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
    { id: 'eraser', label: '橡皮擦 (E)', icon: '⌫' },
    { id: 'bucket', label: '油漆桶 (G)', icon: '⬗' },
    { id: 'text', label: '文字 (T)', icon: 'T' },
    { id: 'zoom', label: '缩放 (Z)', icon: '⚲' },
  ];

  function selectTool(id: string) {
    editor.activeTool = id;
  }
</script>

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
  <div class="color-swatches">
    <input type="color" bind:value={editor.foregroundColor} title="前景色" />
    <input type="color" bind:value={editor.backgroundColor} title="背景色" />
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
  .color-swatches {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-bottom: 4px;
  }
  .color-swatches input {
    width: 28px;
    height: 28px;
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 0;
    cursor: pointer;
    background: none;
  }
</style>
