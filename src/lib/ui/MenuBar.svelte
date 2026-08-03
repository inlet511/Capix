<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { openImageDialog, exportImageDialog, importImageDialog } from '../file-service';
  import { saveCapixDialog, saveCapixCurrent, openCapixDialog, overwriteOriginalImage } from '../capix-service';
  import { closeDocumentGuarded } from '../doc-service';
  import { runCommand } from '../engine/commands';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import appIcon from '../../assets/app-icon.png';

  // Custom window controls (需求11): the native title bar is disabled
  // (tauri.conf decorations:false), so we drive min/max/close ourselves.
  const appWindow = getCurrentWindow();
  function minimize() { appWindow.minimize(); }
  function toggleMaximize() { appWindow.toggleMaximize(); }
  function closeWindow() { appWindow.close(); }

  interface MenuAction {
    label?: string;
    run?: () => void;
    disabled?: boolean;
    separator?: boolean;
    submenu?: MenuAction[];
  }

  function menu(label: string, items: MenuAction[]) {
    return { label, items };
  }

  const sep: MenuAction = { separator: true };

  const menus = $derived([
    menu('文件', [
      { label: '新建…', run: () => editor.openDialog('new-document') },
      sep,
      { label: '打开图片…', run: () => openImageDialog() },
      { label: '打开 .capix…', run: () => openCapixDialog() },
      { label: '导入图片…', run: () => importImageDialog(), disabled: !editor.hasDocument },
      sep,
      { label: '保存', run: () => saveCapixCurrent(), disabled: !editor.hasDocument },
      { label: '另存为 .capix…', run: () => saveCapixDialog(), disabled: !editor.hasDocument },
      { label: '覆盖原图保存', run: () => overwriteOriginalImage(), disabled: !editor.imagePath },
      { label: '导出图片…', run: () => exportImageDialog(), disabled: !editor.hasDocument },
      sep,
      { label: '关闭文档', run: () => closeDocumentGuarded(), disabled: !editor.hasDocument },
    ]),
    menu('编辑', [
      { label: '撤销', run: () => editor.undo(), disabled: !editor.history.canUndo },
      { label: '重做', run: () => editor.redo(), disabled: !editor.history.canRedo },
      sep,
      { label: '自由变换  Ctrl+T', run: () => editor.beginFreeTransform(), disabled: !editor.hasDocument },
      sep,
      { label: '快捷键设置…', run: () => editor.openDialog('keybindings') },
      { label: '首选项…', run: () => editor.openDialog('preferences') },
    ]),
    menu('图像', [
      { label: '图像大小…', run: () => editor.openDialog('image-size') },
      { label: '画布大小…', run: () => editor.openDialog('canvas-size') },
      sep,
      { label: '调整', submenu: [
        { label: '亮度/对比度…', run: () => editor.openDialog('adjust:brightnessContrast') },
        { label: '色阶…', run: () => editor.openDialog('adjust:levels') },
        { label: '曲线…', run: () => editor.openDialog('adjust:curves') },
        { label: '曝光度…', run: () => editor.openDialog('adjust:exposure') },
        { label: '自然饱和度…', run: () => editor.openDialog('adjust:saturation') },
        { label: '色彩平衡…', run: () => editor.openDialog('adjust:colorBalance') },
        sep,
        { label: '黑白', run: () => editor.openDialog('adjust:blackWhite') },
        { label: '反相', run: () => editor.openDialog('adjust:invert') },
        { label: '阈值…', run: () => editor.openDialog('adjust:threshold') },
      ] },
      sep,
      { label: '旋转画布', submenu: [
        { label: '顺时针 90°', run: () => runCommand('rotate_document', { dir: 'cw' }) },
        { label: '逆时针 90°', run: () => runCommand('rotate_document', { dir: 'ccw' }) },
        { label: '180°', run: () => runCommand('rotate_document', { dir: '180' }) },
      ] },
      { label: '翻转画布', submenu: [
        { label: '水平翻转', run: () => runCommand('flip_document', { axis: 'h' }) },
        { label: '垂直翻转', run: () => runCommand('flip_document', { axis: 'v' }) },
      ] },
    ]),
    menu('图层', [
      { label: '新建图层', run: () => runCommand('add_layer') },
      { label: '删除图层', run: () => runCommand('delete_layer') },
      sep,
      { label: '向下合并', run: () => editor.mergeDown(), disabled: !editor.hasDocument },
      { label: '合并全部图层', run: () => editor.mergeAll(), disabled: !editor.hasDocument },
      sep,
      { label: '图层样式…', run: () => editor.openDialog('layer-style'), disabled: !editor.hasDocument },
      sep,
      { label: '旋转图层', submenu: [
        { label: '顺时针 90°', run: () => runCommand('rotate_layer', { dir: 'cw' }) },
        { label: '逆时针 90°', run: () => runCommand('rotate_layer', { dir: 'ccw' }) },
        { label: '180°', run: () => runCommand('rotate_layer', { dir: '180' }) },
      ] },
      { label: '翻转图层', submenu: [
        { label: '水平翻转', run: () => runCommand('flip_layer', { axis: 'h' }) },
        { label: '垂直翻转', run: () => runCommand('flip_layer', { axis: 'v' }) },
      ] },
    ]),
    menu('选择', [
      { label: '全选', run: () => editor.selectAll(), disabled: !editor.hasDocument },
      { label: '反选', run: () => editor.invertSelection(), disabled: !editor.hasDocument },
      { label: '取消选择', run: () => editor.clearSelection(), disabled: !editor.hasSelection },
      sep,
      { label: '删除选区内容', run: () => editor.deleteSelection(), disabled: !editor.hasDocument },
    ]),
    menu('视图', [
      { label: '放大', run: () => editor.setZoom(editor.zoom * 1.25) },
      { label: '缩小', run: () => editor.setZoom(editor.zoom * 0.8) },
      { label: '实际像素', run: () => editor.resetView() },
      sep,
      { label: (editor.isPanelVisible('color') ? '隐藏' : '显示') + '颜色面板',
        run: () => editor.togglePanel('color', 'right') },
      { label: (editor.isPanelVisible('layers') ? '隐藏' : '显示') + '图层面板',
        run: () => editor.togglePanel('layers', 'right') },
      { label: (editor.isPanelVisible('brushes') ? '隐藏' : '显示') + '笔触面板',
        run: () => editor.togglePanel('brushes', 'right') },
      { label: (editor.consoleOpen ? '隐藏' : '显示') + '命令控制台 (`)',
        run: () => editor.toggleConsole() },
      sep,
      { label: '重置面板布局', run: () => editor.resetLayout() },
    ]),
  ]);

  let openMenu = $state<string | null>(null);
  let openSubmenu = $state<string | null>(null);

  function toggleMenu(label: string) {
    openMenu = openMenu === label ? null : label;
    openSubmenu = null;
  }

  function closeMenu() { openMenu = null; openSubmenu = null; }

  function activate(item: MenuAction) {
    if (item.disabled || item.separator || item.submenu) return;
    closeMenu();
    item.run?.();
  }
