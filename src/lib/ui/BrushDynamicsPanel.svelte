<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { StrokeSession, hexToRgb } from '../engine';
  import NumberField from './NumberField.svelte';

  // Brush dynamics popover: spacing + 4 jitter sliders, with a live preview
  // strip that paints a fixed S-curve using the current settings so the effect
  // is visible before committing to the canvas. Opened from the options bar.

  let open = $state(false);
  let pos = $state<{ x: number; y: number } | null>(null);
  let triggerEl: HTMLButtonElement;
  let previewCanvas: HTMLCanvasElement | undefined = $state();

  const PW = 240, PH = 60;

  function toggle() {
    if (!open && !pos && triggerEl) {
      const r = triggerEl.getBoundingClientRect();
      // Anchor below the trigger; nudge left so the 300px panel stays on screen.
      pos = { x: Math.max(8, r.right - 300), y: r.bottom + 4 };
    }
    open = !open;
  }

  // Drag the panel by its header.
  let drag: { dx: number; dy: number } | null = null;
  function onHeaderDown(e: PointerEvent) {
    if (!pos) return;
    // Don't start a drag (and don't capture the pointer) when pressing a control
    // in the header like the close button — capturing would swallow its click.
    if ((e.target as HTMLElement).closest('button')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { dx: e.clientX - pos.x, dy: e.clientY - pos.y };
  }
  function onHeaderMove(e: PointerEvent) {
    if (!drag || !pos) return;
    pos = { x: e.clientX - drag.dx, y: e.clientY - drag.dy };
  }
  function onHeaderUp() { drag = null; }

  // Repaint the preview whenever any dynamic (or the colors/size/hardness) change.
  $effect(() => {
    // Touch the reactive deps so the effect re-runs on change.
    const deps = [
      editor.brushSpacing, editor.brushPositionJitter,
      editor.brushSizeJitter, editor.brushSizePositionLink, editor.brushAngleJitter,
      editor.brushHueJitter, editor.brushSaturationJitter, editor.brushBrightnessJitter,
      editor.brushOpacityJitter,
      editor.brushSize, editor.brushHardness, editor.brushType,
      editor.foregroundColor, editor.brushHeadId, open,
    ];
    void deps;
    if (!open || !previewCanvas) return;
    drawPreview();
  });

  function pct(v: number) { return Math.round(v * 100); }

  let presetName = $state('');
  function saveCurrentPreset() {
    editor.addBrushPreset(presetName);
    presetName = '';
  }

  function drawPreview() {
    const canvas = previewCanvas!;
    const ctx = canvas.getContext('2d')!;

    // Pre-fill the buffer with an opaque dark background. The StrokeSession
    // snapshots this as its base and composites the stroke over it in linear
    // light, so a single putImageData shows the stroke correctly blended — no
    // separate compositing pass needed.
    const img = new ImageData(PW, PH);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) { d[i] = 43; d[i + 1] = 43; d[i + 2] = 43; d[i + 3] = 255; }

    // Preview uses a moderate brush size independent of the (possibly huge) real
    // size, so the S-curve fits; jitter fractions are size-relative so the look
    // still tracks. Cap at ~ PH/2.5.
    const size = Math.min(editor.brushSize, PH / 2.5);
    const s = new StrokeSession(img, PW, PH, {
      size,
      hardness: editor.brushHardness,
      color: hexToRgb(editor.foregroundColor),
      brushType: editor.brushType,
      stamp: editor.activeBrushStamp,
      spacing: editor.brushSpacing,
      opacity: editor.foregroundAlpha,
      positionJitter: editor.brushPositionJitter,
      sizeJitter: editor.brushSizeJitter,
      sizePositionLink: editor.brushSizePositionLink,
      angleJitter: editor.brushAngleJitter,
      hueJitter: editor.brushHueJitter,
      saturationJitter: editor.brushSaturationJitter,
      brightnessJitter: editor.brushBrightnessJitter,
      opacityJitter: editor.brushOpacityJitter,
      seed: 12345, // fixed so the preview is stable while dragging sliders
    });
    // A gentle S-curve across the strip.
    const y0 = PH / 2, amp = PH / 3.5;
    const n = 48;
    const margin = size + 2;
    s.begin(margin, y0);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const x = margin + t * (PW - 2 * margin);
      const y = y0 + Math.sin(t * Math.PI * 2) * amp;
      s.to(x, y);
    }
    ctx.putImageData(img, 0, 0);
  }

</script>

<button class="trigger" class:active={open} bind:this={triggerEl} onclick={toggle} title="笔触">
  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor">
    <path d="M12 8a4 4 0 100 8 4 4 0 000-8zm8.9 4a7 7 0 00-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 00-2-1.2l-.4-2.6H9.9l-.4 2.6a7 7 0 00-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 000 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 002 1.2l.4 2.6h4.2l.4-2.6a7 7 0 002-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z"/>
  </svg>
  <span>笔触</span>
</button>

