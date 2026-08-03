import { editor } from '../stores/editor.svelte';
import { bridge } from '../bridge';
import { createLayer, createDocument } from './document';
import { BLEND_MODES } from './blending';
import { StrokeSession, hexToRgb } from './stroke';
import { bucketFill, solidFill } from './fill';
import { getPerfLog, clearPerfLog } from './perf';
import { shiftPixels, moveSelectedPixels } from './transform';
import { rasterizeText, blitText } from './text';
import { rasterizeShape, rasterizeBezier, type ShapeKind, type LineStyle } from './shapes';
import * as adj from './adjustments';
import { rasterizeRect, rasterizeEllipse, rasterizePolygon, magicWandSelect, type SelectionOp } from './selection';
import { openImageAsLayer, openImageAsDocument, exportImage } from '../file-service';
import { saveCapix, openCapix } from '../capix-service';

/**
 * Unified command registry.
 *
 * Every scriptable operation lives here as a named command with a JSON-schema
 * description of its parameters. This is the single surface the AI/HTTP layer
 * calls, and the same registry the UI can dispatch through — so anything the UI
 * can do is reachable programmatically. Each command validates its params,
 * mutates the editor state, pushes any pixel changes to the GPU via `bridge`,
 * and returns a JSON-serializable result.
 */

export interface CommandParam {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'object';
  description: string;
  required?: boolean;
  default?: unknown;
  enum?: string[];
}

export interface CommandDef {
  name: string;
  description: string;
  params: Record<string, CommandParam>;
  handler: (args: Record<string, any>) => unknown | Promise<unknown>;
}

const registry = new Map<string, CommandDef>();

function def(cmd: CommandDef) {
  registry.set(cmd.name, cmd);
}

function requireActiveLayer() {
  const layer = editor.activeLayer;
  if (!layer) throw new Error('No active layer');
  if (!layer.pixels) throw new Error('Active layer has no pixel buffer');
  if (layer.locked) throw new Error('Active layer is locked');
  return layer;
}

// ---- Introspection -------------------------------------------------------

def({
  name: 'list_commands',
  description: '列出所有可用命令及其参数 schema，供 AI 自省调用能力。',
  params: {},
  handler: () =>
    [...registry.values()].map(c => ({
      name: c.name,
      description: c.description,
      params: c.params,
    })),
});

def({
  name: 'get_state',
  description: '获取当前编辑器状态：文档尺寸、图层列表、激活图层、当前工具与画笔设置。',
  params: {},
  handler: () => ({
    document: { width: editor.doc.width, height: editor.doc.height },
    activeLayerId: editor.doc.activeLayerId,
    activeTool: editor.activeTool,
    foregroundColor: editor.foregroundColor,
    backgroundColor: editor.backgroundColor,
    brushSize: editor.brushSize,
    brushHardness: editor.brushHardness,
    hasSelection: editor.hasSelection,
    marqueeShape: editor.marqueeShape,
    marqueeFeather: editor.marqueeFeather,
    zoom: editor.zoom,
    layers: editor.doc.layers.map(l => ({
      id: l.id, name: l.name, visible: l.visible,
      locked: l.locked, opacity: l.opacity, blendMode: l.blendMode,
    })),
  }),
});

// ---- Tool / color / brush ------------------------------------------------

def({
  name: 'set_tool',
  description: '切换当前工具。',
  params: {
    tool: { type: 'string', description: '工具 id', required: true,
      enum: ['move', 'marquee', 'lasso', 'wand', 'crop', 'eyedropper',
             'brush', 'pencil', 'eraser', 'bucket', 'shape', 'curve', 'text', 'zoom'] },
  },
  handler: ({ tool }) => { editor.activeTool = tool; return { tool }; },
});

def({
  name: 'set_foreground_color',
  description: '设置前景色（画笔颜色）。',
  params: {
    color: { type: 'string', description: '十六进制颜色，如 #ff0000', required: true },
  },
  handler: ({ color }) => {
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error('color 必须是 #rrggbb 格式');
    editor.foregroundColor = color;
    return { color };
  },
});

def({
  name: 'pick_color',
  description: '吸管：读取激活图层在 (x, y) 处的像素颜色并设为前景色。返回拾取到的颜色。',
  params: {
    x: { type: 'number', description: '文档坐标 x', required: true },
    y: { type: 'number', description: '文档坐标 y', required: true },
  },
  handler: ({ x, y }) => {
    const layer = requireActiveLayer();
    const ix = Math.floor(x), iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= editor.doc.width || iy >= editor.doc.height)
      throw new Error('坐标超出画布范围');
    const d = layer.pixels!.data;
    const p = (iy * editor.doc.width + ix) * 4;
    const hex = '#' + [d[p], d[p + 1], d[p + 2]]
      .map(v => v.toString(16).padStart(2, '0')).join('');
    editor.foregroundColor = hex;
    return { color: hex, alpha: d[p + 3] };
  },
});

def({
  name: 'set_brush',
  description: '设置画笔直径和硬度。',
  params: {
    size: { type: 'number', description: '直径 px (1-500)' },
    hardness: { type: 'number', description: '硬度 0-100' },
  },
  handler: ({ size, hardness }) => {
    if (size !== undefined) editor.brushSize = Math.max(1, Math.min(500, size));
    if (hardness !== undefined) editor.brushHardness = Math.max(0, Math.min(100, hardness));
    return { size: editor.brushSize, hardness: editor.brushHardness };
  },
});

// ---- Drawing -------------------------------------------------------------

