<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import type { LayerStyle } from '../engine';
  import NumberField from './NumberField.svelte';

  interface Props { onclose: () => void; }
  let { onclose }: Props = $props();

  const layer = editor.activeLayer;

  // Floating, draggable window (not a centered modal — it would block the canvas
  // it's editing). Starts offset toward the top-left so the artwork stays clear.
  let pos = $state<{ x: number; y: number }>({ x: 80, y: 90 });
  let drag: { dx: number; dy: number } | null = null;
  function onHeaderDown(e: PointerEvent) {
    // Don't start a drag when pressing the close button (would swallow its click).
    if ((e.target as HTMLElement).closest('button')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { dx: e.clientX - pos.x, dy: e.clientY - pos.y };
  }
  function onHeaderMove(e: PointerEvent) {
    if (!drag) return;
    pos = { x: e.clientX - drag.dx, y: e.clientY - drag.dy };
  }
  function onHeaderUp() { drag = null; }

  // Default parameters for each effect, used when first enabled.
  function defaults(): Required<LayerStyle> {
    return {
      dropShadow: { enabled: false, color: '#000000', opacity: 0.5, offsetX: 6, offsetY: 6, blur: 8 },
      outerGlow: { enabled: false, color: '#ffd24d', opacity: 0.7, blur: 12, spread: 0.1 },
      stroke: { enabled: false, color: '#000000', opacity: 1, width: 4, position: 'outer' },
      colorOverlay: { enabled: false, color: '#ff3060', opacity: 1 },
    };
  }

  // Working copy: merge existing style over defaults so every effect has params.
  const base = defaults();
  const existing = layer?.style ?? {};
  let style = $state<Required<LayerStyle>>({
    dropShadow: { ...base.dropShadow, ...existing.dropShadow },
    outerGlow: { ...base.outerGlow, ...existing.outerGlow },
    stroke: { ...base.stroke, ...existing.stroke },
    colorOverlay: { ...base.colorOverlay, ...existing.colorOverlay },
  });

  // Which effect's params are shown on the right.
  let active = $state<'dropShadow' | 'outerGlow' | 'stroke' | 'colorOverlay'>('dropShadow');

  const effects = [
    { key: 'dropShadow', label: '投影' },
    { key: 'outerGlow', label: '外发光' },
    { key: 'stroke', label: '描边' },
    { key: 'colorOverlay', label: '颜色叠加' },
  ] as const;

  // Push the working style to the layer for live preview on every change.
  function apply() {
    if (!layer) return;
    editor.setLayerStyle(layer.id, $state.snapshot(style) as LayerStyle);
  }

  // Remove all styles from the layer and close.
  function clearAll() {
    if (layer) editor.setLayerStyle(layer.id, null);
    onclose();
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="dialog" style="left:{pos.x}px; top:{pos.y}px">
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="dlg-head" onpointerdown={onHeaderDown} onpointermove={onHeaderMove} onpointerup={onHeaderUp}>
      <span>图层样式{layer ? ` — ${layer.name}` : ''}</span>
      <button class="x" onclick={onclose}>✕</button>
    </div>
    <div class="dlg-body">
      <!-- Left: effect list with enable checkboxes -->
      <div class="effect-list">
        {#each effects as e}
          <div class="effect-row" class:sel={active === e.key}>
            <input type="checkbox" bind:checked={style[e.key].enabled} onchange={apply} />
            <button class="effect-name" onclick={() => active = e.key}>{e.label}</button>
          </div>
        {/each}
      </div>

      <!-- Right: params for the active effect -->
      <div class="params">
        {#if active === 'dropShadow'}
          <div class="p-row"><span class="p-label">颜色</span>
            <input type="color" bind:value={style.dropShadow.color} oninput={apply} /></div>
          <div class="p-row"><NumberField label="不透明度" unit="%" min={0} max={100} slider width={44}
            value={Math.round(style.dropShadow.opacity * 100)} onchange={(v) => { style.dropShadow.opacity = v / 100; apply(); }} /></div>
          <div class="p-row"><NumberField label="X 偏移" unit="px" min={-200} max={200} slider width={44}
            bind:value={style.dropShadow.offsetX} onchange={apply} /></div>
          <div class="p-row"><NumberField label="Y 偏移" unit="px" min={-200} max={200} slider width={44}
            bind:value={style.dropShadow.offsetY} onchange={apply} /></div>
          <div class="p-row"><NumberField label="模糊" unit="px" min={0} max={100} slider width={44}
            bind:value={style.dropShadow.blur} onchange={apply} /></div>
        {:else if active === 'outerGlow'}
          <div class="p-row"><span class="p-label">颜色</span>
            <input type="color" bind:value={style.outerGlow.color} oninput={apply} /></div>
          <div class="p-row"><NumberField label="不透明度" unit="%" min={0} max={100} slider width={44}
            value={Math.round(style.outerGlow.opacity * 100)} onchange={(v) => { style.outerGlow.opacity = v / 100; apply(); }} /></div>
          <div class="p-row"><NumberField label="扩展" unit="%" min={0} max={100} slider width={44}
            value={Math.round(style.outerGlow.spread * 100)} onchange={(v) => { style.outerGlow.spread = v / 100; apply(); }} /></div>
          <div class="p-row"><NumberField label="大小" unit="px" min={0} max={100} slider width={44}
            bind:value={style.outerGlow.blur} onchange={apply} /></div>
        {:else if active === 'stroke'}
          <div class="p-row"><span class="p-label">颜色</span>
            <input type="color" bind:value={style.stroke.color} oninput={apply} /></div>
          <div class="p-row"><NumberField label="不透明度" unit="%" min={0} max={100} slider width={44}
            value={Math.round(style.stroke.opacity * 100)} onchange={(v) => { style.stroke.opacity = v / 100; apply(); }} /></div>
          <div class="p-row"><NumberField label="宽度" unit="px" min={1} max={100} slider width={44}
            bind:value={style.stroke.width} onchange={apply} /></div>
          <div class="p-row"><span class="p-label">位置</span>
            <select bind:value={style.stroke.position} onchange={apply}>
              <option value="outer">外部</option>
              <option value="inner">内部</option>
              <option value="center">居中</option>
            </select></div>
        {:else if active === 'colorOverlay'}
          <div class="p-row"><span class="p-label">颜色</span>
            <input type="color" bind:value={style.colorOverlay.color} oninput={apply} /></div>
          <div class="p-row"><NumberField label="不透明度" unit="%" min={0} max={100} slider width={44}
            value={Math.round(style.colorOverlay.opacity * 100)} onchange={(v) => { style.colorOverlay.opacity = v / 100; apply(); }} /></div>
        {/if}
      </div>
    </div>
    <div class="dlg-foot">
      <button onclick={clearAll}>清除样式</button>
      <span class="spacer"></span>
      <button class="btn-confirm" onclick={onclose}>完成</button>
    </div>
</div>

<style>
  .dialog { position: fixed; background: var(--bg-secondary); border: 1px solid var(--border);
    border-radius: 8px; width: 440px; color: var(--text-primary); z-index: 1000;
    box-shadow: 0 8px 28px rgba(0,0,0,0.5); }
  .dlg-head { display: flex; align-items: center; justify-content: space-between;
    padding: 10px 14px; border-bottom: 1px solid var(--border); font-size: 13px; font-weight: 600;
    cursor: move; user-select: none; }
  .dlg-head .x { background: none; border: none; color: var(--text-secondary); cursor: pointer; }
  .dlg-body { display: flex; gap: 0; }
  .effect-list { width: 140px; border-right: 1px solid var(--border); padding: 8px 0; }
  .effect-row { display: flex; align-items: center; gap: 6px; padding: 4px 12px; }
  .effect-row.sel { background: var(--bg-tertiary); }
  .effect-name { flex: 1; text-align: left; background: none; border: none;
    color: var(--text-primary); font-size: 12px; cursor: pointer; padding: 2px 0; }
  .params { flex: 1; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; min-height: 180px; }
  .p-row { display: flex; align-items: center; gap: 8px; }
  .p-label { color: var(--text-secondary); font-size: 11px; width: 60px; }
  .p-row select, .p-row input[type=color] {
    background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-primary); font-size: 11px; padding: 2px; }
  .p-row input[type=color] { width: 40px; height: 22px; padding: 1px; cursor: pointer; }
  .dlg-foot { display: flex; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--border); align-items: center; }
  .dlg-foot .spacer { flex: 1; }
  .dlg-foot button { padding: 5px 14px; border-radius: 4px; border: 1px solid var(--border);
    background: var(--bg-tertiary); color: var(--text-primary); font-size: 12px; cursor: pointer; }
  .dlg-foot .btn-confirm { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
</style>
