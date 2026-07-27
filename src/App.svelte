<script lang="ts">
  import { onMount } from 'svelte';
  import MenuBar from './lib/ui/MenuBar.svelte';
  import OptionsBar from './lib/ui/OptionsBar.svelte';
  import Toolbar from './lib/ui/Toolbar.svelte';
  import Canvas from './lib/ui/Canvas.svelte';
  import LayerPanel from './lib/ui/LayerPanel.svelte';
  import StatusBar from './lib/ui/StatusBar.svelte';
  import { startAiListener } from './lib/ai-listener';

  onMount(() => {
    let unlisten: (() => void) | undefined;
    startAiListener().then(fn => { unlisten = fn; });
    return () => unlisten?.();
  });
</script>

<div class="app-layout">
  <MenuBar />
  <OptionsBar />
  <div class="main-area">
    <Toolbar />
    <div class="canvas-area">
      <Canvas />
    </div>
    <div class="right-panels">
      <LayerPanel />
    </div>
  </div>
  <StatusBar />
</div>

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
  .right-panels {
    width: var(--panel-width);
    background: var(--bg-panel);
    border-left: 1px solid var(--border);
    overflow-y: auto;
  }
</style>
