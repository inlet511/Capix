<script lang="ts">
  import type { Snippet } from 'svelte';
  import { editor } from '../stores/editor.svelte';
  import type { RegionId } from '../engine/layout';
  import DockNode from './DockNode.svelte';

  interface Props {
    region: RegionId;
    panel: Snippet<[string]>;
  }
  let { region, panel }: Props = $props();

  const root = $derived(editor.regionRoot(region));
  const size = $derived(
    region === 'left' ? editor.layout.leftWidth
    : region === 'right' ? editor.layout.rightWidth
    : editor.layout.bottomHeight,
  );

  // Edge resize (ported from the old DockZone): left grows right, right grows
  // left, bottom grows up.
  let resizing = false;
  function startResize(e: PointerEvent) {
    resizing = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function moveResize(e: PointerEvent) {
    if (!resizing) return;
    if (region === 'left') editor.setZoneSize('left', e.clientX);
    else if (region === 'right') editor.setZoneSize('right', window.innerWidth - e.clientX);
    else editor.setZoneSize('bottom', window.innerHeight - e.clientY);
  }
  function endResize(e: PointerEvent) {
    resizing = false;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
  }

  // While dragging a panel, keep an empty region mounted (thin strip) so it can
  // still be a drop target; otherwise an empty region renders nothing.
  const dragging = $derived(editor.dragPanelId != null);
  const show = $derived(root != null || dragging);
</script>

{#if show}
  <div class="dock-region {region}" class:empty={!root}
       data-region-root data-region={region} data-empty={!root}
       style={region === 'bottom' ? `height:${root ? size : 40}px` : `width:${root ? size : 40}px`}>
    <div class="resize-handle {region}" role="separator" aria-label="调整区域大小"
         onpointerdown={startResize} onpointermove={moveResize} onpointerup={endResize}></div>
    {#if root}
      <DockNode node={root} {region} {panel} />
    {/if}
  </div>
{/if}

<style>
  .dock-region {
    position: relative;
    background: var(--bg-panel);
    display: flex;
    min-height: 0;
    min-width: 0;
    flex: 0 0 auto;
  }
  /* The DockNode's root .leaf/.split must fill the region. */
  .dock-region > :global(.leaf), .dock-region > :global(.split) { flex: 1; min-width: 0; min-height: 0; }
  .dock-region.left { border-right: 1px solid var(--border); height: 100%; }
  .dock-region.right { border-left: 1px solid var(--border); height: 100%; }
  .dock-region.bottom { border-top: 1px solid var(--border); width: 100%; }
  /* An empty region while dragging shows a faint drop strip. */
  .dock-region.empty { background: transparent; }
  .dock-region.empty.left { border-right: 1px dashed var(--border); }
  .dock-region.empty.right { border-left: 1px dashed var(--border); }
  .dock-region.empty.bottom { border-top: 1px dashed var(--border); }

  .resize-handle {
    position: absolute;
    z-index: 5;
    background: transparent;
  }
  .resize-handle.left { right: -3px; top: 0; width: 6px; height: 100%; cursor: ew-resize; }
  .resize-handle.right { left: -3px; top: 0; width: 6px; height: 100%; cursor: ew-resize; }
  .resize-handle.bottom { top: -3px; left: 0; height: 6px; width: 100%; cursor: ns-resize; }
  .resize-handle:hover { background: var(--accent); }
</style>
