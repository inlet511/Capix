<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { invoke } from '@tauri-apps/api/core';
  import NumberField from './NumberField.svelte';

  interface Props { onclose: () => void; }
  let { onclose }: Props = $props();

  type Cat = 'general' | 'brushes' | 'interface';
  let cat = $state<Cat>('general');

  // Edit a local copy; commit on 确定 (需求7).
  let defaultDocW = $state(editor.prefs.defaultDocW);
  let defaultDocH = $state(editor.prefs.defaultDocH);
  let accent = $state(editor.prefs.accent);

  let brushDir = $state('');
  $effect(() => { invoke<string>('brush_heads_dir').then(d => brushDir = d).catch(() => {}); });

  function openBrushFolder() { invoke('open_brush_heads_dir').catch(() => {}); }
  function refreshHeads() { editor.reloadBrushHeadsFn?.(); }

  function apply() {
    editor.prefs = { ...editor.prefs, defaultDocW, defaultDocH, accent };
    editor.savePrefs();
    onclose();
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="modal-backdrop" onclick={onclose}>
  <div class="dialog" onclick={(e) => e.stopPropagation()}>
    <div class="dlg-head"><span>首选项</span><button class="x" onclick={onclose}>✕</button></div>
    <div class="dlg-main">
      <div class="cats">
        <button class:sel={cat === 'general'} onclick={() => cat = 'general'}>常规</button>
        <button class:sel={cat === 'brushes'} onclick={() => cat = 'brushes'}>笔形</button>
        <button class:sel={cat === 'interface'} onclick={() => cat = 'interface'}>界面</button>
      </div>
      <div class="cat-body">
        {#if cat === 'general'}
          <div class="grp-title">新建文档默认尺寸</div>
          <div class="row"><NumberField label="宽度" unit="px" min={1} max={16000} bind:value={defaultDocW} /></div>
          <div class="row"><NumberField label="高度" unit="px" min={1} max={16000} bind:value={defaultDocH} /></div>
        {:else if cat === 'brushes'}
          <div class="grp-title">笔形素材目录</div>
          <p class="desc">把黑白 PNG 放入此目录，即可作为自定义笔形出现在画笔笔形选择中（白色=不透明）。</p>
          <div class="path">{brushDir}</div>
          <div class="row btns">
            <button class="btn" onclick={openBrushFolder}>打开目录</button>
            <button class="btn" onclick={refreshHeads}>重新扫描</button>
          </div>
          <div class="desc">当前已加载 {editor.brushHeads.length} 个自定义笔形。</div>
        {:else if cat === 'interface'}
          <div class="grp-title">主题强调色</div>
          <div class="row">
            <input type="color" bind:value={accent} />
            <span class="desc">用于按钮高亮、选中项、分割条等。</span>
          </div>
        {/if}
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
    border-radius: 8px; width: 460px; color: var(--text-primary); }
  .dlg-head { display: flex; align-items: center; justify-content: space-between;
    padding: 10px 14px; border-bottom: 1px solid var(--border); font-size: 13px; font-weight: 600; }
  .dlg-head .x { background: none; border: none; color: var(--text-secondary); cursor: pointer; }
  .dlg-main { display: flex; min-height: 220px; }
  .cats { display: flex; flex-direction: column; gap: 2px; padding: 10px; border-right: 1px solid var(--border); width: 96px; flex: 0 0 auto; }
  .cats button { text-align: left; background: none; border: none; color: var(--text-primary);
    padding: 6px 10px; border-radius: 4px; font-size: 12px; cursor: pointer; }
  .cats button:hover { background: var(--bg-tertiary); }
  .cats button.sel { background: var(--accent); color: var(--text-active); }
  .cat-body { flex: 1; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
  .grp-title { font-size: 12px; font-weight: 600; color: var(--text-primary); }
  .desc { font-size: 11px; color: var(--text-secondary); margin: 0; line-height: 1.5; }
  .path { font-family: monospace; font-size: 11px; color: var(--text-secondary);
    background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px; padding: 6px 8px; word-break: break-all; }
  .row { display: flex; align-items: center; gap: 8px; }
  .btns { gap: 8px; }
  .btn { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-primary); padding: 5px 12px; font-size: 12px; cursor: pointer; }
  .btn:hover { background: var(--accent); color: var(--text-active); }
  input[type=color] { width: 40px; height: 26px; padding: 0; border: 1px solid var(--border);
    background: none; border-radius: 3px; cursor: pointer; }
  .dlg-foot { display: flex; gap: 8px; padding: 10px 14px; border-top: 1px solid var(--border); }
  .dlg-foot .spacer { flex: 1; }
  .dlg-foot button { padding: 5px 14px; border-radius: 4px; border: 1px solid var(--border);
    background: var(--bg-tertiary); color: var(--text-primary); font-size: 12px; cursor: pointer; }
  .dlg-foot .btn-confirm { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
</style>