def({
  name: 'brush_stroke',
  description: '在激活图层上绘制一条画笔笔迹，沿给定点序列连成线。使用当前前景色，除非传入 color。erase=true 时改为擦除（降低不透明度）。',
  params: {
    points: { type: 'object', description: '文档坐标点数组 [{x,y}, ...]', required: true },
    size: { type: 'number', description: '直径 px，默认用当前画笔' },
    hardness: { type: 'number', description: '硬度 0-100，默认用当前画笔' },
    color: { type: 'string', description: '十六进制颜色，默认前景色' },
    erase: { type: 'boolean', description: '是否擦除模式，默认 false' },
    brushType: { type: 'string', description: '笔头形状', enum: ['round', 'square'] },
    spacing: { type: 'number', description: '间距（直径的比例 0-1，0=自动）' },
    pencil: { type: 'boolean', description: '铅笔模式（硬边无抗锯齿），默认 false' },
    opacity: { type: 'number', description: '笔迹不透明度 0-1，默认当前前景不透明度' },
    positionJitter: { type: 'number', description: '位置抖动半径 R（像素），落点在半径 R 内随机偏移，默认当前设置' },
    sizeJitter: { type: 'number', description: '大小抖动 0-1，每 dab 随机缩小，默认当前设置' },
    sizePositionLink: { type: 'number', description: '大小-位置关联 0-1：0=大小纯随机，1=大小缩减与离中心偏移成正比，默认当前设置' },
    angleJitter: { type: 'number', description: '角度抖动 0-1，笔头随机旋转（仅方形/图章），默认当前设置' },
    hueJitter: { type: 'number', description: '色相抖动 0-1，在前景色相基础上随机偏移，默认当前设置' },
    saturationJitter: { type: 'number', description: '饱和度抖动 0-1，默认当前设置' },
    brightnessJitter: { type: 'number', description: '亮度抖动 0-1，默认当前设置' },
    opacityJitter: { type: 'number', description: '透明度抖动 0-1，每 dab 随机降低不透明度，默认当前设置' },
  },
  handler: ({ points, size, hardness, color, erase = false, brushType, spacing, pencil = false, opacity,
              positionJitter, sizeJitter, sizePositionLink, angleJitter, hueJitter, saturationJitter, brightnessJitter, opacityJitter }) => {
    const layer = requireActiveLayer();
    if (!Array.isArray(points) || points.length === 0)
      throw new Error('points 必须是非空数组');
    editor.recordPixelEdit(pencil ? '铅笔' : (erase ? '橡皮擦' : '画笔'), () => {
      const stroke = new StrokeSession(
        layer.pixels!, editor.doc.width, editor.doc.height,
        {
          size: size ?? editor.brushSize,
          hardness: pencil ? 100 : (hardness ?? editor.brushHardness),
          color: hexToRgb(color ?? editor.foregroundColor),
          mask: editor.selectionData,
          erase: !!erase,
          brushType: (brushType as 'round' | 'square') ?? editor.brushType,
          spacing: spacing ?? editor.brushSpacing,
          pencil: !!pencil,
          opacity: opacity ?? editor.foregroundAlpha,
          stamp: pencil ? null : editor.activeBrushStamp,
          positionJitter: pencil ? 0 : (positionJitter ?? editor.brushPositionJitter),
          sizeJitter: pencil ? 0 : (sizeJitter ?? editor.brushSizeJitter),
          sizePositionLink: pencil ? 0 : (sizePositionLink ?? editor.brushSizePositionLink),
          angleJitter: pencil ? 0 : (angleJitter ?? editor.brushAngleJitter),
          hueJitter: pencil ? 0 : (hueJitter ?? editor.brushHueJitter),
          saturationJitter: pencil ? 0 : (saturationJitter ?? editor.brushSaturationJitter),
          brightnessJitter: pencil ? 0 : (brightnessJitter ?? editor.brushBrightnessJitter),
          opacityJitter: pencil ? 0 : (opacityJitter ?? editor.brushOpacityJitter),
        },
      );
      stroke.begin(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) stroke.to(points[i].x, points[i].y);
      bridge.uploadLayer(layer.id, layer.pixels!);
    }, layer);
    return { drawn: points.length, erase: !!erase, pencil: !!pencil };
  },
});

def({
  name: 'draw_shape',
  description: '在激活图层绘制基础位图形状（直线/矩形/圆角矩形/椭圆）。可参数化描边与填充。描边默认前景色，填充默认背景色。',
  params: {
    kind: { type: 'string', description: '形状类型', required: true, enum: ['line', 'rect', 'roundRect', 'ellipse'] },
    x0: { type: 'number', description: '包围盒左上 x', required: true },
    y0: { type: 'number', description: '包围盒左上 y', required: true },
    x1: { type: 'number', description: '包围盒右下 x', required: true },
    y1: { type: 'number', description: '包围盒右下 y', required: true },
    radius: { type: 'number', description: '圆角矩形圆角半径 px，默认 0' },
    stroke: { type: 'boolean', description: '是否描边，默认 true' },
    strokeColor: { type: 'string', description: '描边颜色十六进制，默认前景色' },
    strokeWidth: { type: 'number', description: '描边粗细 px，默认 3' },
    lineStyle: { type: 'string', description: '线型', enum: ['solid', 'dashed', 'dotted'] },
    fill: { type: 'boolean', description: '是否填充，默认 false' },
    fillColor: { type: 'string', description: '填充颜色十六进制，默认背景色' },
  },
  handler: ({ kind, x0, y0, x1, y1, radius, stroke = true, strokeColor, strokeWidth, lineStyle, fill = false, fillColor }) => {
    const layer = requireActiveLayer();
    editor.recordPixelEdit('形状', () => {
      const dirty = rasterizeShape(layer.pixels!, editor.doc.width, editor.doc.height,
        { kind: kind as ShapeKind, x0, y0, x1, y1, radius },
        {
          stroke: !!stroke,
          strokeColor: hexToRgb(strokeColor ?? editor.foregroundColor),
          strokeWidth: strokeWidth ?? 3,
          lineStyle: (lineStyle as LineStyle) ?? 'solid',
          fill: kind !== 'line' && !!fill,
          fillColor: hexToRgb(fillColor ?? editor.backgroundColor),
          mask: editor.selectionData,
        });
      if (dirty) bridge.uploadLayer(layer.id, layer.pixels!);
    }, layer);
    return { kind };
  },
});

