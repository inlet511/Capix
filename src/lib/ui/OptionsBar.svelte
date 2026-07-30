<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import NumberField from './NumberField.svelte';
</script>

<div class="options-bar">
  {#if editor.activeTool === 'brush' || editor.activeTool === 'eraser'}
    <NumberField label="直径" unit="px" min={1} max={500} slider bind:value={editor.brushSize} />
    <div class="divider"></div>
    <NumberField label="硬度" unit="%" min={0} max={100} slider bind:value={editor.brushHardness} />
    <div class="divider"></div>
    <div class="option">
      <label for="brush-head">笔头</label>
      <select id="brush-head" class="select"
              value={editor.brushHeadId || `proc:${editor.brushType}`}
              onchange={(e) => {
                const val = (e.currentTarget as HTMLSelectElement).value;
                if (val.startsWith('proc:')) { editor.brushHeadId = ''; editor.brushType = val.slice(5) as 'round' | 'square'; }
                else editor.brushHeadId = val;
              }}>
        <option value="proc:round">圆形</option>
        <option value="proc:square">方形</option>
        {#if editor.brushHeads.length > 0}
          <optgroup label="自定义笔头">
            {#each editor.brushHeads as bh}
              <option value={bh.name}>{bh.name}</option>
            {/each}
          </optgroup>
        {/if}
      </select>
      {#if editor.brushHeadId}
        {@const head = editor.brushHeads.find(b => b.name === editor.brushHeadId)}
        {#if head}<img class="head-preview" src={head.thumb} alt={head.name} title={head.name} />{/if}
      {/if}
    </div>
    <div class="divider"></div>
    <NumberField label="间距" unit="%" min={0} max={100} slider
      value={Math.round(editor.brushSpacing * 100)}
      onchange={(v) => editor.brushSpacing = v / 100} />
    <div class="divider"></div>
    <span class="hint">间距0=自动 · Shift点击画直线 · Ctrl+Shift点击拉曲线(拖手柄,回车确认)</span>
  {:else if editor.activeTool === 'pencil'}
    <NumberField label="直径" unit="px" min={1} max={500} slider bind:value={editor.brushSize} />
    <div class="divider"></div>
    <div class="option">
      <label for="pencil-shape">笔头</label>
      <select id="pencil-shape" class="select" bind:value={editor.pencilShape}>
        <option value="round">圆形</option>
        <option value="square">方形</option>
      </select>
    </div>
    <div class="divider"></div>
    <NumberField label="间距" unit="%" min={0} max={100} slider
      value={Math.round(editor.brushSpacing * 100)}
      onchange={(v) => editor.brushSpacing = v / 100} />
    <div class="divider"></div>
    <span class="hint">硬边像素铅笔无抗锯齿 · Shift点击画直线 · Ctrl+Shift点击拉曲线</span>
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
      <NumberField label="容差" min={0} max={255} slider bind:value={editor.bucketTolerance} />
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

    <NumberField label="羽化" unit="px" min={0} max={500} slider bind:value={editor.marqueeFeather} />

    <div class="divider"></div>

    <button class="btn" onclick={() => editor.clearSelection()}
            disabled={!editor.hasSelection}>取消选区</button>
    <button class="btn" onclick={() => editor.invertSelection()}>反选</button>
  {:else if editor.activeTool === 'wand'}
    <NumberField label="容差" min={0} max={255} slider bind:value={editor.wandTolerance} />
    <div class="divider"></div>
    <span class="hint">点击选中相近颜色的连通区域</span>
  {:else if editor.activeTool === 'lasso'}
    <span class="hint">拖拽画出自由选区</span>
  {:else if editor.activeTool === 'eyedropper'}
    <span class="hint">点击拾取图层像素颜色到前景色</span>
  {:else if editor.activeTool === 'zoom'}
    <span class="hint">点击放大，Alt+点击缩小</span>
  {:else if editor.activeTool === 'crop'}
    {#if editor.cropPendingSize}
      <NumberField label="宽" unit="px" min={1} max={editor.doc.width}
        value={editor.cropPendingSize.w}
        onchange={(v) => editor.resizeCropFn?.(v, null)} />
      <NumberField label="高" unit="px" min={1} max={editor.doc.height}
        value={editor.cropPendingSize.h}
        onchange={(v) => editor.resizeCropFn?.(null, v)} />
      <div class="divider"></div>
      <button class="btn" onclick={() => editor.confirmCropFn?.()}>确认裁剪 (Enter)</button>
      <button class="btn" onclick={() => editor.cancelCropFn?.()}>取消 (Esc)</button>
    {:else}
      <button class="btn" title="裁剪到所有非透明像素的最小范围"
              onclick={() => editor.trimToContent()}>按内容裁切</button>
      <div class="divider"></div>
      <span class="hint">拖出裁剪框后可拖动手柄调整，回车确认（不可撤销）</span>
    {/if}
  {:else if editor.activeTool === 'shape'}
    <div class="option">
      <label for="shape-kind">形状</label>
      <select id="shape-kind" class="select" bind:value={editor.shapeKind}>
        <option value="line">直线</option>
        <option value="rect">矩形</option>
        <option value="roundRect">圆角矩形</option>
        <option value="ellipse">椭圆/圆形</option>
      </select>
    </div>
    <div class="divider"></div>
    <label class="chk"><input type="checkbox" bind:checked={editor.shapeStroke} /> 描边</label>
    <NumberField label="粗细" unit="px" min={1} max={200} bind:value={editor.shapeStrokeWidth} />
    <div class="option">
      <label for="shape-linestyle">线型</label>
      <select id="shape-linestyle" class="select" bind:value={editor.shapeLineStyle}>
        <option value="solid">实线</option>
        <option value="dashed">虚线</option>
        <option value="dotted">点线</option>
      </select>
    </div>
    {#if editor.shapeKind !== 'line'}
      <div class="divider"></div>
      <label class="chk"><input type="checkbox" bind:checked={editor.shapeFill} /> 填充</label>
    {/if}
    {#if editor.shapeKind === 'roundRect'}
      <div class="divider"></div>
      <NumberField label="圆角" unit="px" min={0} max={500} bind:value={editor.shapeRadius} />
    {/if}
    <div class="divider"></div>
    <span class="hint">拖拽绘制 · 描边=前景色 填充=背景色 · Shift 等比</span>
  {:else if editor.activeTool === 'curve'}
    <NumberField label="粗细" unit="px" min={1} max={200} bind:value={editor.curveWidth} />
    <div class="option">
      <label for="curve-linestyle">线型</label>
      <select id="curve-linestyle" class="select" bind:value={editor.curveLineStyle}>
        <option value="solid">实线</option>
        <option value="dashed">虚线</option>
        <option value="dotted">点线</option>
      </select>
    </div>
    <div class="divider"></div>
    <span class="hint">点击落点，拖动控制曲率；双击/回车完成，Esc 取消</span>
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
    <NumberField label="字号" unit="px" min={4} max={512} bind:value={editor.textSize} />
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
  .chk {
    display: inline-flex; align-items: center; gap: 4px;
    color: var(--text-secondary); font-size: 11px; cursor: pointer; white-space: nowrap;
  }
  .head-preview {
    width: 22px; height: 22px; margin-left: 4px;
    background: repeating-conic-gradient(#333 0% 25%, #444 0% 50%) 50% / 8px 8px;
    border: 1px solid var(--border); border-radius: 3px; object-fit: contain;
  }
</style>
