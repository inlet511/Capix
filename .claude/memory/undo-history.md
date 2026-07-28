---
name: undo-history
description: 撤销/重做机制 —— 所有像素编辑统一走差异区域快照
metadata:
  type: project
---

所有像素编辑（画笔/填充/油漆桶/移动）统一走一条撤销线，用**编辑后差异区域快照**模型，操作本身不需要各自写逆操作。

**机制**（`engine/history-pixels.ts`）：
1. 编辑前 `editor.beginPixelEdit(layer)` 拷贝整层缓冲，得到 token。
2. 工具随意改 `layer.pixels`。
3. 编辑后 `editor.commitPixelEdit(token, desc)`：diff 前后缓冲找出最小变化矩形，只存那块的前后像素，`history.push()` 进撤销栈。撤销/重做时把该区域前/后像素 blit 回图层并 `bridge.uploadLayerRegion()` 只重传那块 GPU 纹理。

**两种调用方式**：
- 命令/脚本路径（commands.ts）：一步式 `editor.recordPixelEdit(desc, () => { ...mutate... }, layer)`，四个像素命令都包了。
- 交互路径（Canvas.svelte）：跨多个鼠标事件时，pointerdown 存 `editToken = editor.beginPixelEdit()`，pointerup `editor.commitPixelEdit(editToken, desc)`。画笔和移动这样做；油漆桶单击用 recordPixelEdit 一步。

**关键设计点**：
- `history.ts` 加了 `push(cmd)`（只记录不执行），区别于 `execute(cmd)`（执行+记录）。差异快照是"事后记录"，effect 已经发生，所以用 push。
- 移动分两阶段改缓冲（挖洞 + 粘回），但快照在 pointerdown（挖洞前）到 pointerup（粘回后）之间，diff 自然覆盖整个 before→after，撤销一步到位。
- 内存只随变化区域走：画笔一笔很小，整层填充/移动本就改整块（不可避免）。maxHistory=200。
- 注册表加了 `undo`/`redo` 命令，AI/控制台可调，也便于 HTTP 端到端验证。

**本轮范围与遗留**：
- 已接：画笔、填充、油漆桶、移动（整层 + 选区移动）。
- **未接**：图层增删（add_layer/delete_layer 等结构性操作）没进历史，边缘情况多，另开一轮。选区本身的变化（选框/反选/取消）不进历史——PS 也不撤选区。
- 选区移动撤销只还原像素，**选区位置不回退**（撤销后蚂蚁线停在移动后的位置）。可接受，将来若做选区历史再补。

相关：工具接线见 [[tool-wiring]]。
