<script lang="ts">
  import { onMount } from 'svelte';
  import MenuBar from './lib/ui/MenuBar.svelte';
  import OptionsBar from './lib/ui/OptionsBar.svelte';
  import Toolbar from './lib/ui/Toolbar.svelte';
  import Canvas from './lib/ui/Canvas.svelte';
  import LayerPanel from './lib/ui/LayerPanel.svelte';
  import StatusBar from './lib/ui/StatusBar.svelte';
  import CommandConsole from './lib/ui/CommandConsole.svelte';
  import Panel from './lib/ui/Panel.svelte';
  import { startAiListener } from './lib/ai-listener';
  import { editor } from './lib/stores/editor.svelte';

  onMount(() => {
    let unlisten: (() => void) | undefined;
    startAiListener().then(fn => { unlisten = fn; });
    window.addEventListener('keydown', handleKeydown);
    return () => {
      unlisten?.();
      window.removeEventListener('keydown', handleKeydown);
    };
  });

  function handleKeydown(e: KeyboardEvent) {
    // Don't hijack keys while typing in an input/select.
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable)) return;

    // Backtick toggles the command console (like a quake-style dev console).
    if (e.key === '`') { e.preventDefault(); editor.toggleConsole(); return; }

    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      if (k === 'a') { e.preventDefault(); editor.selectAll(); }
      else if (k === 'd') { e.preventDefault(); editor.clearSelection(); }
      else if (k === 'i' && e.shiftKey) { e.preventDefault(); editor.invertSelection(); }
      else if (k === 'z' && e.shiftKey) { e.preventDefault(); editor.redo(); }
      else if (k === 'z') { e.preventDefault(); editor.undo(); }
      return;
    }
  }
</script>

<div class="app-layout">
  <MenuBar />
  <OptionsBar />
  <div class="main-area">
    <Toolbar />
    <div class="canvas-area">
      <Canvas />
    </div>
    {#if !editor.layerPanelFloat.floating}
      <Panel title="图层" dockEdge="right"
             bind:dockedSize={editor.layerPanelWidth}
             bind:float={editor.layerPanelFloat}
             onToggleFloat={() => editor.toggleLayerFloat()}>
        <LayerPanel />
      </Panel>
    {/if}
  </div>

  {#if editor.consoleOpen && !editor.consoleFloat.floating}
    <Panel title="命令控制台" dockEdge="bottom"
           bind:dockedSize={editor.consoleHeight}
           bind:float={editor.consoleFloat}
           onToggleFloat={() => editor.toggleConsoleFloat()}
           onClose={() => editor.toggleConsole()}>
      <CommandConsole />
    </Panel>
  {/if}

  <StatusBar />
</div>

<!-- Floating panels live outside the flex layout so they overlay the canvas. -->
{#if editor.layerPanelFloat.floating}
  <Panel title="图层" dockEdge="right"
         bind:dockedSize={editor.layerPanelWidth}
         bind:float={editor.layerPanelFloat}
         onToggleFloat={() => editor.toggleLayerFloat()}>
    <LayerPanel />
  </Panel>
{/if}
{#if editor.consoleOpen && editor.consoleFloat.floating}
  <Panel title="命令控制台" dockEdge="bottom"
         bind:dockedSize={editor.consoleHeight}
         bind:float={editor.consoleFloat}
         onToggleFloat={() => editor.toggleConsoleFloat()}
         onClose={() => editor.toggleConsole()}>
    <CommandConsole />
  </Panel>
{/if}

<style>
  .app-layout {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
  }
  .main-area {
    display: flex;
    flex: 1;
    overflow: hidden;
  }
  .canvas-area {
    flex: 1;
    position: relative;
    overflow: hidden;
    background: #1a1a1a;
  }
</style>
