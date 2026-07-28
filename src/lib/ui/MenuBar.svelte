<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { openImageDialog, exportImageDialog } from '../file-service';
  import { runCommand } from '../engine/commands';

  interface MenuAction {
    label: string;
    run?: () => void;
    disabled?: boolean;
  }

  function menu(label: string, items: MenuAction[]) {
    return { label, items };
  }

  const menus = $derived([
    menu('文件', [
      { label: '打开图片…', run: () => openImageDialog() },
      { label: '导出…', run: () => exportImageDialog() },
    ]),
    menu('编辑', [
      { label: '撤销', run: () => editor.undo(), disabled: !editor.history.canUndo },
      { label: '重做', run: () => editor.redo(), disabled: !editor.history.canRedo },
    ]),
    menu('图层', [
      { label: '新建图层', run: () => runCommand('add_layer') },
      { label: '删除图层', run: () => runCommand('delete_layer') },
    ]),
    menu('视图', [
      { label: '放大', run: () => editor.setZoom(editor.zoom * 1.25) },
      { label: '缩小', run: () => editor.setZoom(editor.zoom * 0.8) },
      { label: '实际像素', run: () => editor.resetView() },
      { label: editor.consoleOpen ? '隐藏命令控制台 (`)' : '命令控制台 (`)',
        run: () => editor.toggleConsole() },
    ]),
  ]);

  let openMenu = $state<string | null>(null);

  function toggleMenu(label: string) {
    openMenu = openMenu === label ? null : label;
  }

  function closeMenu() { openMenu = null; }

  function activate(item: MenuAction) {
    closeMenu();
    if (!item.disabled) item.run?.();
  }
</script>

<div class="menubar" role="menubar" tabindex="-1" onmouseleave={closeMenu}>
  {#each menus as m}
    <div class="menu-item"
         class:active={openMenu === m.label}>
      <button onclick={() => toggleMenu(m.label)}>
        {m.label}
      </button>
      {#if openMenu === m.label}
        <div class="dropdown">
          {#each m.items as item}
            <button class="dropdown-item"
                    class:disabled={item.disabled}
                    onclick={() => activate(item)}>
              {item.label}
            </button>
          {/each}
        </div>
      {/if}
    </div>
  {/each}
  <div class="title">Capix</div>
</div>

<style>
  .menubar {
    display: flex;
    align-items: center;
    height: var(--toolbar-height);
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border);
    padding: 0 4px;
  }
  .menu-item { position: relative; }
  .menu-item > button {
    background: none; border: none; color: var(--text-primary);
    padding: 4px 10px; cursor: pointer; font-size: 12px;
  }
  .menu-item > button:hover,
  .menu-item.active > button {
    background: var(--bg-tertiary); border-radius: 3px;
  }
  .dropdown {
    position: absolute;
    top: 100%;
    left: 0;
    min-width: 160px;
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: 4px;
    box-shadow: 0 4px 12px rgba(0,0,0,0.4);
    z-index: 100;
    padding: 4px 0;
  }
  .dropdown-item {
    display: block;
    width: 100%;
    text-align: left;
    background: none;
    border: none;
    color: var(--text-primary);
    padding: 6px 14px;
    cursor: pointer;
    font-size: 12px;
  }
  .dropdown-item:hover {
    background: var(--accent);
    color: var(--text-active);
  }
  .dropdown-item.disabled {
    color: var(--text-secondary);
    opacity: 0.4;
    cursor: default;
  }
  .dropdown-item.disabled:hover {
    background: none;
    color: var(--text-secondary);
  }
  .title {
    margin-left: auto;
    padding: 0 12px;
    color: var(--text-secondary);
    font-weight: 600;
  }
</style>
