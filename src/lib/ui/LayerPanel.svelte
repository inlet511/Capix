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

  // Layers displayed top-to-bottom (reverse of array order)
  let reversed = $derived([...editor.doc.layers].reverse());
</script>

<div class="panel">
  <div class="panel-header">图层</div>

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
  .panel-header {
    padding: 8px 12px; font-weight: 600;
    border-bottom: 1px solid var(--border);
    background: var(--bg-secondary);
  }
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
</style>
