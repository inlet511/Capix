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
  import LayerStyleDialog from './lib/ui/LayerStyleDialog.svelte';
  import ImageSizeDialog from './lib/ui/ImageSizeDialog.svelte';
  import AdjustmentDialog from './lib/ui/adjustments/AdjustmentDialog.svelte';
  import ColorPanel from './lib/ui/ColorPanel.svelte';
  import BrushesPanel from './lib/ui/BrushesPanel.svelte';
  import DockRegion from './lib/ui/DockRegion.svelte';
  import NewDocumentDialog from './lib/ui/NewDocumentDialog.svelte';
  import ExportDialog from './lib/ui/ExportDialog.svelte';
  import PreferencesDialog from './lib/ui/PreferencesDialog.svelte';
  import { PANEL_TITLES } from './lib/engine/layout';
  import { computeDropTarget } from './lib/engine/dock-hit';
  import { openImageDialog, openImageAsDocument, guardUnsaved } from './lib/file-service';
  import { openCapixDialog, openCapix } from './lib/capix-service';
  import { getCurrentWebview } from '@tauri-apps/api/webview';
  import welcomeBg from './assets/welcome-bg.png';

  // ---- Panel dock drag-and-drop ----------------------------------------
  // Panels/tabs set editor.dragPanelId on pointerdown; here we own the
  // document-level pointermove/up that drive the drag. `dragMoved` gates a click
  // vs a real drag (4px threshold). A dragged floating panel follows the cursor;
  // any dragged panel resolves a precise drop target via computeDropTarget and
  // shows a highlight rect (editor.dropRect). On release it docks/tabs/splits or
  // floats per the target.
  let dragMoved = false;
  let floatGrabDX = NaN, floatGrabDY = NaN;

  function onDocPointerMove(e: PointerEvent) {
    const id = editor.dragPanelId;
    if (!id) return;
    if (!dragMoved) {
      if (Math.abs(e.clientX - editor.dragStartX) < 4 && Math.abs(e.clientY - editor.dragStartY) < 4) return;
      dragMoved = true;
      floatGrabDX = NaN; floatGrabDY = NaN;
    }
    const isFloating = editor.layout.floating.includes(id);
    // A floating panel follows the cursor while dragging.
    if (isFloating) {
      const f = editor.floatRect(id);
      if (Number.isNaN(floatGrabDX)) {
        floatGrabDX = e.clientX - f.x;
        floatGrabDY = e.clientY - f.y;
      }
      editor.setPanelFloatRect(id, {
        ...f,
        x: Math.max(0, Math.min(window.innerWidth - 40, e.clientX - floatGrabDX)),
        y: Math.max(0, Math.min(window.innerHeight - 24, e.clientY - floatGrabDY)),
      });
    }
    // Resolve where it would land and highlight that spot.
    const hit = computeDropTarget(e.clientX, e.clientY);
    editor.dropTarget = hit.target;
    editor.dropRect = hit.rect;
  }

  function onDocPointerUp(e: PointerEvent) {
    const id = editor.dragPanelId;
    if (!id) return;
    editor.dragPanelId = null;
    // Decide drag-vs-click from the actual start→end distance, independent of
    // whether pointermove fired (more robust across WebView quirks).
    const moved = Math.abs(e.clientX - editor.dragStartX) >= 4
               || Math.abs(e.clientY - editor.dragStartY) >= 4;
    if (moved) {
      const target = editor.dropTarget ?? computeDropTarget(e.clientX, e.clientY).target;
      if (target.kind === 'float') {
        const f = editor.floatRect(id);
        editor.setPanelFloatRect(id, { ...f, x: e.clientX - 60, y: e.clientY - 12 });
        editor.setPanelFloat(id);
      } else if (target.kind === 'region-empty') {
        editor.movePanel(id, target.region);
      } else {
        editor.movePanel(id, target.region, target);
      }
    }
    editor.dropTarget = null;
    editor.dropRect = null;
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

  // Load custom brush heads from the brush-heads folder (需求7) and build a small
  // thumbnail data-URL for each so the dropdown can preview them. Exposed so the
  // Preferences dialog can refresh after the user drops in new PNGs.
  async function loadBrushHeads() {
    try {
      const heads = await invoke<{ name: string; width: number; height: number; data: number[] }[]>('list_brush_heads');
      editor.brushHeads = heads.map(h => {
        const data = new Uint8Array(h.data);
        // Thumbnail: white shape on transparent, so it reads on the dark dropdown.
        const oc = new OffscreenCanvas(h.width, h.height);
        const ctx = oc.getContext('2d')!;
        const img = ctx.createImageData(h.width, h.height);
        for (let i = 0; i < data.length; i++) {
          img.data[i * 4] = 255; img.data[i * 4 + 1] = 255; img.data[i * 4 + 2] = 255;
          img.data[i * 4 + 3] = data[i];
        }
        ctx.putImageData(img, 0, 0);
        // toDataURL isn't on OffscreenCanvas; use a tiny HTMLCanvas instead.
        const hc = document.createElement('canvas');
        hc.width = h.width; hc.height = h.height;
        hc.getContext('2d')!.putImageData(img, 0, 0);
        return { name: h.name, w: h.width, h: h.height, data, thumb: hc.toDataURL() };
      });
    } catch (err) {
      console.warn('Failed to load brush heads:', err);
    }
  }
  editor.reloadBrushHeadsFn = loadBrushHeads;

  // ---- OS file drag-and-drop -------------------------------------------
  // Dropping a file from the OS onto the window opens it (like the "打开" menu):
  // .capix restores the layered document; a supported image becomes a new
  // document. Both guard unsaved changes. `dropActive` drives a hint overlay.
  let dropActive = $state(false);
  const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];

  async function openDroppedFile(path: string) {
    const ext = path.split('.').pop()?.toLowerCase() ?? '';
    if (ext === 'capix') {
      await guardUnsaved(() => openCapix(path));
    } else if (IMAGE_EXTS.includes(ext)) {
      await guardUnsaved(() => openImageAsDocument(path));
    }
    // Silently ignore unsupported types.
  }

  onMount(() => {
    let unlisten: (() => void) | undefined;
    startAiListener().then(fn => { unlisten = fn; });

    // OS file drag-drop (Tauri webview event). `enter`/`over` show the hint,
    // `drop` opens the first dropped file, `leave`/`cancel` hide the hint.
    let unlistenDrop: (() => void) | undefined;
    getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === 'enter' || p.type === 'over') {
        dropActive = true;
      } else if (p.type === 'drop') {
        dropActive = false;
        if (p.paths && p.paths.length > 0) void openDroppedFile(p.paths[0]);
      } else {
        dropActive = false;
      }
    }).then(fn => { unlistenDrop = fn; }).catch(err => {
      console.warn('Failed to register drag-drop listener:', err);
    });
    editor.loadKeybindings(defaultKeybindings());
    editor.loadSwatches(DEFAULT_SWATCHES);
    editor.loadLayout();
    editor.loadPrefs();
    editor.loadDocPresets();
    editor.loadBrushPresets();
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

    loadBrushHeads();

    return () => {
      unlisten?.();
      unlistenDrop?.();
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

    // Free transform pending: Enter bakes, Esc cancels.
    if (editor.hasTransformPending) {
      if (e.key === 'Enter') { e.preventDefault(); editor.confirmTransformFn?.(); return; }
      if (e.key === 'Escape') { e.preventDefault(); editor.cancelTransformFn?.(); return; }
    }

    // Pending crop rect: Enter confirms, Esc cancels (需求2).
    if (editor.hasCropPending) {
      if (e.key === 'Enter') { e.preventDefault(); editor.confirmCropFn?.(); return; }
      if (e.key === 'Escape') { e.preventDefault(); editor.cancelCropFn?.(); return; }
    }

    // Pending Bézier path: Enter confirms, Esc cancels (需求9).
    if (editor.hasBezierPending) {
      if (e.key === 'Enter') { e.preventDefault(); editor.confirmBezierFn?.(); return; }
      if (e.key === 'Escape') { e.preventDefault(); editor.cancelBezierFn?.(); return; }
    }

    // Pending polygonal lasso: Enter closes the polygon, Esc cancels it.
    if (editor.hasPolyLassoPending) {
      if (e.key === 'Enter') { e.preventDefault(); editor.confirmPolyLassoFn?.(); return; }
      if (e.key === 'Escape') { e.preventDefault(); editor.cancelPolyLassoFn?.(); return; }
    }

    // Pending Ctrl+Shift curve stroke: Enter bakes, Esc cancels.
    if (editor.hasCurvePending) {
      if (e.key === 'Enter') { e.preventDefault(); editor.confirmCurveFn?.(); return; }
      if (e.key === 'Escape') { e.preventDefault(); editor.cancelCurveFn?.(); return; }
    }

    // Delete / Backspace clears the selected pixels (or the whole active layer
    // when nothing is selected). Only when a document is open and no modifier.
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (editor.hasDocument) { e.preventDefault(); editor.deleteSelection(); return; }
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

<!-- Renders a panel's bare content by id (used inside docked tab bodies). -->
{#snippet panelContent(id: string)}
  {#if id === 'color'}<ColorPanel />
  {:else if id === 'layers'}<LayerPanel />
  {:else if id === 'brushes'}<BrushesPanel />
  {:else if id === 'console'}<CommandConsole />
  {/if}
{/snippet}

<div class="app-layout">
  <MenuBar />
  <OptionsBar />
  <div class="main-area">
    <DockRegion region="left" panel={panelContent} />
    <Toolbar />
    <div class="canvas-area">
      {#if editor.hasDocument}
        <Canvas />
      {:else}
        <div class="empty-state">
          <img class="welcome-art" src={welcomeBg} alt="" draggable="false" />
          <p class="empty-title">欢迎使用 Capix</p>
          <p class="empty-hint">从「文件」菜单新建、打开图片或打开 .capix 文件</p>
          <div class="empty-actions">
            <button class="btn-confirm" onclick={() => editor.openDialog('new-document')}>新建…</button>
            <button onclick={() => openImageDialog()}>打开图片…</button>
            <button onclick={() => openCapixDialog()}>打开 .capix…</button>
          </div>
        </div>
      {/if}
    </div>
    <DockRegion region="right" panel={panelContent} />
  </div>

  <DockRegion region="bottom" panel={panelContent} />

  <StatusBar />
</div>

<!-- OS file drag-drop hint overlay. -->
{#if dropActive}
  <div class="drop-overlay">
    <div class="drop-box">拖放以打开图片 / .capix 文件</div>
  </div>
{/if}

<!-- Floating panels live outside the flex layout so they overlay the canvas. -->
{#each editor.panelsInZone('floating') as id (id)}
  <Panel {id} title={PANEL_TITLES[id] ?? id} dragging={editor.dragPanelId === id}>
    {@render panelContent(id)}
  </Panel>
{/each}

<!-- Precise drop-target highlight while dragging a panel.
     'tab' kind: render a tab-strip-height bar at the top of the leaf so the
     user clearly sees "will merge into tab group". Other kinds: shade the half. -->
{#if editor.dragPanelId && editor.dropRect}
  {#if editor.dropTarget?.kind === 'tab'}
    <div class="drop-highlight drop-tab"
         style="left:{editor.dropRect.x}px; top:{editor.dropRect.y}px; width:{editor.dropRect.w}px; height:{editor.dropRect.h}px;"></div>
    <div class="drop-tab-bar"
         style="left:{editor.dropRect.x}px; top:{editor.dropRect.y}px; width:{editor.dropRect.w}px;"></div>
  {:else}
    <div class="drop-highlight"
         style="left:{editor.dropRect.x}px; top:{editor.dropRect.y}px; width:{editor.dropRect.w}px; height:{editor.dropRect.h}px;"></div>
  {/if}
{/if}

{#if editor.dialog === 'new-document'}
  <NewDocumentDialog onclose={() => editor.closeDialog()} />
{/if}
{#if editor.dialog === 'export'}
  <ExportDialog onclose={() => editor.closeDialog()} />
{/if}
{#if editor.dialog === 'preferences'}
  <PreferencesDialog onclose={() => editor.closeDialog()} />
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
{#if editor.dialog === 'layer-style'}
  <LayerStyleDialog onclose={() => editor.closeDialog()} />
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
  .drop-overlay {
    position: fixed; inset: 0; z-index: 5000;
    display: flex; align-items: center; justify-content: center;
    background: rgba(0, 0, 0, 0.45);
    pointer-events: none;
  }
  .drop-box {
    padding: 24px 40px;
    border: 2px dashed var(--accent);
    border-radius: 10px;
    background: var(--bg-secondary);
    color: var(--text-primary);
    font-size: 15px;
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
  .empty-state {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--text-secondary);
    user-select: none;
  }
  .welcome-art {
    max-width: min(560px, 70%);
    max-height: 55%;
    object-fit: contain;
    border-radius: 12px;
    box-shadow: 0 8px 40px rgba(0, 0, 0, 0.45);
    margin-bottom: 20px;
    -webkit-user-drag: none;
  }
  .empty-title { font-size: 15px; color: var(--text-primary); margin: 0; }
  .empty-hint { font-size: 12px; margin: 0; }
  .empty-actions { display: flex; gap: 8px; margin-top: 14px; }
  .empty-actions button {
    padding: 6px 16px; border-radius: 4px; border: 1px solid var(--border);
    background: var(--bg-tertiary); color: var(--text-primary); font-size: 13px; cursor: pointer;
  }
  .empty-actions button:hover { background: var(--bg-secondary); }
  .empty-actions .btn-confirm { background: var(--accent); color: var(--text-active); border-color: var(--accent); }
  /* Precise drop-target highlight while dragging a panel. */
  .drop-highlight {
    position: fixed;
    z-index: 500;
    pointer-events: none;
    background: rgba(56, 139, 253, 0.18);
    border: 2px solid #388bfd;
    border-radius: 3px;
    transition: left 0.06s, top 0.06s, width 0.06s, height 0.06s;
  }
  /* Tab-merge: lighter fill + a solid bar across the top to signal "will tab here". */
  .drop-highlight.drop-tab {
    background: rgba(56, 139, 253, 0.10);
    border-color: #388bfd;
  }
  .drop-tab-bar {
    position: fixed;
    z-index: 501;
    pointer-events: none;
    height: 3px;
    background: #388bfd;
    border-radius: 2px;
    transition: left 0.06s, top 0.06s, width 0.06s;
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
