<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import type { SplitNode } from '../engine/layout';

  interface Props {
    node: SplitNode;
    index: number;   // divider sits between children[index] and children[index+1]
  }
  let { node, index }: Props = $props();

  const horizontal = $derived(node.dir === 'row'); // row splits resize left↔right

  // Reuse DockZone's proven pointer-capture pattern: snapshot the container rect
  // and the sizes at grab time, then move a fraction between the two adjacent
  // children as the pointer travels along the split axis.
  let dragging = false;
  let containerPx = 0;
  let startPos = 0;
  let startSizes: number[] = [];

  function onDown(e: PointerEvent) {
    const container = (e.currentTarget as HTMLElement).parentElement;
    if (!container) return;
    const r = container.getBoundingClientRect();
    containerPx = horizontal ? r.width : r.height;
    startPos = horizontal ? e.clientX : e.clientY;
    startSizes = [...node.sizes];
    dragging = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
    e.stopPropagation();
  }
  function onMove(e: PointerEvent) {
    if (!dragging || containerPx === 0) return;
    const pos = horizontal ? e.clientX : e.clientY;
    let delta = (pos - startPos) / containerPx; // fraction moved
    const a = startSizes[index];
    const b = startSizes[index + 1];
    // Clamp so neither pane goes below 5%.
    delta = Math.max(-(a - 0.05), Math.min(b - 0.05, delta));
    const sizes = [...startSizes];
    sizes[index] = a + delta;
    sizes[index + 1] = b - delta;
    editor.setSplitSizes(node.nid, sizes);
  }
  function onUp(e: PointerEvent) {
    dragging = false;
    (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
  }
</script>

<div class="splitter {node.dir}" role="separator" aria-label="调整面板比例"
     onpointerdown={onDown} onpointermove={onMove} onpointerup={onUp}></div>

<style>
  .splitter {
    flex: 0 0 auto;
    background: transparent;
    position: relative;
    z-index: 6;
  }
  /* Visible 1px separator line centered in the drag area */
  .splitter::after {
    content: '';
    position: absolute;
    background: var(--border);
  }
  .splitter.row { width: 6px; margin: 0 -3px; cursor: ew-resize; }
  .splitter.row::after { top: 0; bottom: 0; left: 50%; width: 1px; transform: translateX(-50%); }
  .splitter.col { height: 6px; margin: -3px 0; cursor: ns-resize; }
  .splitter.col::after { left: 0; right: 0; top: 50%; height: 1px; transform: translateY(-50%); }
  .splitter:hover { background: var(--accent); }
  .splitter:hover::after { background: var(--accent); }
</style>
