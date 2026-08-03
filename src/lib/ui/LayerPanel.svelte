<script lang="ts">
  import { onMount } from 'svelte';
  import { editor } from '../stores/editor.svelte';
  import { createLayer, BLEND_MODES, type Layer, type BlendMode } from '../engine';
  import { bridge } from '../bridge';

  // Thumbnail size (px). Small, fits the 32px row cell at 2x for crispness.
  const THUMB = 36;

  // Thumbnail refresh: poll pixelVersion every 500ms instead of subscribing to
  // $state — this prevents Svelte from deep-proxying 8MB ImageData on every stroke.
  let thumbVersion = $state(0);
  onMount(() => {
    let last = editor.pixelVersion;
    const id = setInterval(() => {
      if (editor.pixelVersion !== last) {
        last = editor.pixelVersion;
        thumbVersion++;
      }
    }, 500);
    return () => clearInterval(id);
  });

  // Svelte action: paint a shrunk preview of the layer's pixels into a <canvas>.
  // Uses createImageBitmap with resize options to downscale directly from the
  // ImageData without an intermediate full-resolution putImageData.
  function thumb(canvas: HTMLCanvasElement, params: { layer: Layer; v: number }) {
    let layerRef = params.layer;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const ctx = canvas.getContext('2d');
      if (!ctx || !layerRef.pixels) return;
      const dw = editor.doc.width, dh = editor.doc.height;
      const scale = Math.min(THUMB / dw, THUMB / dh);
      const w = Math.max(1, Math.round(dw * scale));
      const h = Math.max(1, Math.round(dh * scale));
      canvas.width = w; canvas.height = h;
      createImageBitmap(layerRef.pixels, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' })
        .then(bmp => { ctx.clearRect(0, 0, w, h); ctx.drawImage(bmp, 0, 0); bmp.close(); })
        .catch(() => {});
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };
    schedule();
    return {
      update(next: { layer: Layer; v: number }) { layerRef = next.layer; schedule(); },
      destroy() { if (raf) cancelAnimationFrame(raf); },
    };
  }

  function addLayer() {
    const layer = createLayer(editor.doc.width, editor.doc.height);
    editor.doc.layers.push(layer);
    editor.doc.activeLayerId = layer.id;
    bridge.uploadLayer(layer.id, layer.pixels!);
    editor.notifyDocChanged();
  }

  function deleteLayer() {
    const id = editor.doc.activeLayerId;
    if (!id || editor.doc.layers.length <= 1) return;
    const idx = editor.doc.layers.findIndex(l => l.id === id);
    editor.doc.layers.splice(idx, 1);
    editor.doc.activeLayerId = editor.doc.layers.at(-1)?.id ?? null;
    bridge.removeLayer(id);
    editor.notifyDocChanged();
  }

  function toggleVisible(id: string) {
    const layer = editor.doc.layers.find(l => l.id === id);
    if (layer) { layer.visible = !layer.visible; editor.notifyDocChanged(); }
  }

  function setBlendMode(mode: BlendMode) {
    const layer = editor.activeLayer;
    if (!layer) return;
    layer.blendMode = mode;
    editor.dirty = true;
    editor.notifyDocChanged();
  }

  // Scroll wheel over the blend-mode select cycles through the modes (wheel down
  // = next mode, up = previous), clamped to the ends. Prevents the panel from
  // scrolling while doing so.
  function onBlendWheel(e: WheelEvent) {
    const layer = editor.activeLayer;
    if (!layer) return;
    e.preventDefault();
    const cur = BLEND_MODES.findIndex(m => m.mode === layer.blendMode);
    const next = Math.max(0, Math.min(BLEND_MODES.length - 1,
      (cur < 0 ? 0 : cur) + (e.deltaY > 0 ? 1 : -1)));
    if (next !== cur) setBlendMode(BLEND_MODES[next].mode);
  }

  function duplicateLayer() {
    editor.duplicateLayer();
  }

  // Context menu state
  let ctxMenu = $state<{ x: number; y: number; layerId: string } | null>(null);

  function onLayerContextMenu(e: MouseEvent, layerId: string) {
    e.preventDefault();
    editor.setActiveLayer(layerId);
    ctxMenu = { x: e.clientX, y: e.clientY, layerId };
  }

  function closeCtx() { ctxMenu = null; }

  // Inline rename: which layer is being renamed + its draft text.
  let renamingId = $state<string | null>(null);
  let renameText = $state('');
  function startRename(layerId: string) {
    const layer = editor.doc.layers.find(l => l.id === layerId);
    if (!layer) return;
    renamingId = layerId;
    renameText = layer.name;
  }
  function commitRename() {
    if (!renamingId) return;
    const layer = editor.doc.layers.find(l => l.id === renamingId);
    const name = renameText.trim();
    if (layer && name) layer.name = name;
    renamingId = null;
  }
  function cancelRename() { renamingId = null; }
  // Focus + select the input when it mounts.
  function autofocus(el: HTMLInputElement) { el.focus(); el.select(); }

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
    <button class="ctx-item" onclick={() => { const id = ctxMenu!.layerId; closeCtx(); startRename(id); }}>重命名…</button>
    <button class="ctx-item" onclick={() => { const id = ctxMenu!.layerId; closeCtx(); editor.duplicateLayer(id); }}>复制图层</button>
    <button class="ctx-item" onclick={() => { const id = ctxMenu!.layerId; closeCtx(); editor.selectLayerPixels(id); }}>选择图层像素</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" onclick={() => { closeCtx(); editor.openDialog('layer-style'); }}>图层样式…</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" onclick={ctxMergeDown} disabled={!canMergeDown()}>向下合并</button>
    <button class="ctx-item" onclick={ctxMergeAll} disabled={editor.doc.layers.length <= 1}>合并全部图层</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" onclick={() => { closeCtx(); deleteLayer(); }}
            disabled={editor.doc.layers.length <= 1}>删除图层</button>
  </div>
{/if}