def({
  name: 'draw_curve',
  description: '在激活图层绘制贝塞尔曲线。points 是控制点列表：锚点,控制点,控制点,锚点,…（长度 3n+1），或仅两点画直线。默认前景色。',
  params: {
    points: { type: 'object', description: '控制点数组 [{x,y},...]（3n+1 个）', required: true },
    color: { type: 'string', description: '十六进制颜色，默认前景色' },
    width: { type: 'number', description: '粗细 px，默认 3' },
    lineStyle: { type: 'string', description: '线型', enum: ['solid', 'dashed', 'dotted'] },
    closed: { type: 'boolean', description: '是否闭合路径，默认 false' },
  },
  handler: ({ points, color, width, lineStyle, closed = false }) => {
    const layer = requireActiveLayer();
    if (!Array.isArray(points) || points.length < 2)
      throw new Error('points 至少需要 2 个点');
    editor.recordPixelEdit('曲线', () => {
      const dirty = rasterizeBezier(layer.pixels!, editor.doc.width, editor.doc.height,
        { points, closed: !!closed },
        {
          stroke: true,
          strokeColor: hexToRgb(color ?? editor.foregroundColor),
          strokeWidth: width ?? 3,
          lineStyle: (lineStyle as LineStyle) ?? 'solid',
          fill: false,
          fillColor: hexToRgb(editor.foregroundColor),
          mask: editor.selectionData,
        });
      if (dirty) bridge.uploadLayer(layer.id, layer.pixels!);
    }, layer);
    return { segments: Math.max(0, Math.floor((points.length - 1) / 3)) };
  },
});

def({
  name: 'draw_text',
  description: '在激活图层的 (x, y) 处栅格化绘制文字（左上角对齐）。文字变成普通像素，之后可移动/擦除但不能再编辑文字内容。默认前景色、当前字体与字号。支持 \\n 换行。',
  params: {
    x: { type: 'number', description: '文字块左上角 x', required: true },
    y: { type: 'number', description: '文字块左上角 y', required: true },
    text: { type: 'string', description: '文字内容（可含换行）', required: true },
    size: { type: 'number', description: '字号 px，默认当前字号' },
    font: { type: 'string', description: 'CSS 字体族，默认当前字体' },
    color: { type: 'string', description: '十六进制颜色，默认前景色' },
  },
  handler: ({ x, y, text, size, font, color }) => {
    const layer = requireActiveLayer();
    if (typeof text !== 'string' || text.length === 0)
      throw new Error('text 不能为空');
    const raster = rasterizeText({
      text,
      font: font ?? editor.textFont,
      size: size ?? editor.textSize,
      color: hexToRgb(color ?? editor.foregroundColor),
    });
    if (!raster) return { drawn: false };
    let dirty: ReturnType<typeof blitText> = null;
    editor.recordPixelEdit('文字', () => {
      dirty = blitText(layer.pixels!, editor.doc.width, editor.doc.height, raster, x, y);
      if (dirty) bridge.uploadLayer(layer.id, layer.pixels!);
    }, layer);
    if (!dirty) return { drawn: false };
    return { drawn: true, width: raster.width, height: raster.height };
  },
});

def({
  name: 'fill_layer',
  description: '用纯色填充激活图层（整层）。',
  params: {
    color: { type: 'string', description: '十六进制颜色', required: true },
    alpha: { type: 'number', description: '不透明度 0-255，默认 255' },
  },
  handler: ({ color, alpha = 255 }) => {
    const layer = requireActiveLayer();
    editor.recordPixelEdit('填充', () => {
      // Fills the whole layer, or just the selection when one is active.
      solidFill(
        layer.pixels!, editor.doc.width, editor.doc.height,
        hexToRgb(color), Math.max(0, Math.min(255, alpha)), editor.selectionData,
      );
      bridge.uploadLayer(layer.id, layer.pixels!);
    }, layer);
    return { filled: layer.id };
  },
});

def({
  name: 'bucket_fill',
  description: '油漆桶。mode=similar（默认）从指定点向外填充颜色相近的连通区域（受容差控制）；mode=fill 直接填满整个选区（无选区则填满整层），不管原有内容。两种模式都限制在选区内。',
  params: {
    x: { type: 'number', description: '起始点文档坐标 x（similar 模式必需）' },
    y: { type: 'number', description: '起始点文档坐标 y（similar 模式必需）' },
    color: { type: 'string', description: '十六进制填充色，默认前景色' },
    tolerance: { type: 'number', description: '颜色容差 0-255，默认 32（仅 similar 模式）' },
    mode: { type: 'string', description: '填充模式', enum: ['similar', 'fill'], default: 'similar' },
  },
  handler: ({ x, y, color, tolerance = 32, mode = 'similar' }) => {
    const layer = requireActiveLayer();
    const rgb = hexToRgb(color ?? editor.foregroundColor);
    let dirty: ReturnType<typeof solidFill> = null;
    editor.recordPixelEdit(mode === 'fill' ? '填充' : '油漆桶', () => {
      if (mode === 'fill') {
        dirty = solidFill(
          layer.pixels!, editor.doc.width, editor.doc.height,
          rgb, 255, editor.selectionData,
        );
      } else {
        if (typeof x !== 'number' || typeof y !== 'number')
          throw new Error('similar 模式需要 x, y 起始点');
        dirty = bucketFill(
          layer.pixels!, editor.doc.width, editor.doc.height,
          x, y, rgb, Math.max(0, Math.min(255, tolerance)),
          editor.selectionData,
        );
      }
      if (dirty) bridge.uploadLayer(layer.id, layer.pixels!);
    }, layer);
    if (!dirty) return { filled: false };
    return { filled: true, dirty };
  },
});

