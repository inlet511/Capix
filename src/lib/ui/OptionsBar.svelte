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
  {:else if editor.activeTool === 'move'}
    <span class="hint">拖拽移动当前图层（移出画布的部分会被裁掉）</span>
  {:else if editor.activeTool === 'bucket'}
    <div class="option">
      <label for="bucket-mode">模式</label>
      <select id="bucket-mode" class="select" bind:value={editor.bucketMode}>
        <option value="similar">相似颜色</option>
        <option value="fill">覆盖填充</option>
      </select>
    </div>

    {#if editor.bucketMode === 'similar'}
      <div class="divider"></div>
      <div class="option">
        <label for="bucket-tol">容差</label>
        <input
          id="bucket-tol"
          type="range"
          min="0" max="255" step="1"
          bind:value={editor.bucketTolerance} />
        <input
          class="num"
          type="number"
          min="0" max="255"
          bind:value={editor.bucketTolerance} />
      </div>
      <div class="divider"></div>
      <span class="hint">在选区内点击填充相近颜色</span>
    {:else}
      <div class="divider"></div>
      <span class="hint">点击直接填满整个选区（无选区则填满整层）</span>
    {/if}
  {:else if editor.activeTool === 'marquee'}
    <div class="option">
      <label for="marquee-shape">形状</label>
      <select id="marquee-shape" class="select" bind:value={editor.marqueeShape}>
        <option value="rect">矩形</option>
        <option value="ellipse">椭圆</option>
      </select>
    </div>

    <div class="divider"></div>

    <div class="option">
      <label for="marquee-feather">羽化</label>
      <input
        id="marquee-feather"
        type="range"
        min="0" max="100" step="1"
        bind:value={editor.marqueeFeather} />
      <input
        class="num"
        type="number"
        min="0" max="500"
        bind:value={editor.marqueeFeather} />
      <span class="unit">px</span>
    </div>

    <div class="divider"></div>

    <button class="btn" onclick={() => editor.clearSelection()}
            disabled={!editor.hasSelection}>取消选区</button>
    <button class="btn" onclick={() => editor.invertSelection()}>反选</button>
  {:else if editor.activeTool === 'wand'}
    <div class="option">
      <label for="wand-tol">容差</label>
      <input
        id="wand-tol"
        type="range"
        min="0" max="255" step="1"
        bind:value={editor.wandTolerance} />
      <input
        class="num"
        type="number"
        min="0" max="255"
        bind:value={editor.wandTolerance} />
    </div>
    <div class="divider"></div>
    <span class="hint">点击选中相近颜色的连通区域</span>
  {:else if editor.activeTool === 'lasso'}
    <span class="hint">拖拽画出自由选区</span>
  {:else if editor.activeTool === 'eyedropper'}
    <span class="hint">点击拾取图层像素颜色到前景色</span>
  {:else if editor.activeTool === 'zoom'}
    <span class="hint">点击放大，Alt+点击缩小</span>
  {:else if editor.activeTool === 'crop'}
    <span class="hint">拖出矩形裁剪画布（不可撤销）</span>
  {:else if editor.activeTool === 'text'}
    <div class="option">
      <label for="text-font">字体</label>
      <select id="text-font" class="select font-select" bind:value={editor.textFont}>
        {#if editor.systemFonts.length > 0}
          {#each editor.systemFonts as font}
            <option value={font.family}>{font.label}</option>
          {/each}
        {:else}
          <option value="sans-serif">Sans-serif</option>
          <option value="serif">Serif</option>
          <option value="monospace">Monospace</option>
          <option value="'Microsoft YaHei', sans-serif">微软雅黑</option>
          <option value="'SimSun', serif">宋体</option>
        {/if}
      </select>
    </div>
    <div class="divider"></div>
    <div class="option">
      <label for="text-size">字号</label>
      <input
        id="text-size"
        type="number"
        min="4" max="512"
        class="num"
        bind:value={editor.textSize} />
      <span class="unit">px</span>
    </div>
    <div class="divider"></div>
    <span class="hint">点击画布开始输入，回车确认落层</span>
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
  .select {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-primary);
    padding: 2px 4px;
    font-size: 11px;
  }
  .font-select { width: 160px; }
  .btn {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-primary);
    padding: 3px 10px;
    font-size: 11px;
    cursor: pointer;
  }
  .btn:hover:not(:disabled) { background: var(--accent); color: var(--text-active); }
  .btn:disabled { opacity: 0.4; cursor: default; }
  .btn-confirm { background: var(--accent); color: var(--text-active); }
  .btn-confirm:hover { opacity: 0.85; }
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
