---
name: tool-wiring
description: Capix 工具从"工具栏图标"到"画布可用"要接的三处线，别只加图标
metadata:
  type: project
---

Toolbar.svelte 的工具列表和 commands.ts 里 set_tool 的 enum 只是"声明工具存在"，并不代表工具能用。一个工具真正可用要接三处：

1. **命令**：commands.ts 里注册该工具对应的操作命令（如油漆桶的 `bucket_fill`、选框的 `select_rect`），UI 和 AI 共用。
2. **画布输入**：Canvas.svelte 的 `handlePointerDown/Move/Up` 里按 `editor.activeTool` 分支处理鼠标事件——这是最容易漏的一环。只加图标不加这里，点了没反应。
3. **选项栏**：OptionsBar.svelte 里为该工具加参数 UI（容差/羽化/形状等），state 存在 editor store。

**踩过的坑**：油漆桶(bucket)一开始只有 Toolbar 图标 + set_tool enum，Canvas 里完全没有 `bucket` 分支，用户选了选区点油漆桶毫无反应。补上 `engine/fill.ts`（扫描线洪水填充，带容差 + 选区裁剪）+ `bucket_fill` 命令 + Canvas pointerdown 分支 + OptionsBar 容差滑块才通。

**所有工具栏工具现已全部接线可用**：brush(画笔)、bucket(油漆桶)、marquee(选框)、move(移动)、eraser(橡皮擦)、eyedropper(吸管)、zoom(缩放)、lasso(套索)、wand(魔棒)、crop(裁剪)、text(文字)。用户报"某工具没反应"时先查 Canvas.svelte 有没有对应分支。

**文字(text)的实现**（栅格化，非可编辑文字图层——用户选的方案）：`engine/text.ts` 的 `rasterizeText({text,font,size,color})` 用 OffscreenCanvas 2D `fillText` 渲染成紧尺寸 ImageData（支持 \n 多行、AA），`blitText()` 直式 source-over 合进图层缓冲。命令 `draw_text {x,y,text,size?,font?,color?}` 走 recordPixelEdit 可撤销。Canvas text 工具：点击弹出浮动 `<textarea>`（定位在文档点转屏幕，字号按 zoom 缩放显示），回车确认→栅格化写入、Shift+回车换行、Esc 取消、失焦也提交。选项栏选字体（Sans/Serif/Mono/雅黑/宋体）+ 字号，文字色 = 前景色。文字落地即普通像素，可移动/擦除但不能再改内容（要改就撤销重打）。

**裁剪(crop)的实现**：`engine/transform.ts` 的 `cropPixels(pixels,srcW,srcH,x,y,w,h)` 返回新尺寸 ImageData（越界区透明）。store 的 `cropDocument(x,y,w,h)` 是唯一入口：裁剪每个图层缓冲 → 改 doc.width/height → 清选区（遮罩尺寸变了）→ `bridge.resize()` + 重传所有纹理 → resetView。命令 `crop {x,y,width,height}`；Canvas crop 工具拖矩形、overlay 用 evenodd 填充压暗框外区域预览、松手应用（拖太小忽略）。**不可撤销**（结构性操作，改文档尺寸，不走像素快照那套），和 add/delete layer 同类——见 [[undo-history]]。

**这批工具的实现**（都复用现有引擎，没引入新范式）：
- **eraser(橡皮擦)**：StrokeSession 加 `erase` 选项，composite 时保留 snapshot 颜色、把 alpha 乘 (1-cov)，复用画笔全部抗锯齿/间距/脏矩形机制。Canvas 里 eraser 与 brush 共用分支，传 `erase: activeTool==='eraser'`。命令 `brush_stroke` 加 `erase` 参数。
- **eyedropper(吸管)**：读激活图层 (x,y) 像素 → 设前景色。命令 `pick_color {x,y}`，Canvas 分支同逻辑内联。
- **zoom(缩放)**：Canvas `zoomAtScreenPoint(sx,sy,factor)`，点击放大 1.5×、Alt 点击缩小，调 pan 补偿让点击点屏幕位置不变。无命令（纯视图）。
- **lasso(套索)**：`selection.ts` 的 `rasterizePolygon(w,h,flatPts)` 偶奇规则扫描线填充多边形。Canvas 拖拽收集 flat [x,y,...] 路径、overlay 画预览折线、松手光栅化成选区。命令 `select_lasso {points:[{x,y}]}`。
- **wand(魔棒)**：`selection.ts` 的 `magicWandSelect(pixels,w,h,x,y,tol,contiguous)`，复用油漆桶的平方 RGBA 距离 + 扫描线洪水，但写覆盖度到 mask。contiguous=false 时扫全图选相近色。命令 `select_wand {x,y,tolerance,contiguous}`，选项栏加 `wandTolerance` 容差滑块。

