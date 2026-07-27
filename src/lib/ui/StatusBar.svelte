<script lang="ts">
  import { editor } from '../stores/editor.svelte';

  let zoomPercent = $derived(Math.round(editor.zoom * 100));
</script>

<div class="statusbar">
  <span>{editor.doc.width} × {editor.doc.height} px</span>
  <span>缩放: {zoomPercent}%</span>
  <span>工具: {editor.activeTool}</span>
</div>

<style>
  .statusbar {
    display: flex;
    align-items: center;
    gap: 24px;
    height: 22px;
    padding: 0 12px;
    background: var(--bg-secondary);
    border-top: 1px solid var(--border);
    color: var(--text-secondary);
    font-size: 11px;
  }
</style>
