---
name: brush-dynamics
description: 笔刷动态/抖动引擎 —— 逐 dab 合成的覆盖累积模型，及为何不能用 max/快照
metadata:
  type: project
---

画笔在 `engine/stroke.ts` 的 `StrokeSession` 里支持动态/抖动（2026-07 加）。参数见 `StrokeOptions`：
- `positionJitter` —— **绝对像素半径 R**（不是比例），每 dab 在半径 R 内随机偏移。
- `angleJitter` 0..1 —— 笔头随机旋转，仅方形/图章可见（圆形旋转对称）。
- `hueJitter/saturationJitter/brightnessJitter` 0..1 —— 基于**前景色**在 HSV 三通道独立抖动（复用 `engine/color.ts` 的 `rgbToHsv/hsvToRgb`）。不是「前景↔背景混合」。
- `opacityJitter` 0..1 —— 每 dab 随机降透明度。

**两条合成路径**（关键设计）：
- **快路径**（无颜色/透明抖动）：所有 dab 覆盖度 max 合并进 `strokeBuf`，最后单色一次性线性光合成。性能好，普通笔触走这条，未动过。
- **逐 dab 路径**（`perDab`：任一 HSV 抖动或透明抖动 >0 时启用）：每 dab 要用不同颜色/alpha，无法在单一覆盖缓冲里表达，改为每 dab 立即合成。

**逐 dab 合成必须用「覆盖累积」而非「max/快照」**（`compositeDabPixel`）：
- 曾经的做法——每 dab 独立合成到 **pre-stroke 快照**、用 `max(prevAlpha, dabAlpha)` 防叠加——会在两个软 dab 中心**之间**留下 alpha **凹谷**（取 max 而非合并两条部分覆盖的边），底色透出成**白色接触线/缝隙**。软笔刷尤其明显。
- 正确模型：每 dab 覆盖度按 `newCov = prevCov + c*(1-prevCov)`（即 `1-∏(1-c)`）**累积**进 `strokeAlpha`，在笔触 opacity 处**封顶**；dab 颜色 source-over 合成到**实时像素**（不是快照），使抖动色在接缝处融合。累积可交换 → dab 顺序无关，无伪影。
- 擦除同理：累积擦除覆盖，按累积值降**快照** alpha（单笔擦除相对起点，不复利叠加）。

**术语（UI 用词，勿混）**：
- 「笔形」= 笔头形状（圆/方/自定义图章），选择器 `BrushHeadPicker.svelte`。代码标识仍用 brushHead/brushType/`list_brush_heads`，只 UI 文案叫「笔形」。
- 「笔触」= 动态预设（`BrushPreset`，存 size/hardness/spacing+各抖动，**不含笔形**），面板 `BrushDynamicsPanel.svelte`，持久化 `capix.brushPresets`。

单个 dab 的边缘抗锯齿另见 stampDab：hardness=100 时强制至少 1px 羽化带（`outer=r+AA`），否则边缘塌成硬阶跃出锯齿。自由笔触自动间距 `0.05+0.05*hardness`（越硬越密，防稀疏圆 dab 的尖刺）。

相关：[[tool-wiring]]、[[undo-history]]。