def({
  name: 'move_layer',
  description: '平移像素 (dx, dy) 个文档像素。若当前有选区，只移动图层中选区内的部分（像 PS：选区内像素浮起移动，选区随之移动），否则移动整层。移出画布的像素被裁掉。',
  params: {
    dx: { type: 'number', description: '水平位移 px（正右负左）', required: true },
    dy: { type: 'number', description: '垂直位移 px（正下负上）', required: true },
    id: { type: 'string', description: '图层 id，默认激活图层' },
  },
  handler: ({ dx, dy, id }) => {
    const layer = editor.doc.layers.find(l => l.id === (id ?? editor.doc.activeLayerId));
    if (!layer) throw new Error('找不到图层');
    if (!layer.pixels) throw new Error('图层没有像素缓冲');
    if (layer.locked) throw new Error('图层已锁定');
    const mask = editor.selectionData;
    let dirty: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    editor.recordPixelEdit('移动', () => {
      if (mask) {
        dirty = moveSelectedPixels(layer.pixels!, editor.doc.width, editor.doc.height, mask, dx, dy);
      } else {
        dirty = shiftPixels(layer.pixels!, editor.doc.width, editor.doc.height, dx, dy);
      }
      if (dirty) bridge.uploadLayer(layer.id, layer.pixels!);
    }, layer);
    if (mask && dirty) editor.shiftSelection(dx, dy);
    if (!dirty) return { moved: false };
    return { moved: true, dx: Math.round(dx), dy: Math.round(dy), selection: !!mask };
  },
});

// ---- Selection -----------------------------------------------------------

// Shared 'mode' param for selection commands: how the new selection combines
// with the current one. Defaults to 'new' (replace) when omitted.
const SELECT_MODE_PARAM: CommandParam = {
  type: 'string', description: '与现有选区的运算：new 新建(默认) / add 加选 / subtract 减选 / intersect 交集',
  enum: ['new', 'add', 'subtract', 'intersect'],
};
function selOp(mode: unknown): SelectionOp {
  return (mode === 'add' || mode === 'subtract' || mode === 'intersect') ? mode : 'new';
}

def({
  name: 'select_rect',
  description: '创建一个矩形选区（文档坐标）。后续绘制/填充只作用于选区内。',
  params: {
    x: { type: 'number', description: '左上角 x', required: true },
    y: { type: 'number', description: '左上角 y', required: true },
    width: { type: 'number', description: '宽度 px', required: true },
    height: { type: 'number', description: '高度 px', required: true },
    feather: { type: 'number', description: '羽化半径 px，默认 0' },
    mode: SELECT_MODE_PARAM,
  },
  handler: ({ x, y, width, height, feather = 0, mode }) => {
    const mask = rasterizeRect(
      editor.doc.width, editor.doc.height,
      x, y, x + width, y + height, feather,
    );
    editor.applySelection(mask, selOp(mode));
    return { hasSelection: editor.hasSelection };
  },
});

def({
  name: 'select_ellipse',
  description: '创建一个椭圆选区，内切于给定包围盒（文档坐标）。',
  params: {
    x: { type: 'number', description: '包围盒左上角 x', required: true },
    y: { type: 'number', description: '包围盒左上角 y', required: true },
    width: { type: 'number', description: '包围盒宽度 px', required: true },
    height: { type: 'number', description: '包围盒高度 px', required: true },
    feather: { type: 'number', description: '羽化半径 px，默认 0' },
    mode: SELECT_MODE_PARAM,
  },
  handler: ({ x, y, width, height, feather = 0, mode }) => {
    const mask = rasterizeEllipse(
      editor.doc.width, editor.doc.height,
      x, y, x + width, y + height, feather,
    );
    editor.applySelection(mask, selOp(mode));
    return { hasSelection: editor.hasSelection };
  },
});

def({
  name: 'select_all',
  description: '全选整个文档。',
  params: {},
  handler: () => { editor.selectAll(); return { hasSelection: true }; },
});

def({
  name: 'deselect',
  description: '取消选区。',
  params: {},
  handler: () => { editor.clearSelection(); return { hasSelection: false }; },
});

def({
  name: 'invert_selection',
  description: '反选。若当前无选区则等同于全选。',
  params: {},
  handler: () => { editor.invertSelection(); return { hasSelection: editor.hasSelection }; },
});

def({
  name: 'delete_selection',
  description: '删除（清为透明）激活图层上选区内的像素；无选区则清空整个图层。可撤销。',
  params: {},
  handler: () => { editor.deleteSelection(); return { ok: true }; },
});

def({
  name: 'select_lasso',
  description: '套索：按给定点序列围出一个多边形选区（自动闭合首尾）。',
  params: {
    points: { type: 'object', description: '文档坐标点数组 [{x,y}, ...]，至少 3 个点', required: true },
    mode: SELECT_MODE_PARAM,
  },
  handler: ({ points, mode }) => {
    if (!Array.isArray(points) || points.length < 3)
      throw new Error('points 至少需要 3 个点');
    // Flatten [{x,y}, ...] to [x0,y0, x1,y1, ...] for rasterizePolygon.
    const flat: number[] = [];
    for (const p of points) { flat.push(p.x, p.y); }
    const mask = rasterizePolygon(editor.doc.width, editor.doc.height, flat);
    editor.applySelection(mask, selOp(mode));
    return { hasSelection: editor.hasSelection };
  },
});

