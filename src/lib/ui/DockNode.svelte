<script lang="ts">
  import type { Snippet } from 'svelte';
  import { editor } from '../stores/editor.svelte';
  import { PANEL_TITLES, type DockNode, type RegionId } from '../engine/layout';
  import Splitter from './Splitter.svelte';
  import Self from './DockNode.svelte';

  interface Props {
    node: DockNode;
    region: RegionId;
    panel: Snippet<[string]>;   // renders a panel's bare content by id
  }
  let { node, region, panel }: Props = $props();

  // Start dragging a docked panel by its tab (mirrors Panel.svelte's titlebar
  // drag): flag the panel id + start point; App owns the document-level move/up.
  function onTabDown(e: PointerEvent, id: string) {
    if ((e.target as HTMLElement).closest('.tab-btn-x')) return;
    // Switch tab immediately on pointerdown (before drag may start).
    editor.setActiveTab(node.nid, id);
    e.preventDefault();
    e.stopPropagation();
    editor.dragStartX = e.clientX;
    editor.dragStartY = e.clientY;
    editor.dragPanelId = id;
    editor.dropTarget = null;
    editor.dropRect = null;
  }

  // While this leaf contains the panel being dragged, disable pointer-events so
  // elementFromPoint can see the drop targets underneath.
  const selfDragging = $derived(
    node.kind === 'tabs' && editor.dragPanelId !== null && node.panels.includes(editor.dragPanelId)
  );
</script>

{#if node.kind === 'tabs'}
  <div class="leaf" class:self-dragging={selfDragging} data-nid={node.nid} data-region={region}>
    <div class="tab-strip" role="tablist">
      {#each node.panels as id (id)}
        <div class="tab" class:active={id === node.active}
             role="tab" tabindex="-1" aria-selected={id === node.active}
             onpointerdown={(e) => onTabDown(e, id)}>
          <span class="tab-label">{PANEL_TITLES[id] ?? id}</span>
        </div>
      {/each}
      <div class="tab-actions">
        <button class="tb-btn" title="分离为浮动面板" onclick={() => editor.setPanelFloat(node.active)}>⧉</button>
        <button class="tb-btn" title="关闭" onclick={() => editor.hidePanel(node.active)}>✕</button>
      </div>
    </div>
    <div class="leaf-body">{@render panel(node.active)}</div>
  </div>
{:else}
  <div class="split {node.dir}">
    {#each node.children as child, i (child.nid)}
      {#if i > 0}<Splitter node={node} index={i - 1} />{/if}
      <div class="split-child" style="flex: {node.sizes[i]} 1 0;">
        <Self node={child} {region} {panel} />
      </div>
    {/each}
  </div>
{/if}

<style>
  .leaf {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    min-width: 0;
    background: var(--bg-panel);
  }
  /* While the panel in this leaf is being dragged, let hit-tests see through. */
  .leaf.self-dragging { pointer-events: none; opacity: 0.6; }
  .tab-strip {
    display: flex;
    align-items: stretch;
    height: 26px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border);
    flex: 0 0 auto;
    user-select: none;
    touch-action: none;
    overflow: hidden;
  }
  .tab {
    display: flex;
    align-items: center;
    padding: 0 12px;
    font-size: 12px;
    color: var(--text-secondary);
    cursor: pointer;
    border-right: 1px solid var(--border);
    white-space: nowrap;
  }
  .tab.active {
    color: var(--text-primary);
    background: var(--bg-panel);
    font-weight: 600;
  }
  .tab:hover:not(.active) { background: var(--bg-tertiary); }
  .tab-actions { display: flex; align-items: center; margin-left: auto; padding-right: 4px; }
  .tb-btn {
    background: none; border: none; color: var(--text-secondary);
    cursor: pointer; font-size: 12px; padding: 2px 6px; border-radius: 3px;
  }
  .tb-btn:hover { background: var(--bg-tertiary); color: var(--text-primary); }
  .leaf-body { flex: 1; min-height: 0; overflow: auto; }

  .split {
    display: flex;
    height: 100%;
    width: 100%;
    min-height: 0;
    min-width: 0;
  }
  .split.row { flex-direction: row; }
  .split.col { flex-direction: column; }
  .split-child { min-width: 0; min-height: 0; display: flex; }
  .split-child > :global(*) { flex: 1; min-width: 0; min-height: 0; }
</style>
