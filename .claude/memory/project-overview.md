---
name: project-overview
description: Capix 项目总览 —— 目标、技术栈、开发阶段与当前进度
metadata:
  type: project
---

Capix 是一个开源的简易版 Photoshop，目标是操作贴近 PS、编辑高效不卡顿，只做基础功能（用户不喜欢 GIMP 的操作和界面）。用户要求不用 Python 这类效率低的语言。

**技术栈**：Tauri 2（桌面壳）+ Svelte 5 runes（UI）+ Vite 6（构建）+ WebGL2（GPU 图层合成）+ Rust（image crate 编解码、CPU 滤镜、文件 I/O）。包管理用 pnpm。cargo 在 `~/.cargo/bin`，shell 里需 `export PATH="$HOME/.cargo/bin:$PATH"`。

**不卡顿的三个关键**：GPU 合成（着色器）、tile/脏矩形按需重绘、重活离主线程。绘制在线性光空间合成（见 `src/lib/engine/color.ts`），避免软笔刷边缘发黑。

**已完成**：项目骨架、WebGL2 渲染引擎、图层系统、PS 风格暗色 UI（菜单栏/工具栏/选项栏/图层面板/状态栏）、抗锯齿画笔（直径+硬度可调、脏矩形优化、StrokeSession 共享引擎）、文件打开（作为新图层）/导出（合成图）、AI 控制接口（HTTP + MCP 适配层，见 [[ai-control-api]]）、**选区工具**（矩形/椭圆选框、羽化、全选/反选/取消、绘制与填充限制在选区内）、油漆桶（相似颜色/覆盖填充）、移动工具（整层 + 选区浮动移动，像 PS）、命令控制台 + 命令参考页、画布棋盘格背景、**撤销/重做**（所有像素编辑统一走差异区域快照，见 [[undo-history]]）。工具接线状态见 [[tool-wiring]]。

**选区架构**：`src/lib/engine/selection.ts` 统一用一张覆盖全文档的 8-bit 遮罩（Uint8Array，0-255 覆盖度）表达所有选区，形状/羽化/反选全归约为逐像素覆盖度。绘制时画笔覆盖率 × mask[i]/255，自然实现限制在选区内 + 羽化过渡。mask 存在 editor store 里但脱离响应式图（大 buffer），靠 `selectionVersion` 计数器驱动 UI 与蚂蚁线叠加层刷新。蚂蚁线：`boundarySegments()` 提取边界并合并共线段（矩形只剩 4 段），Canvas 上叠一张 2D canvas 画动画虚线。

**下一步计划**：P1：自由变换、裁剪、调整（亮度/对比度/色阶）；P2：蒙版、混合模式、滤镜、文字。

**GitHub**：git@github.com:inlet511/Capix.git。本地目录现为 `C:\Dev\Capix`（曾是 `C:\Dev\SimplePS`，改名后需清 Tauri build 缓存，见 [[build-gotchas]]）。开发验证流程见 [[no-hmr-use-rebuild]]。
