<script lang="ts">
  // Luminance histogram as an SVG bar chart (log-scaled so small counts show).
  interface Props { hist: Uint32Array; }
  let { hist }: Props = $props();

  const W = 256, H = 80;
  const bars = $derived.by(() => {
    let max = 1;
    for (const v of hist) if (v > max) max = v;
    const logMax = Math.log(max + 1);
    const out: number[] = [];
    for (let i = 0; i < 256; i++) out[i] = (Math.log(hist[i] + 1) / logMax) * H;
    return out;
  });
</script>

<svg viewBox="0 0 {W} {H}" width={W} height={H} class="hist" preserveAspectRatio="none">
  {#each bars as h, i}
    <line x1={i} y1={H} x2={i} y2={H - h} class="bar" />
  {/each}
</svg>

<style>
  .hist { width: 100%; height: 80px; background: var(--bg-tertiary);
    border: 1px solid var(--border); border-radius: 4px; }
  .bar { stroke: var(--text-secondary); stroke-width: 1; }
</style>
