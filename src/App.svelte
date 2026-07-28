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
  import { invoke } from '@tauri-apps/api/core';

  onMount(() => {
    let unlisten: (() => void) | undefined;
    startAiListener().then(fn => { unlisten = fn; });
    window.addEventListener('keydown', handleKeydown);

    // Load system fonts from Rust backend.
    invoke<{ label: string; family: string }[]>('list_system_fonts').then(fonts => {
      if (fonts.length > 0) {
        editor.systemFonts = fonts;
        // Default to the first font's family so the initial selection is valid.
        editor.textFont = fonts[0].family;
      }
    }).catch(err => {
      console.warn('Failed to load system fonts:', err);
    });

    return () => {
      unlisten?.();
      window.removeEventListener('keydown', handleKeydown);
    };
  });

  function handleKeydown(e: KeyboardEvent) {
    // Don't hijack keys while typing in an input/select.
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;

    if (e.key === 'Escape' && editor.hasTextFloat) {
      e.preventDefault();
      editor.cancelTextFloatFn?.();
      return;
    }

    if (e.key === 'Enter' && editor.hasTextFloat) {
      e.preventDefault();
      editor.confirmTextFloatFn?.();
      return;
    }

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

{#if editor.modal}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="modal-backdrop" onclick={() => { editor.modal?.onCancel(); editor.closeModal(); }}>
    <div class="modal-box" onclick={(e) => e.stopPropagation()}>
      <p>{editor.modal.message}</p>
      <div class="modal-actions">
        <button class="btn-confirm" onclick={() => { editor.modal?.onConfirm(); editor.closeModal(); }}>烧入图层</button>
        <button onclick={() => { editor.modal?.onCancel(); editor.closeModal(); }}>放弃文字</button>
      </div>
    </div>
  </div>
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
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
  }
  .modal-box {
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 20px 24px;
    min-width: 280px;
    max-width: 400px;
    color: var(--text-primary);
  }
  .modal-box p {
    margin: 0 0 16px;
    font-size: 14px;
    line-height: 1.5;
  }
  .modal-actions {
    display: flex;
    gap: 8px;
    justify-content: flex-end;
  }
  .modal-actions button {
    padding: 6px 16px;
    border-radius: 4px;
    border: 1px solid var(--border);
    background: var(--bg-tertiary);
    color: var(--text-primary);
    font-size: 13px;
    cursor: pointer;
  }
  .modal-actions button:hover { background: var(--bg-primary); }
  .modal-actions .btn-confirm {
    background: var(--accent);
    color: var(--text-active);
    border-color: var(--accent);
  }
  .modal-actions .btn-confirm:hover { opacity: 0.85; }
</style>
