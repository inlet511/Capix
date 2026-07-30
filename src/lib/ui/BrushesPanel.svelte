<script lang="ts">
  import { editor } from '../stores/editor.svelte';

  // Dockable "笔触" selector: lists the saved brush-dynamics presets by name and
  // applies one on click. The 笔触 EDITOR lives in the options bar
  // (BrushDynamicsPanel) — that's where presets are created/deleted; this panel
  // is just the picker.
</script>

<div class="brushes-panel">
  {#if editor.brushPresets.length === 0}
    <div class="empty">
      还没有笔触。<br />
      在上方工具选项栏的「笔触」里调好参数后「存为笔触」，就会出现在这里。
    </div>
  {:else}
    <div class="list">
      {#each editor.brushPresets as p, i (p.label + i)}
        <button class="apply" title="应用此笔触" onclick={() => editor.applyBrushPreset(p)}>
          {p.label}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .brushes-panel { height: 100%; overflow-y: auto; padding: 6px; }
  .empty {
    color: var(--text-secondary); font-size: 11px; line-height: 1.6;
    padding: 12px; text-align: center;
  }
  .list { display: flex; flex-direction: column; gap: 4px; }
  .apply {
    text-align: left; background: var(--bg-tertiary);
    border: 1px solid var(--border); border-radius: 4px;
    color: var(--text-primary); padding: 6px 10px; cursor: pointer;
    font-size: 12px;
  }
  .apply:hover { border-color: var(--accent); background: var(--accent); color: var(--text-active); }
</style>
