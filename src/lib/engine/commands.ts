import { editor } from '../stores/editor.svelte';
import { bridge } from '../bridge';
import { createLayer } from './document';
import { StrokeSession, hexToRgb } from './stroke';
import { openImageAsLayer, exportImage } from '../file-service';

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
             'brush', 'eraser', 'bucket', 'text', 'zoom'] },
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
  description: '在激活图层上绘制一条画笔笔迹，沿给定点序列连成线。使用当前前景色，除非传入 color。',
  params: {
    points: { type: 'object', description: '文档坐标点数组 [{x,y}, ...]', required: true },
    size: { type: 'number', description: '直径 px，默认用当前画笔' },
    hardness: { type: 'number', description: '硬度 0-100，默认用当前画笔' },
    color: { type: 'string', description: '十六进制颜色，默认前景色' },
  },
  handler: ({ points, size, hardness, color }) => {
    const layer = requireActiveLayer();
    if (!Array.isArray(points) || points.length === 0)
      throw new Error('points 必须是非空数组');
    const stroke = new StrokeSession(
      layer.pixels!, editor.doc.width, editor.doc.height,
      {
        size: size ?? editor.brushSize,
        hardness: hardness ?? editor.brushHardness,
        color: hexToRgb(color ?? editor.foregroundColor),
      },
    );
    stroke.begin(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) stroke.to(points[i].x, points[i].y);
    bridge.uploadLayer(layer.id, layer.pixels!);
    return { drawn: points.length };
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
    const { r, g, b } = hexToRgb(color);
    const data = layer.pixels!.data;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = alpha;
    }
    bridge.uploadLayer(layer.id, layer.pixels!);
    return { filled: layer.id };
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
    return { activeLayerId: id };
  },
});

def({
  name: 'set_layer_props',
  description: '设置图层属性：可见性、不透明度、锁定、名称。',
  params: {
    id: { type: 'string', description: '图层 id，默认激活图层' },
    visible: { type: 'boolean', description: '可见性' },
    opacity: { type: 'number', description: '不透明度 0-1' },
    locked: { type: 'boolean', description: '锁定' },
    name: { type: 'string', description: '名称' },
  },
  handler: ({ id, visible, opacity, locked, name }) => {
    const layer = editor.doc.layers.find(l => l.id === (id ?? editor.doc.activeLayerId));
    if (!layer) throw new Error('找不到图层');
    if (visible !== undefined) layer.visible = visible;
    if (opacity !== undefined) layer.opacity = Math.max(0, Math.min(1, opacity));
    if (locked !== undefined) layer.locked = locked;
    if (name !== undefined) layer.name = name;
    return { id: layer.id, visible: layer.visible, opacity: layer.opacity,
             locked: layer.locked, name: layer.name };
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
