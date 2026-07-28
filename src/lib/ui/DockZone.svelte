<script lang="ts">
  import type { Snippet } from 'svelte';
  import { editor } from '../stores/editor.svelte';

  interface Props {
    zone: 'left' | 'right' | 'bottom';
    // Renders one panel's frame+content by id (provided by App). Receives the id.
    panel: Snippet<[string]>;
  }
  let { zone, panel }: Props = $props();

  // Read editor.layout.panels directly (not via a method) so Svelte's $derived
  // reliably tracks the dependency and re-renders when a panel changes zone.
  const ids = $derived(
    Object.values(editor.layout.panels)
      .filter(p => p.zone === zone)
      .sort((a, b) => a.order - b.order)
      .map(p => p.id),
  );
  const size = $derived(
    zone === 'left' ? editor.layout.leftWidth
    : zone === 'right' ? editor.layout.rightWidth
    : editor.layout.bottomHeight,
  );

  // Edge resize: left grows to the right, right grows to the left, bottom up.
  let resizing = false;
  function startResize(e: PointerEvent) {
    resizing = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    e.preventDefault();
  }
  function moveResize(e: PointerEvent) {
    if (!resizing) return;
    if (zone === 'left') editor.setZoneSize('left', e.clientX);
    else if (zone === 'right') editor.setZoneSize('right', window.innerWidth - e.clientX);
    else editor.setZoneSize('bottom', window.innerHeight - e.clientY);
  }
  function endResize(e: PointerEvent) {
    resizing = false;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
  }
</script>

{#if ids.length > 0}
  <div class="dock-zone {zone}"
       style={zone === 'bottom' ? `height:${size}px` : `width:${size}px`}>
    <div class="resize-handle {zone}" role="separator" aria-label="调整区域大小"
         onpointerdown={startResize} onpointermove={moveResize} onpointerup={endResize}></div>
    <div class="stack">
      {#each ids as id (id)}
        {@render panel(id)}
      {/each}
    </div>
  </div>
{/if}

<style>
  .dock-zone {
    position: relative;
    background: var(--bg-panel);
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex: 0 0 auto;
  }
  .dock-zone.left { border-right: 1px solid var(--border); height: 100%; }
  .dock-zone.right { border-left: 1px solid var(--border); height: 100%; }
  .dock-zone.bottom { border-top: 1px solid var(--border); width: 100%; }
  .stack {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    flex: 1;
  }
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