**移动工具(move)的实现**：分两种情形，都靠 renderer 顶点着色器的 `u_layerOffset` uniform 做拖拽期 GPU 偏移（editor store 的 `moveOffsetX/Y`），只平移四边形不拷贝缓冲，拖起来丝滑。

- **无选区 → 整层移动**：松手时用 `engine/transform.ts` 的 `shiftPixels()` 把偏移烘焙进图层满文档像素缓冲，移出画布裁掉、空出填透明。
- **有选区 → 浮动选区移动（像 PS）**：拖拽首次真正位移时（延迟到第一次 move，避免单纯点击扰动羽化像素）用 `liftSelection()` 把选中像素�/起进一个满文档浮动 ImageData（羽化边缘按覆盖度拆 alpha），原图层对应区挖空（透明）；浮层作为临时 `__move_float__` 图层跟着 `u_layerOffset` 走。松手时 `pasteFloat()` 把浮层按 dx/dy 直式 source-over 合成回图层，并 `editor.shiftSelection(dx,dy)` 让蚂蚁线跟着像素走。命令路径用 `moveSelectedPixels()`（= lift+paste 一步）。

命令 `move_layer {dx,dy,id?}`：有选区自动走选区移动 + shift 选区，返回 `selection:true/false`。**为什么烘焙而不给图层永久坐标**：画笔/油漆桶/选区遮罩全都假设"文档坐标=缓冲坐标"，图层永久带偏移会让三者全要改坐标转换、选区遮罩还会错位——大重构。烘焙后缓冲重新对齐文档坐标，其余工具零改动。代价：移出画布的像素找不回。

**画布边缘显示**：renderer 有第二个着色器 `CHECKER_FRAG_SRC`，render() 第一趟在文档矩形内画屏幕固定 8px 棋盘格（透明区显示为棋盘，像 PS），文档外保持深灰画板色；Canvas 的 2D overlay 再画 1px 文档边框线。**关键**：棋盘只在 GPU 显示层，导出走 `file-service.ts` 的 `compositeAllLayers()` 合成像素缓冲，棋盘不会漏进导出图（已验证：移走的洞在导出 PNG 里是纯透明 (0,0,0,0) 不是棋盘灰）。

相关：选区遮罩机制见 [[project-overview]]，填充/绘制都尊重 `editor.selectionData`。

## 2026-07 大批扩展（问题.md 10 项需求，全部完成）

**结构性变更公共尾巴**：`editor.rebuildAfterStructuralChange(oldLayerIds)` = `bridge.resize` → 移除不再存在的旧纹理 → 重传所有图层 → `resetView` + 置脏。`cropDocument`/画布大小/图像大小/整体旋转/`replaceDocument` 全走它。改文档尺寸类操作一律不进撤销栈（同 crop）。

**共享数值控件**：`src/lib/ui/NumberField.svelte`（滚轮调节 Shift×10、标签拖动刮擦、方向键、可选滑块、min/max/step 钳制）。OptionsBar 全部数值输入 + 各对话框都用它。

**快捷键系统（需求1）**：`src/lib/engine/keybindings.ts` 定义可绑定 `ACTIONS`（工具切换 + 撤销/重做/选区/控制台）、默认 PS 键位、`eventToCombo`/`comboLabel`。`editor.keybindings`（actionId→combo）存 localStorage。App.svelte `handleKeydown` 查 combo→action 反查表（不再硬编码）。`KeybindingsDialog.svelte` 按键捕获录入 + 冲突检测。文字 float 的 Enter/Esc、颜色键 X/D 不走可绑定表（App 里直接处理）。

**Crop 改造（需求2）**：拖框后进入待确认态 `cropRect`（不立即裁剪），8 手柄 + move 区（DOM 元素，pointer capture）可拖调整，overlay 画三分线/压暗，Enter 确认 Esc 取消（走 `editor.hasCropPending`/`confirmCropFn`/`cancelCropFn` 钩子，仿文字 float）。OptionsBar 显示新尺寸 + 按钮。