{#if open && pos}
  <div class="panel" style="left:{pos.x}px; top:{pos.y}px">
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="panel-head"
         onpointerdown={onHeaderDown}
         onpointermove={onHeaderMove}
         onpointerup={onHeaderUp}>
      <span class="panel-title">笔触</span>
      <button class="panel-close" onclick={() => (open = false)} title="关闭">✕</button>
    </div>
    <div class="panel-body">
      <div class="row">
        <NumberField label="间距" unit="%" min={0} max={100} slider width={44}
          value={pct(editor.brushSpacing)} onchange={(v) => editor.brushSpacing = v / 100} />
      </div>
      <div class="row">
        <NumberField label="位置抖动" unit="px" min={0} max={200} growMax={1000} slider width={44}
          bind:value={editor.brushPositionJitter} />
      </div>
      <div class="row">
        <NumberField label="大小抖动" unit="%" min={0} max={100} slider width={44}
          value={pct(editor.brushSizeJitter)} onchange={(v) => editor.brushSizeJitter = v / 100} />
      </div>
      <div class="row">
        <NumberField label="位置关联" unit="%" min={0} max={100} slider width={44}
          value={pct(editor.brushSizePositionLink)} onchange={(v) => editor.brushSizePositionLink = v / 100} />
      </div>
      <div class="row">
        <NumberField label="角度抖动" unit="%" min={0} max={100} slider width={44}
          value={pct(editor.brushAngleJitter)} onchange={(v) => editor.brushAngleJitter = v / 100} />
      </div>

      <div class="section-label">颜色抖动（基于前景色）</div>
      <div class="row">
        <NumberField label="色相" unit="%" min={0} max={100} slider width={44}
          value={pct(editor.brushHueJitter)} onchange={(v) => editor.brushHueJitter = v / 100} />
      </div>
      <div class="row">
        <NumberField label="饱和度" unit="%" min={0} max={100} slider width={44}
          value={pct(editor.brushSaturationJitter)} onchange={(v) => editor.brushSaturationJitter = v / 100} />
      </div>
      <div class="row">
        <NumberField label="亮度" unit="%" min={0} max={100} slider width={44}
          value={pct(editor.brushBrightnessJitter)} onchange={(v) => editor.brushBrightnessJitter = v / 100} />
      </div>

      <div class="row">
        <NumberField label="透明抖动" unit="%" min={0} max={100} slider width={44}
          value={pct(editor.brushOpacityJitter)} onchange={(v) => editor.brushOpacityJitter = v / 100} />
      </div>
      <div class="preview-wrap">
        <span class="pv-label">预览</span>
        <canvas bind:this={previewCanvas} width={PW} height={PH} class="preview"></canvas>
      </div>

      <!-- Saved "笔触" presets (dynamics only, no brush shape). -->
      <div class="section-label">笔触</div>
      {#if editor.brushPresets.length > 0}
        <div class="presets">
          {#each editor.brushPresets as p, i}
            <div class="preset">
              <button class="preset-apply" title="应用笔触" onclick={() => editor.applyBrushPreset(p)}>{p.label}</button>
              <button class="preset-del" title="删除" onclick={() => editor.removeBrushPreset(i)}>✕</button>
            </div>
          {/each}
        </div>
      {/if}
      <div class="save-row">
        <input class="preset-name" placeholder="笔触名称" bind:value={presetName}
               onkeydown={(e) => e.key === 'Enter' && saveCurrentPreset()} />
        <button class="save-btn" onclick={saveCurrentPreset}>存为笔触</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .trigger {
    display: inline-flex; align-items: center; gap: 5px;
    background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; padding: 3px 8px; cursor: pointer;
    color: var(--text-primary); font-size: 11px;
  }
  .trigger:hover, .trigger.active { border-color: var(--accent); color: var(--text-active); background: var(--accent); }
  .panel {
    position: fixed;
    background: var(--bg-secondary); border: 1px solid var(--border);
    border-radius: 6px; box-shadow: 0 6px 20px rgba(0,0,0,0.5);
    z-index: 300; width: 300px;
  }
  .panel-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 5px 6px 5px 10px; cursor: move;
    border-bottom: 1px solid var(--border); user-select: none;
    background: var(--bg-tertiary); border-radius: 6px 6px 0 0;
  }
  .panel-title { font-size: 11px; color: var(--text-secondary); }
  .panel-close {
    background: none; border: none; color: var(--text-secondary);
    cursor: pointer; font-size: 11px; padding: 0 4px; line-height: 1;
  }
  .panel-close:hover { color: var(--text-primary); }
  .panel-body { padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
  .row { display: flex; align-items: center; gap: 8px; justify-content: space-between; }
  .row :global(.numfield) { flex: 1; }
  .row :global(.nf-label) { width: 60px; }
  .preview-wrap { margin-top: 4px; display: flex; flex-direction: column; gap: 4px; }
  .pv-label { color: var(--text-secondary); font-size: 10px; }
  .preview {
    width: 100%; height: 60px; border: 1px solid var(--border); border-radius: 4px;
    display: block;
  }
  .section-label {
    font-size: 10px; color: var(--text-secondary);
    margin-top: 4px; padding-top: 6px; border-top: 1px solid var(--border);
  }
  .presets { display: flex; flex-direction: column; gap: 4px; }
  .preset { display: flex; gap: 4px; }
  .preset-apply {
    flex: 1; text-align: left; background: var(--bg-tertiary);
    border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-primary); padding: 3px 8px; font-size: 11px; cursor: pointer;
  }
  .preset-apply:hover { border-color: var(--accent); background: var(--accent); color: var(--text-active); }
  .preset-del {
    background: none; border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-secondary); cursor: pointer; font-size: 10px; padding: 0 7px;
  }
  .preset-del:hover { border-color: #e11d48; color: #e11d48; }
  .save-row { display: flex; gap: 6px; align-items: center; }
  .preset-name {
    flex: 1; background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-primary); padding: 3px 6px; font-size: 11px;
  }
  .save-btn {
    background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-primary); padding: 3px 10px; font-size: 11px; cursor: pointer; white-space: nowrap;
  }
  .save-btn:hover { border-color: var(--accent); background: var(--accent); color: var(--text-active); }
</style>
