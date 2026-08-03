---
name: blend-modes
description: Capix 图层混合模式实现 —— GPU/CPU 双路共用一份 blend 数学，加复制图层
metadata:
  type: project
---

图层混合模式 + 复制图层（2026-08 实现）。数据模型 `layer.blendMode: BlendMode` 与 `.capix` 存取早已存在，本次补上真正的合成。

**单一真源** `src/lib/engine/blending.ts`：`BLEND_MODES`（数组，顺序即整数 id，含中文 label）、`blendModeToInt(mode)`、`compositeBlendInto(out, src, op, mode)`（CPU 直式 alpha 分离型混合，逐通道 `blendChannel`）。11 种模式：normal(0)/multiply/screen/overlay/darken/lighten/color-dodge/color-burn/soft-light/hard-light/difference(10)。**着色器里的 `blendChannel()` 与这里逐行对应，改一处必须同步另一处**（整数 id 硬编码在 switch）。mode=0 归约为纯 source-over，旧导出字节不变。

**GPU（renderer.ts 重写了合成路径）**：原来每层用固定管线 SRC_ALPHA 混合直接画到屏幕，读不到背景色，无法做分离型混合。现在改两步：
1. **离屏合成**：`composite()` 用 ping-pong 两张文档尺寸纹理（`compositeTex[2]`）+ FBO，逐层把「背景纹理 + 本层」经 `blendProgram`(BLEND_FRAG_SRC) 混合写进另一张，GL 混合关闭（全部在 shader 里算，才能读背景）。层的 move 偏移在这里通过 UV 平移 `v_layerUv = a_uv - u_layerOffset/u_docSize` 实现，越界采样置透明。
2. **呈现**：把最终 composite 纹理经原 program（带 zoom/pan 视图变换）+ 棋盘格画到屏幕。

**CPU（导出/合并）**：`file-service.ts` 的 `compositeAllLayers` 和 editor store 的 `_compositeSrcOverDst`/`mergeAll` 全改用 `compositeBlendInto`，按 `layer.blendMode` 混合。**图层样式(fx below/above)始终 normal 合成，只有图层本体用自己的混合模式**——GPU 与 CPU 两路一致。

**复制图层**：`editor.duplicateLayer(id?)` 深拷像素 + opacity/blendMode/style(structuredClone)/source，副本插在原层**上方**并激活，名字加「 拷贝」。结构性操作（不进撤销栈，同 add/delete layer）。命令 `duplicate_layer`。`set_layer_props` 加 `blendMode` 参数。

**UI**（LayerPanel.svelte）：属性区顶部加混合模式 `<select>`（BLEND_MODES 遍历）；底部动作栏加 ⧉ 复制按钮；右键菜单加「复制图层」。Canvas.svelte renderFrame 传 `blendModeToInt(l.blendMode)`（原来硬编码 0）。

**验证**：CPU 数学 node 单测（multiply/screen/normal 命中期望值）+ HTTP 端到端：红底 × 50%灰 multiply 层导出 PNG 重开取色 = `#800000`（128,0,0）正确；duplicate_layer 后 get_state 显示副本在上方、继承 multiply。见 [[project-overview]] [[no-hmr-use-rebuild]]。
