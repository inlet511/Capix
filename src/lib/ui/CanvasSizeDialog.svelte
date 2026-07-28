<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import NumberField from './NumberField.svelte';

  interface Props { onclose: () => void; }
  let { onclose }: Props = $props();

  let w = $state(editor.doc.width);
  let h = $state(editor.doc.height);
  // Anchor as (col, row) each in {0, 0.5, 1}. Default center.
  let col = $state(0.5);
  let row = $state(0.5);

  const cells = [
    [0, 0], [0.5, 0], [1, 0],
    [0, 0.5], [0.5, 0.5], [1, 0.5],
    [0, 1], [0.5, 1], [1, 1],
  ] as [number, number][];

  function apply() {
    editor.resizeCanvas(w, h, col, row);
    onclose();
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="modal-backdrop" onclick={onclose}>
  <div class="dialog" onclick={(e) => e.stopPropagation()}>
    <div class="dlg-head"><span>画布大小</span><button class="x" onclick={onclose}>✕</button></div>
    <div class="dlg-body">
      <div class="row"><NumberField label="宽度" unit="px" min={1} max={10000} bind:value={w} /></div>
      <div class="row"><NumberField label="高度" unit="px" min={1} max={10000} bind:value={h} /></div>
      <div class="anchor-label">定位</div>
      <div class="anchor-grid">
        {#each cells as [c, r]}
          <button class="cell" class:sel={col === c && row === r}
                  onclick={() => { col = c; row = r; }} aria-label="锚点"></button>
        {/each}
      </div>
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
  .anchor-label { color: var(--text-secondary); font-size: 11px; }
  .anchor-grid { display: grid; grid-template-columns: repeat(3, 28px); grid-template-rows: repeat(3, 28px); gap: 3px; }
  .cell { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px; cursor: pointer; }
  .cell.sel { background: var(--accent); border-color: var(--accent); }
  .dlg-foot { display: flex; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--border); }
  .dlg-foot .spacer { flex: 1; }
  .dlg-foot button { padding: 5px 14px; border-radius: 4px; border: 1px solid var(--border);
    background: var(--bg-tertiary); color: var(--text-primary); font-size: 12px; cursor: pointer; }
  .dlg-foot .btn-confirm { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
</style>
