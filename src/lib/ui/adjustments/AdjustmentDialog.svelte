<script lang="ts">
  import { editor } from '../../stores/editor.svelte';
  import NumberField from '../NumberField.svelte';
  import CurveEditor from './CurveEditor.svelte';
  import Histogram from './Histogram.svelte';
  import * as adj from '../../engine/adjustments';

  // `kind` selects which adjustment this dialog drives.
  interface Props { kind: string; onclose: () => void; }
  let { kind, onclose }: Props = $props();

  const TITLES: Record<string, string> = {
    brightnessContrast: '亮度/对比度',
    levels: '色阶',
    curves: '曲线',
    exposure: '曝光度',
    saturation: '自然饱和度',
    colorBalance: '色彩平衡',
    blackWhite: '黑白',
    invert: '反相',
    threshold: '阈值',
  };

  // Parameter state (only the relevant ones are used per kind).
  let brightness = $state(0), contrast = $state(0);
  let inBlack = $state(0), inWhite = $state(255), gamma = $state(1),
      outBlack = $state(0), outWhite = $state(255);
  let stops = $state(0);
  let sat = $state(0);
  let rShift = $state(0), gShift = $state(0), bShift = $state(0);
  let thresholdLevel = $state(128);
  let curveLUT: Uint8Array = new Uint8Array(256);

  // Histogram computed once from the pristine snapshot.
  let hist = $state<Uint32Array>(new Uint32Array(256));

  const ok = editor.beginAdjustment();

  // Build the histogram from the active layer's current (pristine) pixels.
  $effect(() => {
    if (!ok) return;
    const layer = editor.activeLayer;
    if (layer?.pixels) hist = adj.luminanceHistogram(layer.pixels, editor.selectionData);
    // Trigger an initial (identity) preview so nothing looks changed until edited.
    schedulePreview();
  });

  // The adjustment fn for the current params.
  function applyFn(img: ImageData, mask: Uint8Array | null) {
    switch (kind) {
      case 'brightnessContrast': adj.brightnessContrast(img, brightness, contrast, mask); break;
      case 'levels': adj.levels(img, inBlack, inWhite, gamma, outBlack, outWhite, mask); break;
      case 'curves': adj.curves(img, curveLUT, mask); break;
      case 'exposure': adj.exposure(img, stops, mask); break;
      case 'saturation': adj.saturation(img, sat, mask); break;
      case 'colorBalance': adj.colorBalance(img, rShift, gShift, bShift, mask); break;
      case 'blackWhite': adj.blackWhite(img, mask); break;
      case 'invert': adj.invert(img, mask); break;
      case 'threshold': adj.threshold(img, thresholdLevel, mask); break;
    }
  }

  // Coalesce rapid slider events into one recompute per animation frame.
  let pending = false;
  function schedulePreview() {
    if (!ok || pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      editor.previewAdjustment(applyFn);
    });
  }

  // Any param change re-previews.
  function changed() { schedulePreview(); }
  function onCurve(lut: Uint8Array) { curveLUT = lut; schedulePreview(); }

  function confirm() { editor.commitAdjustment(TITLES[kind] ?? '调整'); onclose(); }
  function cancel() { editor.cancelAdjustment(); onclose(); }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="modal-backdrop" onclick={cancel}>
  <div class="dialog" onclick={(e) => e.stopPropagation()}>
    <div class="dlg-head"><span>{TITLES[kind] ?? '调整'}</span><button class="x" onclick={cancel}>✕</button></div>
    <div class="dlg-body">
      {#if !ok}
        <p class="warn">当前图层不可用（无像素或已锁定）。</p>
      {:else if kind === 'brightnessContrast'}
        <div class="f"><NumberField label="亮度" min={-100} max={100} slider bind:value={brightness} onchange={changed} /></div>
        <div class="f"><NumberField label="对比度" min={-100} max={100} slider bind:value={contrast} onchange={changed} /></div>
      {:else if kind === 'levels'}
        <Histogram {hist} />
        <div class="f"><NumberField label="输入黑" min={0} max={254} slider bind:value={inBlack} onchange={changed} /></div>
        <div class="f"><NumberField label="灰度" min={0.1} max={9.99} step={0.01} slider bind:value={gamma} onchange={changed} /></div>
        <div class="f"><NumberField label="输入白" min={1} max={255} slider bind:value={inWhite} onchange={changed} /></div>
        <div class="f"><NumberField label="输出黑" min={0} max={255} slider bind:value={outBlack} onchange={changed} /></div>
        <div class="f"><NumberField label="输出白" min={0} max={255} slider bind:value={outWhite} onchange={changed} /></div>
      {:else if kind === 'curves'}
        <CurveEditor onlut={onCurve} />
      {:else if kind === 'exposure'}
        <div class="f"><NumberField label="曝光(档)" min={-5} max={5} step={0.05} slider bind:value={stops} onchange={changed} /></div>
      {:else if kind === 'saturation'}
        <div class="f"><NumberField label="饱和度" min={-100} max={100} slider bind:value={sat} onchange={changed} /></div>
      {:else if kind === 'colorBalance'}
        <div class="f"><NumberField label="红" min={-100} max={100} slider bind:value={rShift} onchange={changed} /></div>
        <div class="f"><NumberField label="绿" min={-100} max={100} slider bind:value={gShift} onchange={changed} /></div>
        <div class="f"><NumberField label="蓝" min={-100} max={100} slider bind:value={bShift} onchange={changed} /></div>
      {:else if kind === 'threshold'}
        <Histogram {hist} />
        <div class="f"><NumberField label="阈值" min={1} max={255} slider bind:value={thresholdLevel} onchange={changed} /></div>
      {:else if kind === 'blackWhite'}
        <p class="warn">将当前图层转为灰度。</p>
      {:else if kind === 'invert'}
        <p class="warn">反相当前图层颜色。</p>
      {/if}
    </div>
    <div class="dlg-foot">
      <span class="spacer"></span>
      <button onclick={cancel}>取消</button>
      <button class="btn-confirm" onclick={confirm} disabled={!ok}>确定</button>
    </div>
  </div>
</div>

<style>
  .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.55);
    display: flex; align-items: center; justify-content: center; z-index: 1000; }
  .dialog { background: var(--bg-secondary); border: 1px solid var(--border);
    border-radius: 8px; width: 300px; color: var(--text-primary); }
  .dlg-head { display: flex; align-items: center; justify-content: space-between;
    padding: 10px 14px; border-bottom: 1px solid var(--border); font-size: 13px; font-weight: 600; }
  .dlg-head .x { background: none; border: none; color: var(--text-secondary); cursor: pointer; }
  .dlg-body { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
  .f { display: flex; }
  .warn { font-size: 12px; color: var(--text-secondary); margin: 0; }
  .dlg-foot { display: flex; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--border); }
  .dlg-foot .spacer { flex: 1; }
  .dlg-foot button { padding: 5px 14px; border-radius: 4px; border: 1px solid var(--border);
    background: var(--bg-tertiary); color: var(--text-primary); font-size: 12px; cursor: pointer; }
  .dlg-foot .btn-confirm { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
  .dlg-foot button:disabled { opacity: 0.4; cursor: default; }
</style>
