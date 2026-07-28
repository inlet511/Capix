<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import NumberField from './NumberField.svelte';

  interface Props { onclose: () => void; }
  let { onclose }: Props = $props();

  const ow = editor.doc.width, oh = editor.doc.height;
  const aspect = ow / oh;
  let w = $state(ow);
  let h = $state(oh);
  let linked = $state(true);

  function onW(v: number) {
    w = v;
    if (linked) h = Math.max(1, Math.round(v / aspect));
  }
  function onH(v: number) {
    h = v;
    if (linked) w = Math.max(1, Math.round(v * aspect));
  }
  function apply() {
    editor.resizeImage(w, h);
    onclose();
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="modal-backdrop" onclick={onclose}>
  <div class="dialog" onclick={(e) => e.stopPropagation()}>
    <div class="dlg-head"><span>图像大小</span><button class="x" onclick={onclose}>✕</button></div>
    <div class="dlg-body">
      <div class="row"><NumberField label="宽度" unit="px" min={1} max={10000} value={w} onchange={onW} /></div>
      <div class="row"><NumberField label="高度" unit="px" min={1} max={10000} value={h} onchange={onH} /></div>
      <label class="link"><input type="checkbox" bind:checked={linked} /> 约束比例</label>
    </div>
    <div class="dlg-foot">
      <span class="spacer"></span>
      <button onclick={onclose}>取消</button>
      <button class="btn-confirm" onclick={apply}>确定</button>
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
  .row { display: flex; }
  .link { font-size: 12px; color: var(--text-secondary); display: flex; align-items: center; gap: 6px; }
  .dlg-foot { display: flex; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--border); }
  .dlg-foot .spacer { flex: 1; }
  .dlg-foot button { padding: 5px 14px; border-radius: 4px; border: 1px solid var(--border);
    background: var(--bg-tertiary); color: var(--text-primary); font-size: 12px; cursor: pointer; }
  .dlg-foot .btn-confirm { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
</style>
