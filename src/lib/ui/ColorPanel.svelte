<script lang="ts">
  import { editor } from '../stores/editor.svelte';

  // HSV picker (SAI/PS style): saturation-value square + hue bar, plus swatches.
  // Edits the foreground color. Kept self-contained (no external color libs).

  function hexToRgb(hex: string) {
    const v = parseInt(hex.slice(1), 16);
    return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
  }
  function rgbToHex(r: number, g: number, b: number) {
    const h = (n: number) => Math.round(n).toString(16).padStart(2, '0');
    return `#${h(r)}${h(g)}${h(b)}`;
  }
  function rgbToHsv(r: number, g: number, b: number) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h, s: max === 0 ? 0 : d / max, v: max };
  }
  function hsvToRgb(h: number, s: number, v: number) {
    const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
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
</script>

<div class="color-panel">
  <!-- SV square: background is the pure hue, with white→transparent (left→right)
       and transparent→black (top→bottom) gradients layered on top. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="sv" style="background-color:{hueColor}"
       onpointerdown={onSvDown} onpointermove={onSvMove} onpointerup={onSvUp}>
    <div class="sv-white"></div>
    <div class="sv-black"></div>
    <div class="sv-cursor" style="left:{s * 100}%; top:{(1 - v) * 100}%"></div>
  </div>

  <!-- Hue bar -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="hue" onpointerdown={onHueDown} onpointermove={onHueMove} onpointerup={onHueUp}>
    <div class="hue-cursor" style="left:{(h / 360) * 100}%"></div>
  </div>

  <!-- Hex + numeric readout -->
  <div class="readout">
    <input class="hex" type="text" value={editor.foregroundColor}
           onchange={(e) => { const val = (e.currentTarget as HTMLInputElement).value; if (/^#[0-9a-fA-F]{6}$/.test(val)) editor.foregroundColor = val; }} />
    <button class="add" title="添加到色板" onclick={() => editor.addSwatch(editor.foregroundColor)}>+</button>
  </div>

  <!-- Swatches -->
  <div class="swatches">
    {#each editor.swatches as c}
      <!-- svelte-ignore a11y_no_static_element_interactions a11y_click_events_have_key_events -->
      <div class="sw" style="background:{c}" title={c}
           onclick={() => editor.foregroundColor = c}
           oncontextmenu={(e) => { e.preventDefault(); editor.removeSwatch(c); }}></div>
    {/each}
  </div>
  <div class="hint">左键取色，右键删除</div>
</div>

<style>
  .color-panel { padding: 10px; display: flex; flex-direction: column; gap: 8px; }
  .sv { position: relative; width: 100%; aspect-ratio: 1; border-radius: 4px; cursor: crosshair; touch-action: none; overflow: hidden; }
  .sv-white, .sv-black { position: absolute; inset: 0; }
  .sv-white { background: linear-gradient(to right, #fff, transparent); }
  .sv-black { background: linear-gradient(to top, #000, transparent); }
  .sv-cursor { position: absolute; width: 12px; height: 12px; margin: -6px 0 0 -6px;
    border: 2px solid #fff; border-radius: 50%; box-shadow: 0 0 0 1px #000; pointer-events: none; }
  .hue { position: relative; width: 100%; height: 14px; border-radius: 4px; cursor: crosshair; touch-action: none;
    background: linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%); }
  .hue-cursor { position: absolute; top: -2px; width: 4px; height: 18px; margin-left: -2px;
    background: #fff; border: 1px solid #000; border-radius: 2px; pointer-events: none; }
  .readout { display: flex; gap: 6px; }
  .hex { flex: 1; background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-primary); font-size: 11px; padding: 3px 6px; font-family: monospace; }
  .add { width: 24px; background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-primary); cursor: pointer; }
  .swatches { display: grid; grid-template-columns: repeat(8, 1fr); gap: 3px; }
  .sw { aspect-ratio: 1; border: 1px solid var(--border); border-radius: 3px; cursor: pointer; }
  .hint { color: var(--text-secondary); font-size: 10px; }
</style>