**打开=替换文档 + .capix（需求3）**：`editor.replaceDocument(newDoc)` 是"换文档"唯一入口（清历史/选区/脏标记 + 结构性尾巴）。菜单"打开图片"→`openImageAsDocument`（新建单图层文档替换，脏时先 `guardUnsaved` 弹窗），**AI 命令 `open_image` 仍是叠加语义**（另有 `open_image_as_document` 命令替换）。`.capix` = zip（`manifest.json` + `layers/<id>.png` 每层文档尺寸 PNG），Rust `commands/capix_io.rs` 的 `save_capix`/`load_capix`（zip crate + image crate）。**坑**：`CapixLayer.pixels` 不能加 `#[serde(skip)]`（会让入参 pixels 变空 0 字节导致 from_raw 失败）——manifest 用独立 `ManifestLayer` 结构体不含 pixels。前端 `capix-service.ts`。脏标记 `editor.dirty`（commitPixelEdit + 结构性操作置真，replace/保存置假）。命令：`save_capix`/`open_capix`/`open_image_as_document`。注意 blendMode 忠实存取但渲染器只做 normal 合成。

**笔刷头/间距/预览（需求4）+ 像素铅笔（需求6）**：`StrokeOptions` 加 `brushType:'round'|'square'`、`spacing`（直径比例，0=自动）、`pencil`（cov 按 0.5 阈值量化为 0/255，无 AA，间距收紧）。`stampDab` 按 brushType 分派（方形用 Chebyshev 距离）。**铅笔复用 StrokeSession 不新建引擎**：`pencil` 工具 id（Toolbar + set_tool enum + Canvas 复用 brush 分支传 pencil:true，hardness 强制 100）。笔头形状用 `editor.pencilShape`。形状预览：Canvas `cursorDoc` 状态 + drawOverlay 画圆/方轮廓（黑底白线双描边），画布 `cursor:none`。`brush_stroke` 命令加 brushType/spacing/pencil 参数。

**旋转/镜像（需求5）**：`transform.ts` 加 `rotate90/180/flipH/flipV/applyPixelTransform` + 选区版 `transformSelectedPixels`（lift→绕 bbox 中心重排→贴回）+ `transformMask` + 图层居中版 `transformLayerCentered`（±90 结果居中塞回文档尺寸缓冲，保持不变量）。`editor.transformDocument`（整体，结构性，±90 换宽高）/`transformLayer`（图层，有选区则只转选区内，可撤销，仿 move_layer 分派）。命令 `rotate_document`/`flip_document`/`rotate_layer`/`flip_layer`。菜单"图像"/"图层"。

**画布/图像大小（需求8）**：`cropDocument` 主体抽成 `resizeCanvasTo(cx,cy,cw,ch)`（复用 `cropPixels`，支持负偏移/更大尺寸→透明）。`editor.resizeCanvas(w,h,anchorCol,anchorRow)` 九宫格锚点（`cx=-dw*col`）；`editor.resizeImage` 用 `transform.ts` 的 `resamplePixels`（双线性，**预乘 alpha 插值再反预乘**避免透明边发黑）。`CanvasSizeDialog`/`ImageSizeDialog`（约束比例）。命令 `resize_canvas`/`resize_image`。

**图像调整（需求9，破坏性）**：`src/lib/engine/adjustments.ts` 纯函数 `(img,params,mask?)=>void`，sRGB 空间（曝光走线性），尊重 mask（`mix(orig,adj,cov)`）。LUT 类共用 `applyLUT`：亮度对比度/色阶/曲线/曝光/反相/阈值；RGB 耦合：饱和度/色彩平衡/黑白。`splineToLUT`（Fritsch-Carlson 单调三次样条，给曲线编辑器）、`luminanceHistogram`。**预览机制**：`editor.beginAdjustment`（快照）→`previewAdjustment(fn)`（从快照还原→重算→上传，rAF 合并）→`commitAdjustment`（进撤销）/`cancelAdjustment`（还原）。UI：`ui/adjustments/AdjustmentDialog.svelte`（按 kind 分派）+ `CurveEditor.svelte`（SVG 控制点，双击删点）+ `Histogram.svelte`。菜单"调整"。命令 `adjust_*`（曲线只在 UI，因 LUT 在 UI 构建）。`editor.dialog` 状态驱动 App 渲染对话框（`adjust:<kind>`）。

