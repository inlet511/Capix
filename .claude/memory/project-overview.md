---
name: project-overview
description: Capix 项目总览 —— 目标、技术栈、开发阶段与当前进度
metadata:
  type: project
---

Capix 是一个开源的简易版 Photoshop，目标是操作贴近 PS、编辑高效不卡顿，只做基础功能（用户不喜欢 GIMP 的操作和界面）。用户要求不用 Python 这类效率低的语言。

**技术栈**：Tauri 2（桌面壳）+ Svelte 5 runes（UI）+ Vite 6（构建）+ WebGL2（GPU 图层合成）+ Rust（image crate 编解码、CPU 滤镜、文件 I/O）。包管理用 pnpm。cargo 在 `~/.cargo/bin`，shell 里需 `export PATH="$HOME/.cargo/bin:$PATH"`。

**不卡顿的三个关键**：GPU 合成（着色器）、tile/脏矩形按需重绘、重活离主线程。绘制在线性光空间合成（见 `src/lib/engine/color.ts`），避免软笔刷边缘发黑。

**已完成**：项目骨架、WebGL2 渲染引擎、图层系统、PS 风格暗色 UI（菜单栏/工具栏/选项栏/图层面板/状态栏）、抗锯齿画笔（直径+硬度可调、脏矩形优化、StrokeSession 共享引擎）、撤销/重做框架、文件打开（作为新图层）/导出（合成图）、AI 控制接口（HTTP + MCP 适配层，见 [[ai-control-api]]）。

**下一步计划**：选区工具（矩形/椭圆选框、羽化、反选、绘制限制在选区内）。之后 P1：自由变换、裁剪、调整（亮度/对比度/色阶）；P2：蒙版、混合模式、滤镜、文字。

**GitHub**：git@github.com:inlet511/Capix.git。本地目录仍是 `C:\Dev\SimplePS`（未改）。开发验证流程见 [[no-hmr-use-rebuild]]。
