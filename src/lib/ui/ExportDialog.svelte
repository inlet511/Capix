<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { exportImageWith, type ExportOptions } from '../file-service';
  import NumberField from './NumberField.svelte';

  interface Props { onclose: () => void; }
  let { onclose }: Props = $props();

  let format = $state<'png' | 'jpeg' | 'webp'>('png');
  let jpegQuality = $state(90);
  let pngColor = $state<'rgba' | 'rgb' | 'gray'>('rgba');
  let pngCompression = $state<'fast' | 'default' | 'best'>('default');
  let background = $state('#ffffff');
  let scalePct = $state(100);

  const outW = $derived(Math.max(1, Math.round(editor.doc.width * scalePct / 100)));
  const outH = $derived(Math.max(1, Math.round(editor.doc.height * scalePct / 100)));

  async function doExport() {
    const opts: ExportOptions = { format, scale: scalePct / 100 };
    if (format === 'jpeg') { opts.jpegQuality = jpegQuality; opts.background = background; }
    if (format === 'png') { opts.pngColor = pngColor; opts.pngCompression = pngCompression; }
    onclose();
    await exportImageWith(opts);
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="modal-backdrop" onclick={onclose}>
  <div class="dialog" onclick={(e) => e.stopPropagation()}>
    <div class="dlg-head"><span>导出图片</span><button class="x" onclick={onclose}>✕</button></div>
    <div class="dlg-body">
      <div class="row">
        <span class="lbl">格式</span>
        <div class="seg">
          <button class:sel={format === 'png'} onclick={() => format = 'png'}>PNG</button>
          <button class:sel={format === 'jpeg'} onclick={() => format = 'jpeg'}>JPEG</button>
          <button class:sel={format === 'webp'} onclick={() => format = 'webp'}>WebP</button>
        </div>
      </div>

      {#if format === 'jpeg'}
        <div class="row"><NumberField label="质量" min={1} max={100} slider bind:value={jpegQuality} /></div>
        <div class="row">
          <span class="lbl">背景色</span>
          <input type="color" bind:value={background} />
          <span class="hint">JPEG 不支持透明，透明区域用此色填充</span>
        </div>
      {/if}

      {#if format === 'png'}
        <div class="row">
          <span class="lbl">颜色</span>
          <select bind:value={pngColor}>
            <option value="rgba">RGBA（带透明）</option>
            <option value="rgb">RGB（不透明）</option>
            <option value="gray">灰度</option>
          </select>
        </div>
        <div class="row">
          <span class="lbl">压缩</span>
          <select bind:value={pngCompression}>
            <option value="fast">快速（文件较大）</option>
            <option value="default">默认</option>
            <option value="best">最佳（文件最小）</option>
          </select>
        </div>
      {/if}

      <div class="row"><NumberField label="缩放" unit="%" min={1} max={400} bind:value={scalePct} /></div>
      <div class="size-note">输出尺寸：{outW} × {outH} px</div>
    </div>
    <div class="dlg-foot">
      <span class="spacer"></span>
      <button onclick={onclose}>取消</button>
      <button class="btn-confirm" onclick={doExport}>导出…</button>
    </div>
  </div>
</div>

<style>
  .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.55);
    display: flex; align-items: center; justify-content: center; z-index: 1000; }
  .dialog { background: var(--bg-secondary); border: 1px solid var(--border);
    border-radius: 8px; width: 340px; color: var(--text-primary); }
  .dlg-head { display: flex; align-items: center; justify-content: space-between;
    padding: 10px 14px; border-bottom: 1px solid var(--border); font-size: 13px; font-weight: 600; }
  .dlg-head .x { background: none; border: none; color: var(--text-secondary); cursor: pointer; }
  .dlg-body { padding: 14px; display: flex; flex-direction: column; gap: 12px; }
  .row { display: flex; align-items: center; gap: 8px; }
  .lbl { color: var(--text-secondary); font-size: 11px; min-width: 42px; }
  .seg { display: flex; gap: 4px; }
  .seg button { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-primary); padding: 4px 12px; font-size: 12px; cursor: pointer; }
  .seg button.sel { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
  select { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-primary); font-size: 12px; padding: 3px 6px; }
  input[type=color] { width: 32px; height: 24px; padding: 0; border: 1px solid var(--border);
    background: none; border-radius: 3px; cursor: pointer; }
  .hint { color: var(--text-secondary); font-size: 10px; }
  .size-note { color: var(--text-secondary); font-size: 11px; }
  .dlg-foot { display: flex; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--border); }
  .dlg-foot .spacer { flex: 1; }
  .dlg-foot button { padding: 5px 14px; border-radius: 4px; border: 1px solid var(--border);
    background: var(--bg-tertiary); color: var(--text-primary); font-size: 12px; cursor: pointer; }
  .dlg-foot .btn-confirm { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
</style>
