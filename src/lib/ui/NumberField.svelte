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
  <div class="nf-box">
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
    <!-- Custom dark-theme steppers replacing the clashing native spinner. -->
    <span class="nf-steppers">
      <button type="button" class="nf-step up" tabindex="-1" aria-label="增加"
              onclick={() => set(value + step)}>▲</button>
      <button type="button" class="nf-step down" tabindex="-1" aria-label="减少"
              onclick={() => set(value - step)}>▼</button>
    </span>
  </div>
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
  .nf-box {
    position: relative;
    display: inline-flex;
    align-items: stretch;
  }
  .nf-num {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-primary);
    padding: 2px 16px 2px 4px;   /* room for the stepper column */
    font-size: 11px;
  }
  /* Hide the native (light) spinner buttons — we draw our own. */
  .nf-num::-webkit-inner-spin-button,
  .nf-num::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
  .nf-num { appearance: textfield; -moz-appearance: textfield; }

  .nf-steppers {
    position: absolute;
    right: 1px; top: 1px; bottom: 1px;
    width: 14px;
    display: flex;
    flex-direction: column;
    border-left: 1px solid var(--border);
    overflow: hidden;
    border-radius: 0 3px 3px 0;
  }
  .nf-step {
    flex: 1 1 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    background: var(--bg-secondary);
    color: var(--text-secondary);
    font-size: 6px;
    line-height: 1;
    cursor: pointer;
  }
  .nf-step:hover { background: var(--accent); color: var(--text-active); }
  .nf-step:active { background: var(--accent); }
  .nf-step.up { border-bottom: 1px solid var(--border); }
  .nf-unit {
    color: var(--text-secondary);
    font-size: 11px;
  }
</style>
