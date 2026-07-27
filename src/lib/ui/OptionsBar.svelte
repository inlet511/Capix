<script lang="ts">
  import { editor } from '../stores/editor.svelte';
</script>

<div class="options-bar">
  {#if editor.activeTool === 'brush' || editor.activeTool === 'eraser'}
    <div class="option">
      <label for="brush-size">直径</label>
      <input
        id="brush-size"
        type="range"
        min="1" max="500" step="1"
        bind:value={editor.brushSize} />
      <input
        class="num"
        type="number"
        min="1" max="500"
        bind:value={editor.brushSize} />
      <span class="unit">px</span>
    </div>

    <div class="divider"></div>

    <div class="option">
      <label for="brush-hardness">硬度</label>
      <input
        id="brush-hardness"
        type="range"
        min="0" max="100" step="1"
        bind:value={editor.brushHardness} />
      <input
        class="num"
        type="number"
        min="0" max="100"
        bind:value={editor.brushHardness} />
      <span class="unit">%</span>
    </div>
  {:else}
    <span class="hint">
      {editor.activeTool} 工具
    </span>
  {/if}
</div>

<style>
  .options-bar {
    display: flex;
    align-items: center;
    gap: 12px;
    height: 34px;
    padding: 0 12px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border);
  }
  .option {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .option label {
    color: var(--text-secondary);
    font-size: 11px;
    white-space: nowrap;
  }
  .option input[type='range'] {
    width: 120px;
  }
  .num {
    width: 52px;
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-primary);
    padding: 2px 4px;
    font-size: 11px;
  }
  .unit {
    color: var(--text-secondary);
    font-size: 11px;
  }
  .divider {
    width: 1px;
    height: 18px;
    background: var(--border);
  }
  .hint {
    color: var(--text-secondary);
    font-size: 11px;
    text-transform: capitalize;
  }
</style>