**色板/拾色器/前景背景色（需求10，参照 SAI）**：`editor.swatches`（localStorage）+ `swapColors`(X)/`resetColors`(D)。Toolbar 底部改 SAI 风格：前景/背景叠放 swatch + ⇄/◐ 小按钮。`ColorPanel.svelte`（HSV 方形 + 色相条自绘 + 十六进制 + 色板格子，左键取色右键删）走 `Panel` 停靠/浮动。`editor.colorPanelOpen`，菜单"视图>颜色面板"。

**命令总数 47**（含 open_image_as_document/save_capix/open_capix）。全部端到端 HTTP 验证通过（旋转换宽高、画布/图像大小、各调整、铅笔、.capix 无损往返）。所有可绑定工具快捷键见 keybindings.ts 默认值（画笔 B、铅笔 N、其余同 PS）。

## 2026-07 面板自由布局系统（重构）

**动机**：原来颜色/图层/控制台三个面板各有独立、写死的状态（`layerPanelWidth`/`colorPanelFloat`/`consoleHeight`…），停靠位置硬编码在 App，不能自由组合/移动/保存。用户要自由布局。

**统一模型**（`src/lib/engine/layout.ts`）：`LayoutState = { panels: Record<id, {id,zone,order,float}>, leftWidth, rightWidth, bottomHeight }`。`DockZone='left'|'right'|'bottom'|'floating'|'hidden'`。`PANEL_IDS=['color','layers','console']`、`PANEL_TITLES`、`defaultLayout()`、`mergeLayout(saved)`（合并默认，兼容新增面板）。

**editor 状态与方法**：`editor.layout=$state<LayoutState>`。`panelsInZone(zone)`（按 order 排序返回 id）、`movePanel(id,zone,order?)`（重排 order）、`setPanelFloat(id)`/`setPanelFloatRect`、`hidePanel`、`togglePanel(id,defaultZone)`、`isPanelVisible`、`setZoneSize`、`resetLayout`、`loadLayout`/`saveLayout`（localStorage `capix.layout`，仿 loadKeybindings）。**删除了**旧的 `layerPanelWidth/colorPanelFloat/consoleHeight/colorPanelOpen/toggleXxxFloat`。`consoleOpen` 改成 getter（=`isPanelVisible('console')`），`toggleConsole`=`togglePanel('console','bottom')`。

**组件**：
- `Panel.svelte` 改造：不再有 `dockEdge`/`dockedSize`/`onToggleFloat` props，改为 `{id,title,zone,onDockDragStart/Move/End}`。docked 时 `flex:1` 填充所在区；floating 时读写 `editor.layout.panels[id].float`。标题栏 pointerdown：floating→移动窗口，docked→发起 dock 拖拽（上报指针给 App）。⧉ 浮动/停靠切换、✕ 隐藏。
- `DockZone.svelte`（新）：props `{zone, panel: Snippet<[id]>}`。渲染该区 `panelsInZone` 的面板（纵向 flex 叠放），内边缘 resize 手柄调区尺寸，空区不渲染。
- `App.svelte`：`{#snippet panelFrame(id)}` 按 id 分发 ColorPanel/LayerPanel/CommandConsole 到 `<Panel>`。main-area 结构 `[左DockZone][Toolbar][canvas][右DockZone]`，下方 `[底DockZone]` 跨行。浮动面板 `{#each panelsInZone('floating')}` 在 flex 外渲染。**拖放高亮**：`dragPanelId`/`dropTarget` 状态 + `hitZone(x,y)`（左右各 18%、底 22%、其余=浮动）；拖拽期显示 `.dock-overlay` 三个 `.drop-zone` 高亮，松手 `movePanel` 或 `setPanelFloat`。挂载 `editor.loadLayout()`。
- `MenuBar` 视图菜单：颜色/图层/控制台显隐（`togglePanel`）+ 重置面板布局（`resetLayout`）。

**注意**：布局纯 UI 交互（拖拽 + localStorage），无 HTTP 命令，需实机鼠标验证。Canvas viewport 靠 getBoundingClientRect 自动适应区域增减，无需改。