def({
  name: 'select_wand',
  description: '魔棒：从指定点向外选中颜色相近的连通区域（受容差控制）。',
  params: {
    x: { type: 'number', description: '起始点文档坐标 x', required: true },
    y: { type: 'number', description: '起始点文档坐标 y', required: true },
    tolerance: { type: 'number', description: '颜色容差 0-255，默认 32' },
    contiguous: { type: 'boolean', description: '是否只选连通区域，默认 true；false 则选全图内颜色相近的所有像素' },
    mode: SELECT_MODE_PARAM,
  },
  handler: ({ x, y, tolerance = 32, contiguous = true, mode }) => {
    const layer = requireActiveLayer();
    const mask = magicWandSelect(
      layer.pixels!.data, editor.doc.width, editor.doc.height,
      x, y, Math.max(0, Math.min(255, tolerance)), !!contiguous,
    );
    editor.applySelection(mask, selOp(mode));
    return { hasSelection: editor.hasSelection };
  },
});

def({
  name: 'select_layer_pixels',
  description: '将某图层的像素范围载入为选区（像 PS 里 Ctrl+点击图层）：选区覆盖度取该图层的 alpha，半透明像素为部分选择。全透明图层则无选区。',
  params: {
    id: { type: 'string', description: '图层 id，默认激活图层' },
  },
  handler: ({ id }) => {
    editor.selectLayerPixels(id ?? editor.doc.activeLayerId ?? '');
    return { hasSelection: editor.hasSelection };
  },
});

// ---- History -------------------------------------------------------------

def({
  name: 'undo',
  description: '撤销上一步像素编辑（画笔/填充/油漆桶/移动）。',
  params: {},
  handler: () => {
    const ok = editor.history.canUndo;
    editor.undo();
    return { undone: ok, canUndo: editor.history.canUndo, canRedo: editor.history.canRedo };
  },
});

def({
  name: 'redo',
  description: '重做上一步被撤销的编辑。',
  params: {},
  handler: () => {
    const ok = editor.history.canRedo;
    editor.redo();
    return { redone: ok, canUndo: editor.history.canUndo, canRedo: editor.history.canRedo };
  },
});

// ---- Layers --------------------------------------------------------------

def({
  name: 'add_layer',
  description: '新建一个空图层并设为激活图层。',
  params: {
    name: { type: 'string', description: '图层名，可选' },
  },
  handler: ({ name }) => {
    const layer = createLayer(editor.doc.width, editor.doc.height, name);
    editor.doc.layers.push(layer);
    editor.doc.activeLayerId = layer.id;
    bridge.uploadLayer(layer.id, layer.pixels!);
    editor.notifyDocChanged();
    return { id: layer.id, name: layer.name };
  },
});

def({
  name: 'delete_layer',
  description: '删除指定图层（默认激活图层）。至少保留一层。',
  params: {
    id: { type: 'string', description: '图层 id，默认激活图层' },
  },
  handler: ({ id }) => {
    const targetId = id ?? editor.doc.activeLayerId;
    if (editor.doc.layers.length <= 1) throw new Error('至少保留一个图层');
    const idx = editor.doc.layers.findIndex(l => l.id === targetId);
    if (idx < 0) throw new Error(`找不到图层 ${targetId}`);
    editor.doc.layers.splice(idx, 1);
    bridge.removeLayer(targetId);
    if (editor.doc.activeLayerId === targetId)
      editor.doc.activeLayerId = editor.doc.layers.at(-1)?.id ?? null;
    editor.notifyDocChanged();
    return { deleted: targetId };
  },
});

def({
  name: 'set_active_layer',
  description: '设置激活图层。',
  params: {
    id: { type: 'string', description: '图层 id', required: true },
  },
  handler: ({ id }) => {
    if (!editor.doc.layers.some(l => l.id === id)) throw new Error(`找不到图层 ${id}`);
    editor.doc.activeLayerId = id;
    editor.notifyDocChanged();
    return { activeLayerId: id };
  },
});

def({
  name: 'set_layer_props',
  description: '设置图层属性：可见性、不透明度、锁定、名称、混合模式。',
  params: {
    id: { type: 'string', description: '图层 id，默认激活图层' },
    visible: { type: 'boolean', description: '可见性' },
    opacity: { type: 'number', description: '不透明度 0-1' },
    locked: { type: 'boolean', description: '锁定' },
    name: { type: 'string', description: '名称' },
    blendMode: { type: 'string', description: '混合模式',
      enum: BLEND_MODES.map(m => m.mode) },
  },
  handler: ({ id, visible, opacity, locked, name, blendMode }) => {
    const layer = editor.doc.layers.find(l => l.id === (id ?? editor.doc.activeLayerId));
    if (!layer) throw new Error('找不到图层');
    if (visible !== undefined) layer.visible = visible;
    if (opacity !== undefined) layer.opacity = Math.max(0, Math.min(1, opacity));
    if (locked !== undefined) layer.locked = locked;
    if (name !== undefined) layer.name = name;
    if (blendMode !== undefined) {
      if (!BLEND_MODES.some(m => m.mode === blendMode))
        throw new Error(`未知混合模式: ${blendMode}`);
      layer.blendMode = blendMode;
      editor.dirty = true;
      editor.notifyDocChanged();
    }
    return { id: layer.id, visible: layer.visible, opacity: layer.opacity,
             locked: layer.locked, name: layer.name, blendMode: layer.blendMode };
  },
});

def({
  name: 'duplicate_layer',
  description: '原地复制一个图层（副本置于原图层上方并设为激活）。保留不透明度/混合模式/图层样式。',
  params: {
    id: { type: 'string', description: '图层 id，默认激活图层' },
  },
  handler: ({ id }) => {
    const newId = editor.duplicateLayer(id ?? editor.doc.activeLayerId);
    if (!newId) throw new Error('找不到图层');
    return { id: newId };
  },
});

