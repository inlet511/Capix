<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { rgbToHsv, hsvToRgb } from '../engine/color';
  import eyedropperIcon from '../../assets/tool-icons/eyedropper.svg?raw';

  // HSV picker (SAI/PS style): saturation-value square + hue bar, plus swatches.
  // Edits the foreground color. Kept self-contained (no external color libs).
  // rgbToHsv / hsvToRgb are shared with the brush color-jitter code (engine/color).

  function hexToRgb(hex: string) {
    const v = parseInt(hex.slice(1), 16);
    return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
  }
  function rgbToHex(r: number, g: number, b: number) {
    const h = (n: number) => Math.round(n).toString(16).padStart(2, '0');
    return `#${h(r)}${h(g)}${h(b)}`;
  }

  // Local HSV state, synced from the foreground color.
  let h = $state(0), s = $state(0), v = $state(0);
  let syncing = false;

  // Pull HSV from foreground when it changes externally (eyedropper etc.).
  $effect(() => {
    const { r, g, b } = hexToRgb(editor.foregroundColor);
    const hsv = rgbToHsv(r, g, b);
    // Avoid clobbering hue when saturation is 0 (hue is arbitrary then).
    syncing = true;
    h = hsv.s === 0 ? h : hsv.h;
    s = hsv.s; v = hsv.v;
    syncing = false;
  });

  function commit() {
    if (syncing) return;
    const { r, g, b } = hsvToRgb(h, s, v);
    editor.foregroundColor = rgbToHex(r, g, b);
  }

  // SV square interaction.
  let svDrag = false;
  function svPos(e: PointerEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    v = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
    commit();
  }
  function onSvDown(e: PointerEvent) { svDrag = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); svPos(e); }
  function onSvMove(e: PointerEvent) { if (svDrag) svPos(e); }
  function onSvUp(e: PointerEvent) { svDrag = false; (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); }

  // Hue bar interaction.
  let hueDrag = false;
  function huePos(e: PointerEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    h = Math.max(0, Math.min(359.9, ((e.clientX - r.left) / r.width) * 360));
    commit();
  }
  function onHueDown(e: PointerEvent) { hueDrag = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); huePos(e); }
  function onHueMove(e: PointerEvent) { if (hueDrag) huePos(e); }
  function onHueUp(e: PointerEvent) { hueDrag = false; (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); }

  const hueColor = $derived.by(() => { const c = hsvToRgb(h, 1, 1); return rgbToHex(c.r, c.g, c.b); });

  // Alpha bar (vertical, right of the SV square). Top = opaque (100%), bottom =
  // transparent (0%). Dragging sets the foreground alpha.
  let alphaDrag = false;
  function alphaPos(e: PointerEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    editor.foregroundAlpha = 1 - t;
  }
  function onAlphaDown(e: PointerEvent) { alphaDrag = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); alphaPos(e); }
  function onAlphaMove(e: PointerEvent) { if (alphaDrag) alphaPos(e); }
  function onAlphaUp(e: PointerEvent) { alphaDrag = false; (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId); }

  // The SV square can eat a lot of vertical space. Let the user drag a handle
  // below it to shrink/grow its height, freeing room for the swatches. Height
  // is persisted to localStorage; 0/undefined means "auto" (square, 1:1).
  const SV_MIN = 60, SV_MAX = 400;
  let svHeight = $state<number>(loadSvHeight());
  function loadSvHeight(): number {
    const n = Number(localStorage.getItem('capix.colorSvHeight'));
    return Number.isFinite(n) && n >= SV_MIN ? Math.min(n, SV_MAX) : 0; // 0 = auto
  }
  let resizing = $state(false);
  let startY = 0, startH = 0;
  function onResizeDown(e: PointerEvent) {
    resizing = true;
    startY = e.clientY;
    // Resolve current rendered height (handles the initial "auto"/square case).
    // The SV square now lives inside .sv-row (the handle's previous sibling).
    const row = (e.currentTarget as HTMLElement).previousElementSibling as HTMLElement | null;
    const sq = row?.querySelector('.sv') as HTMLElement | null;
    startH = sq ? sq.getBoundingClientRect().height : (svHeight || SV_MIN);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function onResizeMove(e: PointerEvent) {
    if (!resizing) return;
    svHeight = Math.max(SV_MIN, Math.min(SV_MAX, startH + (e.clientY - startY)));
  }
  function onResizeUp(e: PointerEvent) {
    if (!resizing) return;
    resizing = false;
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    try { localStorage.setItem('capix.colorSvHeight', String(Math.round(svHeight))); } catch { /* ignore */ }
  }

  // Rename a swatch group via a prompt (kept lightweight; no modal dialog).
  function renameGroup(i: number) {
    const cur = editor.swatchGroups[i];
    if (!cur) return;
    const name = window.prompt('色板组名称', cur.name);
    if (name != null) editor.renameSwatchGroup(i, name);
  }

  // RGB readout derived from foreground (需求10).
  const rgb = $derived(hexToRgb(editor.foregroundColor));
  function setR(val: number) { const c = hexToRgb(editor.foregroundColor); editor.foregroundColor = rgbToHex(clamp255(val), c.g, c.b); }
  function setG(val: number) { const c = hexToRgb(editor.foregroundColor); editor.foregroundColor = rgbToHex(c.r, clamp255(val), c.b); }
  function setB(val: number) { const c = hexToRgb(editor.foregroundColor); editor.foregroundColor = rgbToHex(c.r, c.g, clamp255(val)); }
  function clamp255(n: number) { return Math.max(0, Math.min(255, Math.round(n || 0))); }

  // Alpha 0-100% ↔ 0-1 (需求10). Applies to the brush/shape foreground.
  const alphaPct = $derived(Math.round(editor.foregroundAlpha * 100));
  // Alpha as a 2-digit hex byte, appended to HEX / used in rgba().
  const alphaByte = $derived(Math.round(editor.foregroundAlpha * 255));
  function alphaHex() { return alphaByte.toString(16).padStart(2, '0'); }

  // Swatch cell size: two presets. Persisted.
  let swatchSize = $state<'large' | 'small'>(loadSwatchSize());
  function loadSwatchSize(): 'large' | 'small' {
    return localStorage.getItem('capix.swatchSize') === 'small' ? 'small' : 'large';
  }
  function setSwatchSize(sz: 'large' | 'small') {
    swatchSize = sz;
    try { localStorage.setItem('capix.swatchSize', sz); } catch { /* ignore */ }
  }

  // Copy a string to the clipboard (WebView clipboard API; text needs no plugin).
  let copied = $state<string | null>(null);
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); copied = text; setTimeout(() => { if (copied === text) copied = null; }, 1000); }
    catch { /* clipboard blocked */ }
  }

  // HEX / RGB readouts include the alpha (#RRGGBBAA / rgba(r,g,b,a)).
  const hexStr = $derived(`${editor.foregroundColor}${alphaHex()}`);
  const rgbStr = $derived(`rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${editor.foregroundAlpha.toFixed(2)})`);

  // Which format is shown; click the button to cycle HEX → RGB.
  let fmtMode = $state<'hex' | 'rgb'>('hex');

  // Parse a typed #RRGGBB or #RRGGBBAA, updating color (and alpha if present).
  function applyHexInput(val: string) {
    const m = val.trim().match(/^#?([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/);
    if (!m) return;
    editor.foregroundColor = `#${m[1].toLowerCase()}`;
    if (m[2]) editor.foregroundAlpha = parseInt(m[2], 16) / 255;
  }

  // Screen/canvas eyedropper with magnifier loupe (需求10). Uses the native
  // EyeDropper API when available (Chromium/WebView2 exposes it and it can sample
  // the whole screen); falls back to activating the in-canvas eyedropper tool.
  let picking = $state(false);
  async function startScreenPick() {
    const EyeDropperCtor = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper;
    if (EyeDropperCtor) {
      picking = true;
      try {
        const res = await new EyeDropperCtor().open();
        if (res?.sRGBHex) editor.foregroundColor = res.sRGBHex;
      } catch { /* cancelled */ }
      picking = false;
    } else {
      // No native API: fall back to the canvas eyedropper tool.
      editor.activeTool = 'eyedropper';
    }
  }
</script>

<div class="color-panel">
  <!-- Foreground/background swatches (moved here from the toolbar). Overlapping
       fg (front) + bg (behind) with swap (X) / reset (D), SAI/PS style.
       The screen eyedropper sits to the right of this area. -->
  <div class="fgbg">
    <div class="swatch-stack">
      <button class="swatch fg" style="background:{editor.foregroundColor}" title="前景色"
              aria-label="前景色"></button>
      <button class="swatch bg" style="background:{editor.backgroundColor}" title="背景色（点击设为前景）"
              aria-label="背景色" onclick={() => editor.foregroundColor = editor.backgroundColor}></button>
    </div>
    <div class="fgbg-ctrls">
      <button class="mini" title="交换前景/背景 (X)" onclick={() => editor.swapColors()}>⇄</button>
      <button class="mini" title="默认黑白 (D)" onclick={() => editor.resetColors()}>◐</button>
    </div>
    <button class="tbtn picker" class:active={picking} title="屏幕拾色器（放大镜）"
            aria-label="屏幕拾色器" onclick={startScreenPick}>{@html eyedropperIcon}</button>
  </div>

  <!-- SV square + vertical alpha bar on its right. -->
  <div class="sv-row">
    <!-- SV square: background is the pure hue, with white→transparent (left→right)
         and transparent→black (top→bottom) gradients layered on top.
         Height is user-resizable via the handle below (0 = auto square). -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="sv" style="background-color:{hueColor};{svHeight ? `height:${svHeight}px;aspect-ratio:auto;` : ''}"
         onpointerdown={onSvDown} onpointermove={onSvMove} onpointerup={onSvUp}>
      <div class="sv-white"></div>
      <div class="sv-black"></div>
      <div class="sv-cursor" style="left:{s * 100}%; top:{(1 - v) * 100}%"></div>
    </div>
    <!-- Vertical alpha slider: a checkerboard shows through the current-color
         gradient (opaque at top → transparent at bottom), so the track itself
         reads as "alpha". -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="alpha-bar" title="不透明度 {alphaPct}%"
         onpointerdown={onAlphaDown} onpointermove={onAlphaMove} onpointerup={onAlphaUp}>
      <div class="alpha-fill" style="--fg:{editor.foregroundColor}"></div>
      <div class="alpha-cursor" style="top:{(1 - editor.foregroundAlpha) * 100}%"></div>
    </div>
  </div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="sv-resize" class:resizing title="拖动调整拾色区域高度"
       onpointerdown={onResizeDown} onpointermove={onResizeMove} onpointerup={onResizeUp}></div>

  <!-- Hue bar -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="hue" onpointerdown={onHueDown} onpointermove={onHueMove} onpointerup={onHueUp}>
    <div class="hue-cursor" style="left:{(h / 360) * 100}%"></div>
  </div>

  <!-- HEX / RGB share one row; the format toggle is a button (looks clickable).
       Values include alpha: #RRGGBBAA and rgba(...). -->
  <div class="fmt-row">
    <button class="fmt-btn" title="点击切换 HEX / RGB"
            onclick={() => fmtMode = fmtMode === 'hex' ? 'rgb' : 'hex'}>{fmtMode === 'hex' ? 'HEX' : 'RGB'}</button>
    {#if fmtMode === 'hex'}
      <input class="fmt-input" type="text" value={hexStr}
             onchange={(e) => applyHexInput((e.currentTarget as HTMLInputElement).value)} />
      <button class="copy" class:done={copied === hexStr} title="复制 HEX" onclick={() => copy(hexStr)}>{copied === hexStr ? '✓' : '⧉'}</button>
    {:else}
      <input class="rgb-input" type="number" min="0" max="255" value={rgb.r} onchange={(e) => setR(+(e.currentTarget as HTMLInputElement).value)} />
      <input class="rgb-input" type="number" min="0" max="255" value={rgb.g} onchange={(e) => setG(+(e.currentTarget as HTMLInputElement).value)} />
      <input class="rgb-input" type="number" min="0" max="255" value={rgb.b} onchange={(e) => setB(+(e.currentTarget as HTMLInputElement).value)} />
      <input class="rgb-input" type="number" min="0" max="255" value={alphaByte}
             onchange={(e) => { editor.foregroundAlpha = Math.max(0, Math.min(255, +(e.currentTarget as HTMLInputElement).value)) / 255; }} />
      <button class="copy" class:done={copied === rgbStr} title="复制 RGBA" onclick={() => copy(rgbStr)}>{copied === rgbStr ? '✓' : '⧉'}</button>
    {/if}
  </div>

  <!-- Swatch group tabs: switch between palettes, add / rename / delete groups. -->
  <div class="group-tabs">
    {#each editor.swatchGroups as g, i}
      <button class="group-tab" class:active={i === editor.activeSwatchGroup}
              title={g.name}
              ondblclick={() => renameGroup(i)}
              onclick={() => editor.selectSwatchGroup(i)}>{g.name}</button>
    {/each}
    <button class="group-add" title="新建色板组" onclick={() => editor.addSwatchGroup()}>+</button>
    {#if editor.swatchGroups.length > 1}
      <button class="group-del" title="删除当前色板组" onclick={() => editor.removeSwatchGroup(editor.activeSwatchGroup)}>🗑</button>
    {/if}
    <!-- Swatch cell size toggle (large / small). -->
    <button class="size-toggle" title="切换色格大小"
            onclick={() => setSwatchSize(swatchSize === 'large' ? 'small' : 'large')}>{swatchSize === 'large' ? '▣' : '▦'}</button>
  </div>

  <!-- Swatches of the active group -->
  <div class="swatches" class:small={swatchSize === 'small'}>
    {#each editor.swatches as c}
      <!-- svelte-ignore a11y_no_static_element_interactions a11y_click_events_have_key_events -->
      <div class="sw" style="background:{c}" title={c}
           onclick={() => editor.foregroundColor = c}
           oncontextmenu={(e) => { e.preventDefault(); editor.removeSwatch(c); }}></div>
    {/each}
    <!-- Trailing "+" cell: adds the current foreground color to this group. -->
    <button class="sw sw-add" title="添加当前前景色" aria-label="添加当前前景色"
            onclick={() => editor.addSwatch(editor.foregroundColor)}>+</button>
  </div>
  <div class="hint">左键取色，右键删除；双击标签重命名</div>
</div>

<style>
  .color-panel { padding: 10px; display: flex; flex-direction: column; gap: 8px; }
  .sv-row { display: flex; gap: 8px; align-items: stretch; }
  .sv { position: relative; flex: 1; aspect-ratio: 1; border-radius: 4px; cursor: crosshair; touch-action: none; overflow: hidden; }
  /* Vertical alpha bar: checkerboard base + current-color gradient on top. */
  .alpha-bar { position: relative; width: 16px; flex: 0 0 auto; border-radius: 4px;
    cursor: ns-resize; touch-action: none; overflow: hidden;
    background: repeating-conic-gradient(#808080 0% 25%, #c0c0c0 0% 50%) 0 / 8px 8px; }
  .alpha-fill { position: absolute; inset: 0; background: linear-gradient(to bottom, var(--fg), transparent); }
  .alpha-cursor { position: absolute; left: -2px; right: -2px; height: 3px; margin-top: -1.5px;
    background: #fff; border: 1px solid #000; border-radius: 2px; pointer-events: none; }
  .sv-white, .sv-black { position: absolute; inset: 0; }
  .sv-white { background: linear-gradient(to right, #fff, transparent); }
  .sv-black { background: linear-gradient(to top, #000, transparent); }
  .sv-cursor { position: absolute; width: 12px; height: 12px; margin: -6px 0 0 -6px;
    border: 2px solid #fff; border-radius: 50%; box-shadow: 0 0 0 1px #000; pointer-events: none; }
  .hue { position: relative; width: 100%; height: 14px; border-radius: 4px; cursor: crosshair; touch-action: none;
    background: linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%); }
  .hue-cursor { position: absolute; top: -2px; width: 4px; height: 18px; margin-left: -2px;
    background: #fff; border: 1px solid #000; border-radius: 2px; pointer-events: none; }
  .tbtn { background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-primary); font-size: 11px; padding: 4px 6px; cursor: pointer; }
  .tbtn:hover { border-color: var(--accent); }
  .tbtn.active { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
  /* Screen picker sits at the right edge of the fg/bg row; icon-only button. */
  .picker { margin-left: auto; align-self: center; display: flex; align-items: center;
    justify-content: center; padding: 6px; color: var(--text-primary); }
  .picker :global(svg) { width: 16px; height: 16px; display: block; pointer-events: none; }
  /* Drag handle to resize the SV square height. */
  .sv-resize { height: 8px; margin: -2px 0; cursor: ns-resize; touch-action: none;
    display: flex; align-items: center; justify-content: center; }
  .sv-resize::after { content: ''; width: 28px; height: 3px; border-radius: 2px; background: var(--border); }
  .sv-resize:hover::after, .sv-resize.resizing::after { background: var(--accent); }
  .fmt-row { display: flex; align-items: center; gap: 4px; }
  /* HEX/RGB toggle styled as a clear button so users know it's clickable. */
  .fmt-btn { width: 38px; flex: 0 0 auto; background: var(--bg-tertiary);
    border: 1px solid var(--border); border-radius: 3px; color: var(--text-primary);
    font-size: 10px; font-family: monospace; padding: 3px 0; cursor: pointer; text-align: center; }
  .fmt-btn:hover { border-color: var(--accent); color: var(--text-active); background: var(--accent); }
  .fmt-input { flex: 1; background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-primary); font-size: 11px; padding: 3px 6px; font-family: monospace; min-width: 0; }
  .rgb-input { width: 0; flex: 1; background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-primary); font-size: 11px; padding: 3px 2px; text-align: center;
    appearance: textfield; -moz-appearance: textfield; }
  .rgb-input::-webkit-inner-spin-button, .rgb-input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
  .copy { width: 22px; background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-secondary); cursor: pointer; font-size: 11px; padding: 3px 0; flex: 0 0 auto; }
  .copy:hover { color: var(--text-primary); border-color: var(--accent); }
  .copy.done { color: #4caf50; border-color: #4caf50; }
  /* Foreground/background swatches (moved from the toolbar). */
  .fgbg { display: flex; align-items: center; gap: 8px; }
  .swatch-stack { position: relative; width: 40px; height: 40px; flex: 0 0 auto; }
  .swatch { position: absolute; width: 26px; height: 26px; border: 1px solid var(--border);
    border-radius: 3px; padding: 0; cursor: pointer; }
  .swatch.fg { top: 0; left: 0; z-index: 2; box-shadow: 0 0 0 1px #0006; }
  .swatch.bg { bottom: 0; right: 0; z-index: 1; box-shadow: 0 0 0 1px #0006; }
  .fgbg-ctrls { display: flex; flex-direction: column; gap: 2px; }
  .mini { width: 18px; height: 18px; background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-secondary); cursor: pointer; font-size: 11px; padding: 0; line-height: 1; }
  .mini:hover { color: var(--text-primary); border-color: var(--accent); }
  /* Swatch group tabs. */
  .group-tabs { display: flex; flex-wrap: wrap; gap: 3px; align-items: center; }
  .group-tab { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-secondary); font-size: 10px; padding: 2px 6px; cursor: pointer; max-width: 90px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .group-tab:hover { color: var(--text-primary); }
  .group-tab.active { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
  .group-add, .group-del, .size-toggle { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-secondary); font-size: 11px; padding: 2px 6px; cursor: pointer; line-height: 1; }
  .group-add:hover, .group-del:hover, .size-toggle:hover { color: var(--text-primary); border-color: var(--accent); }
  /* Push the size toggle to the right edge of the tabs row. */
  .size-toggle { margin-left: auto; }
  .swatches { display: grid; grid-template-columns: repeat(8, 1fr); gap: 3px; min-height: 20px; }
  /* Small preset: more columns → smaller cells. */
  .swatches.small { grid-template-columns: repeat(12, 1fr); gap: 2px; }
  .sw { aspect-ratio: 1; border: 1px solid var(--border); border-radius: 3px; cursor: pointer; }
  /* Trailing add cell: dashed empty slot with a plus sign. */
  .sw-add { display: flex; align-items: center; justify-content: center; padding: 0;
    background: var(--bg-tertiary); border: 1px dashed var(--border);
    color: var(--text-secondary); font-size: 13px; line-height: 1; }
  .sw-add:hover { color: var(--text-primary); border-color: var(--accent); }
  .hint { color: var(--text-secondary); font-size: 10px; }
</style>
