<script lang="ts">
  // A humane numeric control (需求7). Replaces the raw <input type=number> +
  // arrow spinner everywhere. Supports:
  //   - mouse wheel to adjust (Shift = ×10 step)
  //   - drag-scrub on the label (Photoshop style: press label, drag L/R)
  //   - arrow-key nudge, typing, min/max clamp, step
  //   - optional inline slider
  interface Props {
    value: number;
    min?: number;
    max?: number;
    step?: number;
    label?: string;
    unit?: string;
    slider?: boolean;
    width?: number;         // px width of the number box
    onchange?: (v: number) => void;
  }
  let {
    value = $bindable(),
    min = -Infinity,
    max = Infinity,
    step = 1,
    label,
    unit,
    slider = false,
    width = 56,
    onchange,
  }: Props = $props();

  // For the slider we need finite bounds; fall back to a sane range.
  const sliderMin = $derived(Number.isFinite(min) ? min : 0);
  const sliderMax = $derived(Number.isFinite(max) ? max : 100);

  function clamp(v: number): number {
    if (v < min) v = min;
    if (v > max) v = max;
    // Snap to step relative to min (or 0) to avoid float drift.
    if (step > 0) {
      const base = Number.isFinite(min) ? min : 0;
      v = base + Math.round((v - base) / step) * step;
      // Kill tiny float residue from the multiply.
      const dec = (step.toString().split('.')[1] || '').length;
      if (dec > 0) v = parseFloat(v.toFixed(dec));
    }
    return v;
  }

  function set(v: number) {
    const c = clamp(v);
    if (c !== value) { value = c; onchange?.(c); }
    else value = c;
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const mult = e.shiftKey ? 10 : 1;
    const dir = e.deltaY < 0 ? 1 : -1;
    set(value + dir * step * mult);
  }

  function onKey(e: KeyboardEvent) {
    const mult = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowUp') { e.preventDefault(); set(value + step * mult); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); set(value - step * mult); }
  }

  function onInput(e: Event) {
    const raw = (e.target as HTMLInputElement).value;
    const n = parseFloat(raw);
    if (!Number.isNaN(n)) set(n);
  }

  // Drag-scrub on the label.
  let scrub: { startX: number; startVal: number } | null = null;
  function onLabelDown(e: PointerEvent) {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    scrub = { startX: e.clientX, startVal: value };
  }
  function onLabelMove(e: PointerEvent) {
    if (!scrub) return;
    // 4px of drag = one step; Shift accelerates.
    const mult = e.shiftKey ? 10 : 1;
    const delta = Math.round((e.clientX - scrub.startX) / 4) * step * mult;
    set(scrub.startVal + delta);
  }
  function onLabelUp() { scrub = null; }
</script>

<div class="numfield">
  {#if label}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <span
      class="nf-label"
      onpointerdown={onLabelDown}
      onpointermove={onLabelMove}
      onpointerup={onLabelUp}
      title="拖动可调节">{label}</span>
  {/if}
  {#if slider}
    <input
      class="nf-range"
      type="range"
      min={sliderMin} max={sliderMax} step={step}
      value={value}
      oninput={onInput} />
  {/if}
  <input
    class="nf-num"
    style="width:{width}px"
    type="number"
    min={Number.isFinite(min) ? min : undefined}
    max={Number.isFinite(max) ? max : undefined}
    step={step}
    value={value}
    oninput={onInput}
    onwheel={onWheel}
    onkeydown={onKey} />
  {#if unit}<span class="nf-unit">{unit}</span>{/if}
</div>

<style>
  .numfield {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .nf-label {
    color: var(--text-secondary);
    font-size: 11px;
    white-space: nowrap;
    cursor: ew-resize;
    user-select: none;
  }
  .nf-range { width: 120px; }
  .nf-num {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-primary);
    padding: 2px 4px;
    font-size: 11px;
  }
  .nf-unit {
    color: var(--text-secondary);
    font-size: 11px;
  }
</style>