def({
  name: 'set_layer_style',
  description: '设置图层样式（投影/外发光/描边/颜色叠加）。传入的效果对象会合并进当前样式；未传的效果保持不变。传 style:null 清除全部样式。',
  params: {
    id: { type: 'string', description: '图层 id，默认激活图层' },
    dropShadow: { type: 'object', description: '投影 {enabled,color(hex),opacity 0-1,offsetX,offsetY,blur}' },
    outerGlow: { type: 'object', description: '外发光 {enabled,color,opacity,blur,spread 0-1}' },
    stroke: { type: 'object', description: '描边 {enabled,color,opacity,width,position:outer|inner|center}' },
    colorOverlay: { type: 'object', description: '颜色叠加 {enabled,color,opacity}' },
    clear: { type: 'boolean', description: '为 true 时清除全部样式' },
  },
  handler: ({ id, dropShadow, outerGlow, stroke, colorOverlay, clear }) => {
    const layer = editor.doc.layers.find(l => l.id === (id ?? editor.doc.activeLayerId));
    if (!layer) throw new Error('找不到图层');
    if (clear) { editor.setLayerStyle(layer.id, null); return { id: layer.id, style: null }; }
    const merged = { ...(layer.style ?? {}) } as Record<string, unknown>;
    if (dropShadow !== undefined) merged.dropShadow = { ...(layer.style?.dropShadow ?? {}), ...dropShadow };
    if (outerGlow !== undefined) merged.outerGlow = { ...(layer.style?.outerGlow ?? {}), ...outerGlow };
    if (stroke !== undefined) merged.stroke = { ...(layer.style?.stroke ?? {}), ...stroke };
    if (colorOverlay !== undefined) merged.colorOverlay = { ...(layer.style?.colorOverlay ?? {}), ...colorOverlay };
    editor.setLayerStyle(layer.id, merged as import('./document').LayerStyle);
    return { id: layer.id, style: layer.style };
  },
});

def({
  name: 'merge_down',
  description: '将激活图层向下合并到下方图层（下方图层须存在）。',
  params: {},
  handler: () => {
    editor.mergeDown();
    return { ok: true };
  },
});

def({
  name: 'merge_all',
  description: '将所有可见图层合并为一个图层。',
  params: {},
  handler: () => {
    editor.mergeAll();
    return { ok: true };
  },
});

// ---- View ----------------------------------------------------------------

def({
  name: 'set_view',
  description: '设置画布缩放和平移。',
  params: {
    zoom: { type: 'number', description: '缩放 0.1-32' },
    panX: { type: 'number', description: '水平平移 px' },
    panY: { type: 'number', description: '垂直平移 px' },
  },
  handler: ({ zoom, panX, panY }) => {
    if (zoom !== undefined) editor.setZoom(zoom);
    if (panX !== undefined) editor.panX = panX;
    if (panY !== undefined) editor.panY = panY;
    return { zoom: editor.zoom, panX: editor.panX, panY: editor.panY };
  },
});

def({
  name: 'rotate_document',
  description: '旋转整个文档（所有图层）。±90 会交换文档宽高。不可撤销，会清除选区。',
  params: {
    dir: { type: 'string', description: '方向', required: true, enum: ['cw', 'ccw', '180'] },
  },
  handler: ({ dir }) => editor.transformDocument(dir),
});

def({
  name: 'flip_document',
  description: '镜像整个文档（所有图层）。不可撤销，会清除选区。',
  params: {
    axis: { type: 'string', description: '轴', required: true, enum: ['h', 'v'] },
  },
  handler: ({ axis }) => editor.transformDocument(axis === 'v' ? 'flipV' : 'flipH'),
});

def({
  name: 'rotate_layer',
  description: '旋转激活图层。若有选区则只旋转选区内像素（绕选区中心）。文档尺寸不变（±90 居中裁切）。可撤销。',
  params: {
    dir: { type: 'string', description: '方向', required: true, enum: ['cw', 'ccw', '180'] },
  },
  handler: ({ dir }) => { editor.transformLayer(dir); return { ok: true }; },
});

def({
  name: 'flip_layer',
  description: '镜像激活图层。若有选区则只镜像选区内像素。可撤销。',
  params: {
    axis: { type: 'string', description: '轴', required: true, enum: ['h', 'v'] },
  },
  handler: ({ axis }) => { editor.transformLayer(axis === 'v' ? 'flipV' : 'flipH'); return { ok: true }; },
});

def({
  name: 'free_transform',
  description: '对激活图层（有选区则只对选区内像素）做自由变换：缩放/旋转/移动，可指定中心点。一步完成并烘焙，可撤销。',
  params: {
    scaleX: { type: 'number', description: '水平缩放倍数（1=不变）', required: false },
    scaleY: { type: 'number', description: '垂直缩放倍数（1=不变）', required: false },
    angle: { type: 'number', description: '旋转角度（度，顺时针）', required: false },
    tx: { type: 'number', description: '水平平移 px', required: false },
    ty: { type: 'number', description: '垂直平移 px', required: false },
    pivotX: { type: 'number', description: '旋转/缩放中心 x（默认内容中心）', required: false },
    pivotY: { type: 'number', description: '旋转/缩放中心 y（默认内容中心）', required: false },
  },
  handler: (args) => {
    const p: Record<string, number> = {};
    if (args.scaleX !== undefined) p.scaleX = args.scaleX;
    if (args.scaleY !== undefined) p.scaleY = args.scaleY;
    if (args.angle !== undefined) p.angle = args.angle * Math.PI / 180;
    if (args.tx !== undefined) p.tx = args.tx;
    if (args.ty !== undefined) p.ty = args.ty;
    if (args.pivotX !== undefined) p.pivotX = args.pivotX;
    if (args.pivotY !== undefined) p.pivotY = args.pivotY;
    const ok = editor.applyFreeTransform(p);
    return { ok };
  },
});

