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