</script>

<!-- The whole bar is the window drag region; interactive children opt out via
     their own pointer handling (buttons sit above the drag layer). -->
<div class="menubar" role="menubar" tabindex="-1" onmouseleave={closeMenu} data-tauri-drag-region>
  <img class="app-icon" src={appIcon} alt="Capix" draggable="false" />
  {#each menus as m}
    <div class="menu-item"
         class:active={openMenu === m.label}>
      <button onclick={() => toggleMenu(m.label)}>
        {m.label}
      </button>
      {#if openMenu === m.label}
        <div class="dropdown">
          {#each m.items as item, i}
            {#if item.separator}
              <div class="separator"></div>
            {:else if item.submenu}
              <div class="submenu-wrap"
                   role="menuitem" tabindex="-1"
                   onmouseenter={() => openSubmenu = m.label + i}
                   onmouseleave={() => openSubmenu = null}>
                <button class="dropdown-item has-submenu">
                  <span>{item.label}</span>
                  <span class="arrow">›</span>
                </button>
                {#if openSubmenu === m.label + i}
                  <div class="dropdown submenu">
                    {#each item.submenu as sub}
                      {#if sub.separator}
                        <div class="separator"></div>
                      {:else}
                        <button class="dropdown-item"
                                class:disabled={sub.disabled}
                                onclick={() => activate(sub)}>
                          {sub.label}
                        </button>
                      {/if}
                    {/each}
                  </div>
                {/if}
              </div>
            {:else}
              <button class="dropdown-item"
                      class:disabled={item.disabled}
                      onclick={() => activate(item)}>
                {item.label}
              </button>
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  {/each}
  <div class="spacer" data-tauri-drag-region></div>
  <div class="win-controls">
    <button class="win-btn" title="最小化" aria-label="最小化" onclick={minimize}>
      <svg width="10" height="10" viewBox="0 0 10 10"><rect x="1" y="5" width="8" height="1" fill="currentColor"/></svg>
    </button>
    <button class="win-btn" title="最大化/还原" aria-label="最大化" onclick={toggleMaximize}>
      <svg width="10" height="10" viewBox="0 0 10 10"><rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1"/></svg>
    </button>
    <button class="win-btn close" title="关闭" aria-label="关闭" onclick={closeWindow}>
      <svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1 L9 9 M9 1 L1 9" stroke="currentColor" stroke-width="1.2"/></svg>
    </button>
  </div>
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
  .separator {
    height: 1px;
    background: var(--border);
    margin: 4px 8px;
  }
  .submenu-wrap { position: relative; }
  .dropdown-item.has-submenu {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .submenu-wrap:hover > .dropdown-item.has-submenu {
    background: var(--accent);
    color: var(--text-active);
  }
  .arrow { opacity: 0.7; padding-left: 12px; }
  .dropdown.submenu {
    top: -5px;
    left: 100%;
  }
  .app-icon {
    width: 18px;
    height: 18px;
    margin: 0 6px 0 4px;
    -webkit-user-drag: none;
    user-select: none;
    flex: 0 0 auto;
  }
  .spacer { flex: 1 1 auto; align-self: stretch; }
  .win-controls {
    display: flex;
    align-items: stretch;
    height: 100%;
    flex: 0 0 auto;
  }
  .win-btn {
    width: 42px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    color: var(--text-secondary);
    cursor: pointer;
  }
  .win-btn:hover { background: var(--bg-tertiary); color: var(--text-primary); }
  .win-btn.close:hover { background: #e11d48; color: #fff; }
</style>