def({
  name: 'crop',
  description: '将整个文档裁剪到给定矩形（文档坐标）。所有图层随之裁剪，文档尺寸变为矩形大小。此操作不可撤销，会清除当前选区。',
  params: {
    x: { type: 'number', description: '裁剪矩形左上角 x', required: true },
    y: { type: 'number', description: '裁剪矩形左上角 y', required: true },
    width: { type: 'number', description: '裁剪宽度 px', required: true },
    height: { type: 'number', description: '裁剪高度 px', required: true },
  },
  handler: ({ x, y, width, height }) => {
    if (width < 1 || height < 1) throw new Error('裁剪尺寸必须为正');
    return editor.cropDocument(x, y, width, height);
  },
});

def({
  name: 'trim_to_content',
  description: '按内容裁切：将画布裁剪到所有可见图层非透明像素的最小外接矩形。整个画布透明时不操作。不可撤销，清除选区。',
  params: {},
  handler: () => {
    const r = editor.trimToContent();
    if (!r) throw new Error('画布没有可见像素，无法按内容裁切');
    return r;
  },
});

def({
  name: 'resize_canvas',
  description: '修改画布大小（不缩放像素，按锚点扩展透明区或裁切）。不可撤销，清除选区。',
  params: {
    width: { type: 'number', description: '新宽度 px', required: true },
    height: { type: 'number', description: '新高度 px', required: true },
    anchorCol: { type: 'number', description: '水平锚点 0/0.5/1，默认 0.5' },
    anchorRow: { type: 'number', description: '垂直锚点 0/0.5/1，默认 0.5' },
  },
  handler: ({ width, height, anchorCol = 0.5, anchorRow = 0.5 }) => {
    if (width < 1 || height < 1) throw new Error('尺寸必须为正');
    return editor.resizeCanvas(width, height, anchorCol, anchorRow);
  },
});

def({
  name: 'resize_image',
  description: '缩放整个图像（所有图层双线性重采样到新尺寸）。不可撤销，清除选区。',
  params: {
    width: { type: 'number', description: '新宽度 px', required: true },
    height: { type: 'number', description: '新高度 px', required: true },
  },
  handler: ({ width, height }) => {
    if (width < 1 || height < 1) throw new Error('尺寸必须为正');
    return editor.resizeImage(width, height);
  },
});

// ---- Adjustments (需求9) -------------------------------------------------
// Destructive, applied to the active layer, respecting the selection, undoable.

function recordAdjust(desc: string, apply: (img: ImageData, mask: Uint8Array | null) => void) {
  const layer = requireActiveLayer();
  editor.recordPixelEdit(desc, () => {
    apply(layer.pixels!, editor.selectionData);
    bridge.uploadLayer(layer.id, layer.pixels!);
  }, layer);
  return { ok: true };
}

def({
  name: 'adjust_brightness_contrast',
  description: '调整激活图层的亮度/对比度（尊重选区，可撤销）。',
  params: {
    brightness: { type: 'number', description: '亮度 -100..100', default: 0 },
    contrast: { type: 'number', description: '对比度 -100..100', default: 0 },
  },
  handler: ({ brightness = 0, contrast = 0 }) =>
    recordAdjust('亮度/对比度', (img, mask) => adj.brightnessContrast(img, brightness, contrast, mask)),
});

def({
  name: 'adjust_levels',
  description: '色阶调整（尊重选区，可撤销）。',
  params: {
    inBlack: { type: 'number', description: '输入黑点 0..254', default: 0 },
    inWhite: { type: 'number', description: '输入白点 1..255', default: 255 },
    gamma: { type: 'number', description: '灰度 0.1..9.99', default: 1 },
    outBlack: { type: 'number', description: '输出黑点 0..255', default: 0 },
    outWhite: { type: 'number', description: '输出白点 0..255', default: 255 },
  },
  handler: ({ inBlack = 0, inWhite = 255, gamma = 1, outBlack = 0, outWhite = 255 }) =>
    recordAdjust('色阶', (img, mask) => adj.levels(img, inBlack, inWhite, gamma, outBlack, outWhite, mask)),
});

def({
  name: 'adjust_exposure',
  description: '曝光度调整，单位档（尊重选区，可撤销）。',
  params: { stops: { type: 'number', description: '曝光档 -5..5', default: 0 } },
  handler: ({ stops = 0 }) => recordAdjust('曝光度', (img, mask) => adj.exposure(img, stops, mask)),
});

def({
  name: 'adjust_saturation',
  description: '饱和度调整（尊重选区，可撤销）。',
  params: { amount: { type: 'number', description: '饱和度 -100..100', default: 0 } },
  handler: ({ amount = 0 }) => recordAdjust('饱和度', (img, mask) => adj.saturation(img, amount, mask)),
});

def({
  name: 'adjust_color_balance',
  description: '色彩平衡：红/绿/蓝偏移（尊重选区，可撤销）。',
  params: {
    r: { type: 'number', description: '红 -100..100', default: 0 },
    g: { type: 'number', description: '绿 -100..100', default: 0 },
    b: { type: 'number', description: '蓝 -100..100', default: 0 },
  },
  handler: ({ r = 0, g = 0, b = 0 }) =>
    recordAdjust('色彩平衡', (img, mask) => adj.colorBalance(img, r, g, b, mask)),
});

def({
  name: 'adjust_black_white',
  description: '将激活图层转为黑白灰度（尊重选区，可撤销）。',
  params: {},
  handler: () => recordAdjust('黑白', (img, mask) => adj.blackWhite(img, mask)),
});

def({
  name: 'adjust_invert',
  description: '反相激活图层颜色（尊重选区，可撤销）。',
  params: {},
  handler: () => recordAdjust('反相', (img, mask) => adj.invert(img, mask)),
});

def({
  name: 'adjust_threshold',
  description: '阈值：按亮度二值化为黑白（尊重选区，可撤销）。',
  params: { level: { type: 'number', description: '阈值 1..255', default: 128 } },
  handler: ({ level = 128 }) => recordAdjust('阈值', (img, mask) => adj.threshold(img, level, mask)),
});