<div class="panel">
  <div class="layer-props">
    <label class="blend">
      模式
      <select value={editor.activeLayer?.blendMode ?? 'normal'}
        disabled={!editor.activeLayer}
        onwheel={onBlendWheel}
        onchange={(e) => setBlendMode(e.currentTarget.value as BlendMode)}>
        {#each BLEND_MODES as bm (bm.mode)}
          <option value={bm.mode}>{bm.label}</option>
        {/each}
      </select>
    </label>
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
           onclick={(e) => {
             // Ctrl/Cmd+click loads the layer's pixels as a selection (PS style).
             if (e.ctrlKey || e.metaKey) { editor.selectLayerPixels(layer.id); return; }
             editor.setActiveLayer(layer.id);
           }}
           ondblclick={(e) => {
             // Don't open the style dialog when double-clicking the eye toggle —
             // toggling visibility twice shouldn't pop the dialog.
             if ((e.target as HTMLElement).closest('.eye')) return;
             editor.setActiveLayer(layer.id); editor.openDialog('layer-style');
           }}
           oncontextmenu={(e) => onLayerContextMenu(e, layer.id)}
           onkeydown={(e) => { if (e.key === 'Enter') editor.setActiveLayer(layer.id); }}
           role="button" tabindex="0">
        <button class="eye"
                onclick={(e) => { e.stopPropagation(); toggleVisible(layer.id); }}>
          {layer.visible ? '👁' : '⊘'}
        </button>
        <div class="thumb"><canvas class="thumb-canvas" use:thumb={{ layer, v: thumbVersion }}></canvas></div>
        {#if renamingId === layer.id}
          <input class="name-input" bind:value={renameText} use:autofocus
                 onclick={(e) => e.stopPropagation()}
                 ondblclick={(e) => e.stopPropagation()}
                 onblur={commitRename}
                 onkeydown={(e) => {
                   if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
                   else if (e.key === 'Escape') { e.preventDefault(); cancelRename(); }
                 }} />
        {:else}
          <span class="name"
                ondblclick={(e) => { e.stopPropagation(); startRename(layer.id); }}
                role="textbox" tabindex="-1">{layer.name}</span>
        {/if}
      </div>
    {/each}
  </div>

  <div class="layer-actions">
    <button onclick={addLayer} title="新建图层">＋</button>
    <button onclick={duplicateLayer} title="复制图层"
            disabled={!editor.activeLayer}>⧉</button>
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
  .layer-props label.blend { margin-bottom: 6px; }
  .layer-props select {
    flex: 1; font-size: 11px;
    background: var(--bg-tertiary); color: var(--text-primary);
    border: 1px solid var(--border); border-radius: 3px; padding: 2px 4px;
  }
  .layer-props select:disabled { opacity: 0.5; }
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
    width: 32px; height: 32px; flex: 0 0 auto;
    display: flex; align-items: center; justify-content: center;
    background: repeating-conic-gradient(#808080 0% 25%, #a0a0a0 0% 50%) 0/8px 8px;
    border: 1px solid var(--border); border-radius: 2px; overflow: hidden;
  }
  .thumb-canvas { max-width: 100%; max-height: 100%; display: block; }
  .name { flex: 1; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name-input {
    flex: 1; min-width: 0; font-size: 12px;
    background: var(--bg-primary, #1e1e1e); color: var(--text-primary);
    border: 1px solid var(--accent); border-radius: 3px; padding: 1px 4px;
  }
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
