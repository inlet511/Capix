<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { createDocument } from '../engine';
  import NumberField from './NumberField.svelte';

  interface Props { onclose: () => void; }
  let { onclose }: Props = $props();

  let w = $state(editor.prefs.defaultDocW);
  let h = $state(editor.prefs.defaultDocH);
  let bg = $state<'white' | 'transparent'>('white');

  // Preset management (managed + persisted in the store).
  let managing = $state(false);
  let newLabel = $state('');
  // True only when a pointer press began on the backdrop itself (see markup).
  let backdropPress = false;

  function usePreset(p: { w: number; h: number }) { w = p.w; h = p.h; }

  function addPreset() {
    editor.addDocPreset(newLabel, w, h);
    newLabel = '';
  }

  function create() {
    const dw = Math.max(1, Math.round(w));
    const dh = Math.max(1, Math.round(h));
    const doc = createDocument(dw, dh);
    const bgLayer = doc.layers[0];

    if (bg === 'transparent' && bgLayer?.pixels) {
      // Clear the auto-created opaque white background.
      bgLayer.pixels.data.fill(0);
    }

    // replaceDocument uploads all layer pixels to the GPU and marks clean.
    editor.replaceDocument(doc);
    editor.currentPath = null;
    onclose();
  }
</script>

<!-- Close only when the click both starts AND ends on the backdrop itself.
     Guarding on the press origin avoids spurious closes when an inner element
     (e.g. a NumberField that re-rendered) makes the browser retarget the click
     to the backdrop. -->
<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="modal-backdrop"
     onpointerdown={(e) => { backdropPress = e.target === e.currentTarget; }}
     onclick={(e) => { if (backdropPress && e.target === e.currentTarget) onclose(); }}>
  <div class="dialog">
    <div class="dlg-head"><span>新建文档</span><button class="x" onclick={onclose}>✕</button></div>
    <div class="dlg-body">
      <div class="presets-head">
        <span class="sec-label">预设</span>
        <button class="link" onclick={() => managing = !managing}>{managing ? '完成' : '管理'}</button>
      </div>
      <div class="presets">
        {#each editor.docPresets as p, i (p.label + i)}
          <div class="preset-wrap">
            <button class="preset" class:sel={w === p.w && h === p.h} onclick={() => usePreset(p)}>{p.label}</button>
            {#if managing}
              <button class="preset-del" title="删除此预设" onclick={() => editor.removeDocPreset(i)}>✕</button>
            {/if}
          </div>
        {/each}
        {#if editor.docPresets.length === 0}
          <span class="empty-presets">暂无预设</span>
        {/if}
      </div>
      {#if managing}
        <div class="add-preset">
          <input class="preset-name" type="text" placeholder="预设名称（留空自动用尺寸）" bind:value={newLabel} />
          <button class="btn-sm" onclick={addPreset}>添加当前尺寸 {Math.round(w)}×{Math.round(h)}</button>
        </div>
      {/if}
      <div class="row"><NumberField label="宽度" unit="px" min={1} max={16000} bind:value={w} /></div>
      <div class="row"><NumberField label="高度" unit="px" min={1} max={16000} bind:value={h} /></div>
      <div class="row bg-row">
        <span class="bg-label">背景</span>
        <label><input type="radio" value="white" bind:group={bg} /> 白色</label>
        <label><input type="radio" value="transparent" bind:group={bg} /> 透明</label>
      </div>
    </div>
    <div class="dlg-foot">
      <span class="spacer"></span>
      <button onclick={onclose}>取消</button>
      <button class="btn-confirm" onclick={create}>创建</button>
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
  .dlg-body { padding: 14px; display: flex; flex-direction: column; gap: 10px; }
  .presets-head { display: flex; align-items: center; justify-content: space-between; }
  .sec-label { color: var(--text-secondary); font-size: 11px; }
  .link { background: none; border: none; color: var(--accent); font-size: 11px; cursor: pointer; padding: 0; }
  .link:hover { text-decoration: underline; }
  .presets { display: flex; flex-wrap: wrap; gap: 6px; }
  .preset-wrap { position: relative; display: inline-flex; }
  .preset { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-primary); padding: 4px 8px; font-size: 11px; cursor: pointer; }
  .preset:hover { border-color: var(--accent); }
  .preset.sel { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
  .preset-del { position: absolute; top: -6px; right: -6px; width: 15px; height: 15px; padding: 0;
    border-radius: 50%; border: 1px solid var(--border); background: var(--bg-primary);
    color: var(--text-secondary); font-size: 9px; line-height: 1; cursor: pointer; }
  .preset-del:hover { background: #e11d48; color: #fff; border-color: #e11d48; }
  .empty-presets { color: var(--text-secondary); font-size: 11px; }
  .add-preset { display: flex; gap: 6px; align-items: center; }
  .preset-name { flex: 1; min-width: 0; background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-primary); font-size: 11px; padding: 4px 6px; }
  .btn-sm { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-primary); font-size: 11px; padding: 4px 8px; cursor: pointer; white-space: nowrap; }
  .btn-sm:hover { border-color: var(--accent); }
  .row { display: flex; align-items: center; }
  .bg-row { gap: 12px; font-size: 12px; }
  .bg-label { color: var(--text-secondary); font-size: 11px; }
  .bg-row label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
  .dlg-foot { display: flex; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--border); }
  .dlg-foot .spacer { flex: 1; }
  .dlg-foot button { padding: 5px 14px; border-radius: 4px; border: 1px solid var(--border);
    background: var(--bg-tertiary); color: var(--text-primary); font-size: 12px; cursor: pointer; }
  .dlg-foot .btn-confirm { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
</style>