def({
  name: 'text_begin',
  description: '在指定文档坐标创建文本输入框，切换到文本工具并聚焦。w/h 为 0 则创建单行模式。',
  params: {
    x: { type: 'number', description: '左上角 x', required: true },
    y: { type: 'number', description: '左上角 y', required: true },
    w: { type: 'number', description: '框宽 px（0=单行）', default: 0 },
    h: { type: 'number', description: '框高 px（0=单行）', default: 0 },
  },
  handler: ({ x, y, w = 0, h = 0 }) => {
    if (!editor.beginTextFn) throw new Error('text hook not ready');
    editor.beginTextFn(x, y, w, h);
    return { x, y, w, h };
  },
});

def({
  name: 'text_set',
  description: '设置当前文本框的内容（支持 \\n 换行）。需先调用 text_begin。',
  params: {
    value: { type: 'string', description: '文本内容', required: true },
  },
  handler: ({ value }) => {
    if (!editor.setTextValueFn) throw new Error('text hook not ready');
    editor.setTextValueFn(value);
    return { value };
  },
});

def({
  name: 'text_confirm',
  description: '确认文本：若在输入阶段则先提交为 float，再落层。若已是 float 则直接落层。',
  params: {},
  handler: () => {
    const fn = editor.confirmTextFloatFn;
    if (!fn) throw new Error('没有待确认的文本');
    fn();
    return { confirmed: true };
  },
});

def({
  name: 'text_cancel',
  description: '取消当前文本输入或 float，不落层。',
  params: {},
  handler: () => {
    if (editor.cancelTextFloatFn) { editor.cancelTextFloatFn(); return { cancelled: 'float' }; }
    return { cancelled: 'none' };
  },
});

def({
  name: 'text_state',
  description: '返回当前文本工具状态：是否有输入框、是否有 float。',
  params: {},
  handler: () => {
    if (!editor.getTextStateFn) return { entry: null, hasFloat: false };
    return editor.getTextStateFn();
  },
});

// ---- File I/O (via Rust) -------------------------------------------------

def({
  name: 'open_image',
  description: '打开一个图片文件（PNG/JPEG/WebP）作为新图层加入当前文档。若图片比文档大，文档会自动扩展。',
  params: {
    path: { type: 'string', description: '图片文件的绝对路径', required: true },
  },
  handler: async ({ path }) => {
    const id = await openImageAsLayer(path);
    return { layerId: id };
  },
});

def({
  name: 'open_image_as_document',
  description: '打开一个图片作为全新文档，替换当前文档（不叠加图层）。文档尺寸=图片尺寸。',
  params: {
    path: { type: 'string', description: '图片文件的绝对路径', required: true },
  },
  handler: async ({ path }) => {
    await openImageAsDocument(path);
    return { ok: true, width: editor.doc.width, height: editor.doc.height };
  },
});

def({
  name: 'save_capix',
  description: '将当前文档（含所有图层）保存为原生 .capix 文件（zip + 每层 PNG）。',
  params: {
    path: { type: 'string', description: '保存的绝对路径（.capix）', required: true },
  },
  handler: async ({ path }) => {
    await saveCapix(path);
    return { saved: path };
  },
});

def({
  name: 'open_capix',
  description: '打开一个 .capix 文件，替换当前文档（恢复完整图层栈）。',
  params: {
    path: { type: 'string', description: '.capix 文件的绝对路径', required: true },
  },
  handler: async ({ path }) => {
    await openCapix(path);
    return { ok: true, layers: editor.doc.layers.length };
  },
});

def({
  name: 'export_image',
  description: '将当前所有可见图层合成后导出为图片文件（PNG/JPEG/WebP，由扩展名决定）。',
  params: {
    path: { type: 'string', description: '保存的绝对路径', required: true },
  },
  handler: async ({ path }) => {
    await exportImage(path);
    return { saved: path };
  },
});

def({
  name: 'new_document',
  description: '新建文档，替换当前文档。背景图层填充白色。',
  params: {
    width:  { type: 'number', description: '文档宽度 px', required: true },
    height: { type: 'number', description: '文档高度 px', required: true },
  },
  handler: ({ width, height }) => {
    const w = Math.max(1, parseInt(String(width), 10));
    const h = Math.max(1, parseInt(String(height), 10));
    if (isNaN(w) || isNaN(h)) throw new Error('width/height 必须是正整数');
    const doc = createDocument(w, h);
    editor.replaceDocument(doc);
    return { width: w, height: h };
  },
});

def({
  name: 'get_perf_log',
  description: '读取性能计时日志（画笔 stamp/composite/upload 耗时）。',
  params: {},
  handler: () => ({ entries: getPerfLog() }),
});

def({
  name: 'clear_perf_log',
  description: '清空性能计时日志。',
  params: {},
  handler: () => { clearPerfLog(); return {}; },
});

// ---- Dispatch ------------------------------------------------------------

export interface CommandResult {
  ok: boolean;
  result?: unknown;
  error?: string;
}

export async function runCommand(name: string, args: Record<string, any> = {}): Promise<CommandResult> {
  const cmd = registry.get(name);
  if (!cmd) return { ok: false, error: `未知命令: ${name}` };
  try {
    const result = await cmd.handler(args ?? {});
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function listCommandNames(): string[] {
  return [...registry.keys()];
}

// The full command catalog (name + description + param schema) for the UI's
// command reference page and console autocompletion. Same data the AI gets
// from the `list_commands` command.
export interface CommandInfo {
  name: string;
  description: string;
  params: Record<string, CommandParam>;
}

export function getCommands(): CommandInfo[] {
  return [...registry.values()].map(c => ({
    name: c.name,
    description: c.description,
    params: c.params,
  }));
}
