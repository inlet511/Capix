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
  import { ACTION_MAP, defaultKeybindings, eventToCombo } from './lib/engine/keybindings';
  import KeybindingsDialog from './lib/ui/KeybindingsDialog.svelte';
  import CanvasSizeDialog from './lib/ui/CanvasSizeDialog.svelte';
  import ImageSizeDialog from './lib/ui/ImageSizeDialog.svelte';
  import AdjustmentDialog from './lib/ui/adjustments/AdjustmentDialog.svelte';
  import ColorPanel from './lib/ui/ColorPanel.svelte';
  import DockZone from './lib/ui/DockZone.svelte';
  import { PANEL_TITLES, type DockZone as DockZoneT } from './lib/engine/layout';

  // ---- Panel dock drag-and-drop ----------------------------------------
  // Panels set editor.dragPanelId on titlebar pointerdown; here we own the
  // document-level pointermove/up that drive the drag. `moved` gates a click
  // vs a real drag (4px threshold). A dragged floating panel follows the
  // cursor; a docked panel highlights the drop zone (editor.dropZone) and on
  // release docks there or floats if dropped in the center.
  let dragMoved = false;
  let floatGrabDX = NaN, floatGrabDY = NaN;

  // Map a screen point to a drop zone. Generous bands so docking is easy to
  // hit: bottom 25%, left/right 30% strips; the middle stays floating.
  function hitZone(x: number, y: number): DockZoneT {
    const w = window.innerWidth, h = window.innerHeight;
    if (y > h * 0.75) return 'bottom';
    if (x < w * 0.30) return 'left';
    if (x > w * 0.70) return 'right';
    return 'floating';
  }

  function onDocPointerMove(e: PointerEvent) {
    const id = editor.dragPanelId;
    if (!id) return;
    if (!dragMoved) {
      if (Math.abs(e.clientX - editor.dragStartX) < 4 && Math.abs(e.clientY - editor.dragStartY) < 4) return;
      dragMoved = true;
      floatGrabDX = NaN; floatGrabDY = NaN;
    }
    const p = editor.layout.panels[id];
    // Always show the drop-zone highlight so the user sees where it will land.
    editor.dropZone = hitZone(e.clientX, e.clientY);
    // A floating panel also follows the cursor while dragging.
    if (p?.zone === 'floating') {
      if (Number.isNaN(floatGrabDX)) {
        floatGrabDX = e.clientX - p.float.x;
        floatGrabDY = e.clientY - p.float.y;
      }
      editor.setPanelFloatRect(id, {
        ...p.float,
        x: Math.max(0, Math.min(window.innerWidth - 40, e.clientX - floatGrabDX)),
        y: Math.max(0, Math.min(window.innerHeight - 24, e.clientY - floatGrabDY)),
      });
    }
  }

  function onDocPointerUp(e: PointerEvent) {
    const id = editor.dragPanelId;
    if (!id) return;
    editor.dragPanelId = null;
    const p = editor.layout.panels[id];
    // Decide drag-vs-click from the actual start→end distance, independent of
    // whether pointermove fired (more robust across WebView quirks).
    const moved = Math.abs(e.clientX - editor.dragStartX) >= 4
               || Math.abs(e.clientY - editor.dragStartY) >= 4;
    // Any dragged panel (docked or floating) re-docks/floats by drop point.
    if (p && moved) {
      const target = hitZone(e.clientX, e.clientY);
      if (target === 'floating') {
        const f = p.float ?? { x: 100, y: 100, w: 240, h: 320 };
        editor.setPanelFloatRect(id, { ...f, x: e.clientX - 60, y: e.clientY - 12 });
        editor.setPanelFloat(id);
      } else {
        editor.movePanel(id, target);
      }
    }
    editor.dropZone = null;
    dragMoved = false;
  }

  // A starter palette of common colors for the swatch panel.
  const DEFAULT_SWATCHES = [
    '#000000', '#ffffff', '#808080', '#c0c0c0',
    '#ff0000', '#ff8000', '#ffff00', '#00ff00',
    '#00ffff', '#0000ff', '#8000ff', '#ff00ff',
    '#804000', '#ffc0cb', '#008080', '#000080',
  ];

  // Reverse lookup combo → actionId, rebuilt whenever the bindings change.
  const comboToAction = $derived.by(() => {
    const m = new Map<string, string>();
    for (const [actionId, combo] of Object.entries(editor.keybindings)) {
      if (combo) m.set(combo, actionId);
    }
    return m;
  });

  onMount(() => {
    let unlisten: (() => void) | undefined;
    startAiListener().then(fn => { unlisten = fn; });
    editor.loadKeybindings(defaultKeybindings());
    editor.loadSwatches(DEFAULT_SWATCHES);
    editor.loadLayout();
    window.addEventListener('keydown', handleKeydown);
    document.addEventListener('pointermove', onDocPointerMove);
    document.addEventListener('pointerup', onDocPointerUp);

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
      document.removeEventListener('pointermove', onDocPointerMove);
      document.removeEventListener('pointerup', onDocPointerUp);
    };
  });

  function handleKeydown(e: KeyboardEvent) {
    // Don't hijack keys while typing in an input/select.
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;

    // Text-float confirm/cancel take priority (not user-rebindable).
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

    // Pending crop rect: Enter confirms, Esc cancels (需求2).
    if (editor.hasCropPending) {
      if (e.key === 'Enter') { e.preventDefault(); editor.confirmCropFn?.(); return; }
      if (e.key === 'Escape') { e.preventDefault(); editor.cancelCropFn?.(); return; }
    }

    // Photoshop color keys: X swaps FG/BG, D resets to black/white. Only when
    // no modifier is held (Ctrl+D is deselect).
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === 'x' || e.key === 'X') { e.preventDefault(); editor.swapColors(); return; }
      if (e.key === 'd' || e.key === 'D') { e.preventDefault(); editor.resetColors(); return; }
    }

    // Look up the user-configurable binding for this key combo.
    const combo = eventToCombo(e);
    if (!combo) return;
    const actionId = comboToAction.get(combo);
    if (actionId) {
      const action = ACTION_MAP.get(actionId);
      if (action) { e.preventDefault(); action.run(); }
    }
  }
