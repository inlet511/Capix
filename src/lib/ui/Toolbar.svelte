<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  // Tool glyphs are inline SVGs (imported raw) that use `fill="currentColor"`,
  // so they follow the button's text color for hover/active states.
  import move from '../../assets/tool-icons/move.svg?raw';
  import marquee from '../../assets/tool-icons/marquee.svg?raw';
  import lasso from '../../assets/tool-icons/lasso.svg?raw';
  import wand from '../../assets/tool-icons/wand.svg?raw';
  import crop from '../../assets/tool-icons/crop.svg?raw';
  import brush from '../../assets/tool-icons/brush.svg?raw';
  import pencil from '../../assets/tool-icons/pencil.svg?raw';
  import eraser from '../../assets/tool-icons/eraser.svg?raw';
  import bucket from '../../assets/tool-icons/bucket.svg?raw';
  import shape from '../../assets/tool-icons/shape.svg?raw';
  import curve from '../../assets/tool-icons/curve.svg?raw';
  import text from '../../assets/tool-icons/text.svg?raw';
  import zoom from '../../assets/tool-icons/zoom.svg?raw';

  const tools = [
    { id: 'move', label: '移动 (V)', icon: move },
    { id: 'marquee', label: '选框 (M)', icon: marquee },
    { id: 'lasso', label: '套索 (L)', icon: lasso },
    { id: 'wand', label: '魔棒 (W)', icon: wand },
    { id: 'crop', label: '裁剪 (C)', icon: crop },
    { id: 'brush', label: '画笔 (B)', icon: brush },
    { id: 'pencil', label: '铅笔 (N)', icon: pencil },
    { id: 'eraser', label: '橡皮擦 (E)', icon: eraser },
    { id: 'bucket', label: '油漆桶 (G)', icon: bucket },
    { id: 'shape', label: '形状 (U)', icon: shape },
    { id: 'curve', label: '曲线 (P)', icon: curve },
    { id: 'text', label: '文字 (T)', icon: text },
    { id: 'zoom', label: '缩放 (Z)', icon: zoom },
  ];

  function selectTool(id: string) {
    editor.activeTool = id;
  }
</script>

<div class="toolbar">
  {#each tools as tool}
    <button
      class="tool-btn"
      class:active={editor.activeTool === tool.id}
      title={tool.label}
      onclick={() => selectTool(tool.id)}
    >
      {@html tool.icon}
    </button>
  {/each}
</div>

<style>
  .toolbar {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: var(--toolbox-width);
    background: var(--bg-secondary);
    border-right: 1px solid var(--border);
    padding: 4px 0;
    gap: 2px;
  }
  .tool-btn {
    width: 32px;
    height: 32px;
    background: none;
    border: 1px solid transparent;
    border-radius: 4px;
    color: var(--text-primary);
    font-size: 16px;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .tool-btn:hover { background: var(--bg-tertiary); }
  .tool-btn.active {
    background: var(--accent);
    color: var(--text-active);
  }
  /* Size the inline SVG glyphs; they inherit color via currentColor. */
  .tool-btn :global(svg) {
    width: 18px;
    height: 18px;
    display: block;
    pointer-events: none;
  }
</style>
