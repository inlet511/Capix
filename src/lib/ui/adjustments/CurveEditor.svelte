<script lang="ts">
  // SVG curve editor: draggable control points on a 0..255 grid. Emits a 256
  // LUT (via onlut) built from a monotone cubic spline through the points.
  import { splineToLUT } from '../../engine/adjustments';

  interface Props { onlut: (lut: Uint8Array) => void; }
  let { onlut }: Props = $props();

  const SIZE = 220; // px square
  // Points in 0..255 image space (x=input, y=output). y is inverted for display.
  let points = $state<{ x: number; y: number }[]>([{ x: 0, y: 0 }, { x: 255, y: 255 }]);
  let dragIdx = $state<number | null>(null);

  function toScreen(p: { x: number; y: number }) {
    return { sx: (p.x / 255) * SIZE, sy: SIZE - (p.y / 255) * SIZE };
  }
  function toImage(sx: number, sy: number) {
    return { x: Math.max(0, Math.min(255, (sx / SIZE) * 255)),
             y: Math.max(0, Math.min(255, (1 - sy / SIZE) * 255)) };
  }

  function emit() {
    onlut(splineToLUT(points));
  }
  // Emit once on mount so the identity curve is applied (no-op).
  $effect(() => { emit(); });

  function svgPos(e: PointerEvent) {
    const svg = (e.currentTarget as SVGElement).closest('svg')!;
    const r = svg.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  function onBgDown(e: PointerEvent) {
    const { sx, sy } = svgPos(e);
    const img = toImage(sx, sy);
    // Add a new point and start dragging it.
    points = [...points, img].sort((a, b) => a.x - b.x);
    dragIdx = points.findIndex(p => p.x === img.x && p.y === img.y);
    emit();
  }

  function onPointDown(e: PointerEvent, i: number) {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    dragIdx = i;
  }

  function onMove(e: PointerEvent) {
    if (dragIdx === null) return;
    const { sx, sy } = svgPos(e);
    const img = toImage(sx, sy);
    const pts = [...points];
    // Endpoints keep their x pinned (0 / 255).
    if (dragIdx === 0) img.x = 0;
    else if (dragIdx === pts.length - 1) img.x = 255;
    pts[dragIdx] = img;
    points = pts;
    emit();
  }

  function onUp() { dragIdx = null; }

  function onPointDbl(i: number) {
    // Remove an interior point on double-click.
    if (i === 0 || i === points.length - 1) return;
    points = points.filter((_, idx) => idx !== i);
    emit();
  }

  function reset() {
    points = [{ x: 0, y: 0 }, { x: 255, y: 255 }];
    emit();
  }

  const pathD = $derived.by(() => {
    const lut = splineToLUT(points);
    let d = '';
    for (let x = 0; x <= 255; x += 3) {
      const sx = (x / 255) * SIZE;
      const sy = SIZE - (lut[x] / 255) * SIZE;
      d += (x === 0 ? 'M' : 'L') + sx.toFixed(1) + ',' + sy.toFixed(1) + ' ';
    }
    return d;
  });
</script>

<div class="curve">
  <!-- svelte-ignore a11y_no_static_element_interactions a11y_click_events_have_key_events -->
  <svg width={SIZE} height={SIZE} onpointermove={onMove} onpointerup={onUp}>
    <!-- grid -->
    {#each [0.25, 0.5, 0.75] as g}
      <line x1={g * SIZE} y1="0" x2={g * SIZE} y2={SIZE} class="grid" />
      <line x1="0" y1={g * SIZE} x2={SIZE} y2={g * SIZE} class="grid" />
    {/each}
    <line x1="0" y1={SIZE} x2={SIZE} y2="0" class="diag" />
    <!-- click background to add points -->
    <rect x="0" y="0" width={SIZE} height={SIZE} fill="transparent" onpointerdown={onBgDown} />
    <path d={pathD} class="curve-path" />
    {#each points as p, i}
      {@const s = toScreen(p)}
      <circle cx={s.sx} cy={s.sy} r="5" class="pt"
              onpointerdown={(e) => onPointDown(e, i)}
              ondblclick={() => onPointDbl(i)} />
    {/each}
  </svg>
  <button class="reset" onclick={reset}>重置曲线</button>
</div>

<style>
  .curve { display: flex; flex-direction: column; gap: 6px; align-items: center; }
  svg { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 4px; touch-action: none; }
  .grid { stroke: var(--border); stroke-width: 1; }
  .diag { stroke: var(--border); stroke-width: 1; stroke-dasharray: 3 3; }
  .curve-path { fill: none; stroke: var(--accent); stroke-width: 2; }
  .pt { fill: #fff; stroke: var(--accent); stroke-width: 2; cursor: pointer; }
  .reset { background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 3px;
    color: var(--text-primary); font-size: 11px; padding: 3px 10px; cursor: pointer; }
</style>