</script>

<!-- Renders a docked panel's frame + its content, dispatched by id. -->
{#snippet panelFrame(id: string)}
  <Panel {id} title={PANEL_TITLES[id] ?? id} zone={editor.layout.panels[id].zone}>
    {#if id === 'color'}<ColorPanel />
    {:else if id === 'layers'}<LayerPanel />
    {:else if id === 'console'}<CommandConsole />
    {/if}
  </Panel>
{/snippet}

<div class="app-layout">
  <MenuBar />
  <OptionsBar />
  <div class="main-area">
    <DockZone zone="left" panel={panelFrame} />
    <Toolbar />
    <div class="canvas-area">
      <Canvas />
    </div>
    <DockZone zone="right" panel={panelFrame} />
  </div>

  <DockZone zone="bottom" panel={panelFrame} />

  <StatusBar />
</div>

<!-- Floating panels live outside the flex layout so they overlay the canvas. -->
{#each editor.panelsInZone('floating') as id (id)}
  {@render panelFrame(id)}
{/each}

<!-- Drop-zone highlight while dragging a panel titlebar. -->
{#if editor.dragPanelId}
  <div class="dock-overlay">
    <div class="drop-zone left" class:active={editor.dropZone === 'left'}></div>
    <div class="drop-zone right" class:active={editor.dropZone === 'right'}></div>
    <div class="drop-zone bottom" class:active={editor.dropZone === 'bottom'}></div>
  </div>
{/if}

{#if editor.dialog === 'keybindings'}
  <KeybindingsDialog onclose={() => editor.closeDialog()} />
{/if}
{#if editor.dialog === 'canvas-size'}
  <CanvasSizeDialog onclose={() => editor.closeDialog()} />
{/if}
{#if editor.dialog === 'image-size'}
  <ImageSizeDialog onclose={() => editor.closeDialog()} />
{/if}
{#if editor.dialog?.startsWith('adjust:')}
  {#key editor.dialog}
    <AdjustmentDialog kind={editor.dialog.slice(7)} onclose={() => editor.closeDialog()} />
  {/key}
{/if}

{#if editor.modal}
  <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
  <div class="modal-backdrop" onclick={() => { editor.modal?.onCancel(); editor.closeModal(); }}>
    <div class="modal-box" onclick={(e) => e.stopPropagation()}>
      <p>{editor.modal.message}</p>
      <div class="modal-actions">
        <button class="btn-confirm" onclick={() => { editor.modal?.onConfirm(); editor.closeModal(); }}>{editor.modal.confirmLabel}</button>
        <button onclick={() => { editor.modal?.onCancel(); editor.closeModal(); }}>{editor.modal.cancelLabel}</button>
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
  /* Drop-zone highlight overlay while dragging a panel. */
  .dock-overlay {
    position: fixed;
    inset: 0;
    z-index: 500;
    pointer-events: none;
  }
  .drop-zone {
    position: absolute;
    background: transparent;
    border: 2px dashed transparent;
    transition: background 0.08s, border-color 0.08s;
  }
  .drop-zone.left { left: 0; top: 0; bottom: 0; width: 30%; }
  .drop-zone.right { right: 0; top: 0; bottom: 0; width: 30%; }
  .drop-zone.bottom { left: 0; right: 0; bottom: 0; height: 25%; }
  .drop-zone.active {
    background: rgba(56, 139, 253, 0.28);
    border-color: #388bfd;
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
