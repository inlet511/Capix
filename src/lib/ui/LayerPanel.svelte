<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { createLayer } from '../engine';

  function addLayer() {
    const layer = createLayer(editor.doc.width, editor.doc.height);
    editor.doc.layers.push(layer);
    editor.doc.activeLayerId = layer.id;
  }

  function deleteLayer() {
    const id = editor.doc.activeLayerId;
    if (!id || editor.doc.layers.length <= 1) return;
    const idx = editor.doc.layers.findIndex(l => l.id === id);
    editor.doc.layers.splice(idx, 1);
    editor.doc.activeLayerId = editor.doc.layers.at(-1)?.id ?? null;
  }

  function toggleVisible(id: string) {
    const layer = editor.doc.layers.find(l => l.id === id);
    if (layer) layer.visible = !layer.visible;
  }

  // Context menu state
  let ctxMenu = $state<{ x: number; y: number; layerId: string } | null>(null);

  function onLayerContextMenu(e: MouseEvent, layerId: string) {
    e.preventDefault();
    editor.setActiveLayer(layerId);
    ctxMenu = { x: e.clientX, y: e.clientY, layerId };
  }

  function closeCtx() { ctxMenu = null; }

  function ctxMergeDown() {
    closeCtx();
    editor.mergeDown();
  }

  function ctxMergeAll() {
    closeCtx();
    editor.mergeAll();
  }

  // Layers displayed top-to-bottom (reverse of array order)
  let reversed = $derived([...editor.doc.layers].reverse());

  // Whether there is a layer below the active one (for disabling mergeDown)
  let canMergeDown = $derived(() => {
    const idx = editor.doc.layers.findIndex(l => l.id === editor.doc.activeLayerId);
    return idx > 0;
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
{#if ctxMenu}
  <div class="ctx-backdrop" onclick={closeCtx}></div>
  <div class="ctx-menu" style="left:{ctxMenu.x}px; top:{ctxMenu.y}px;">
    <button class="ctx-item" onclick={ctxMergeDown} disabled={!canMergeDown()}>向下合并</button>
    <button class="ctx-item" onclick={ctxMergeAll} disabled={editor.doc.layers.length <= 1}>合并全部图层</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" onclick={() => { closeCtx(); deleteLayer(); }}
            disabled={editor.doc.layers.length <= 1}>删除图层</button>
  </div>
{/if}

<div class="panel">
  <div class="layer-props">
    <label>
      不透明度
      <input type="range" min="0" max="100"
        value={(editor.activeLayer?.opacity ?? 1) * 100}
        oninput={(e) => {
          if (editor.activeLayer)
            editor.activeLayer.opacity = +e.currentTarget.value / 100;
        }} />
      <span>{Math.round((editor.activeLayer?.opacity ?? 1) * 100)}%</span>
    </label>
  </div>

  <div class="layer-list">
    {#each reversed as layer (layer.id)}
      <div class="layer-item"
           class:active={layer.id === editor.doc.activeLayerId}
           onclick={() => editor.setActiveLayer(layer.id)}
           oncontextmenu={(e) => onLayerContextMenu(e, layer.id)}
           onkeydown={(e) => { if (e.key === 'Enter') editor.setActiveLayer(layer.id); }}
           role="button" tabindex="0">
        <button class="eye"
                onclick={(e) => { e.stopPropagation(); toggleVisible(layer.id); }}>
          {layer.visible ? '👁' : '⊘'}
        </button>
        <div class="thumb"></div>
        <span class="name">{layer.name}</span>
      </div>
    {/each}
  </div>

  <div class="layer-actions">
    <button onclick={addLayer} title="新建图层">＋</button>
    <button onclick={deleteLayer} title="删除图层">🗑</button>
  </div>
</div>

<style>
  .panel { display: flex; flex-direction: column; height: 100%; }
  .layer-props {
    padding: 8px 12px;
    border-bottom: 1px solid var(--border);
  }
  .layer-props label {
    display: flex; align-items: center; gap: 8px;
    font-size: 11px; color: var(--text-secondary);
  }
  .layer-props input[type=range] { flex: 1; }
  .layer-list { flex: 1; overflow-y: auto; padding: 4px; }
  .layer-item {
    display: flex; align-items: center; gap: 8px;
    padding: 4px; border-radius: 4px; cursor: pointer;
    margin-bottom: 2px;
  }
  .layer-item:hover { background: var(--bg-tertiary); }
  .layer-item.active { background: var(--accent); }
  .eye {
    background: none; border: none; cursor: pointer;
    font-size: 12px; width: 20px;
  }
  .thumb {
    width: 32px; height: 32px;
    background: repeating-conic-gradient(#808080 0% 25%, #a0a0a0 0% 50%) 0/12px 12px;
    border: 1px solid var(--border); border-radius: 2px;
  }
  .name { flex: 1; font-size: 12px; }
  .layer-actions {
    display: flex; gap: 4px; padding: 8px;
    border-top: 1px solid var(--border);
  }
  .layer-actions button {
    background: var(--bg-tertiary); border: none;
    color: var(--text-primary); width: 28px; height: 24px;
    border-radius: 4px; cursor: pointer;
  }
  .layer-actions button:hover { background: var(--accent); }

  /* Right-click context menu */
  .ctx-backdrop {
    position: fixed; inset: 0; z-index: 999;
  }
  .ctx-menu {
    position: fixed; z-index: 1000;
    min-width: 140px;
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: 4px;
    box-shadow: 0 4px 12px rgba(0,0,0,0.5);
    padding: 4px 0;
  }
  .ctx-item {
    display: block; width: 100%; text-align: left;
    background: none; border: none;
    color: var(--text-primary);
    padding: 6px 14px; cursor: pointer; font-size: 12px;
  }
  .ctx-item:hover:not(:disabled) { background: var(--accent); color: var(--text-active); }
  .ctx-item:disabled { opacity: 0.4; cursor: default; }
  .ctx-sep { height: 1px; background: var(--border); margin: 4px 0; }
</style>
