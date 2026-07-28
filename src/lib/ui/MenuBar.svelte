<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import { openImageDialog, exportImageDialog } from '../file-service';
  import { saveCapixDialog, openCapixDialog } from '../capix-service';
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
      { label: '打开 .capix…', run: () => openCapixDialog() },
      { label: '另存为 .capix…', run: () => saveCapixDialog() },
      { label: '导出图片…', run: () => exportImageDialog() },
    ]),
    menu('编辑', [
      { label: '撤销', run: () => editor.undo(), disabled: !editor.history.canUndo },
      { label: '重做', run: () => editor.redo(), disabled: !editor.history.canRedo },
      { label: '快捷键设置…', run: () => editor.openDialog('keybindings') },
    ]),
    menu('图像', [
      { label: '图像大小…', run: () => editor.openDialog('image-size') },
      { label: '画布大小…', run: () => editor.openDialog('canvas-size') },
      { label: '顺时针旋转 90°', run: () => runCommand('rotate_document', { dir: 'cw' }) },
      { label: '逆时针旋转 90°', run: () => runCommand('rotate_document', { dir: 'ccw' }) },
      { label: '旋转 180°', run: () => runCommand('rotate_document', { dir: '180' }) },
      { label: '水平翻转画布', run: () => runCommand('flip_document', { axis: 'h' }) },
      { label: '垂直翻转画布', run: () => runCommand('flip_document', { axis: 'v' }) },
    ]),
    menu('调整', [
      { label: '亮度/对比度…', run: () => editor.openDialog('adjust:brightnessContrast') },
      { label: '色阶…', run: () => editor.openDialog('adjust:levels') },
      { label: '曲线…', run: () => editor.openDialog('adjust:curves') },
      { label: '曝光度…', run: () => editor.openDialog('adjust:exposure') },
      { label: '自然饱和度…', run: () => editor.openDialog('adjust:saturation') },
      { label: '色彩平衡…', run: () => editor.openDialog('adjust:colorBalance') },
      { label: '黑白', run: () => editor.openDialog('adjust:blackWhite') },
      { label: '反相', run: () => editor.openDialog('adjust:invert') },
      { label: '阈值…', run: () => editor.openDialog('adjust:threshold') },
    ]),
    menu('图层', [
      { label: '新建图层', run: () => runCommand('add_layer') },
      { label: '删除图层', run: () => runCommand('delete_layer') },
      { label: '图层顺时针旋转 90°', run: () => runCommand('rotate_layer', { dir: 'cw' }) },
      { label: '图层逆时针旋转 90°', run: () => runCommand('rotate_layer', { dir: 'ccw' }) },
      { label: '图层旋转 180°', run: () => runCommand('rotate_layer', { dir: '180' }) },
      { label: '图层水平翻转', run: () => runCommand('flip_layer', { axis: 'h' }) },
      { label: '图层垂直翻转', run: () => runCommand('flip_layer', { axis: 'v' }) },
    ]),
    menu('视图', [
      { label: '放大', run: () => editor.setZoom(editor.zoom * 1.25) },
      { label: '缩小', run: () => editor.setZoom(editor.zoom * 0.8) },
      { label: '实际像素', run: () => editor.resetView() },
      { label: (editor.isPanelVisible('color') ? '隐藏' : '显示') + '颜色面板',
        run: () => editor.togglePanel('color', 'right') },
      { label: (editor.isPanelVisible('layers') ? '隐藏' : '显示') + '图层面板',
        run: () => editor.togglePanel('layers', 'right') },
      { label: (editor.consoleOpen ? '隐藏' : '显示') + '命令控制台 (`)',
        run: () => editor.toggleConsole() },
      { label: '重置面板布局', run: () => editor.resetLayout() },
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
