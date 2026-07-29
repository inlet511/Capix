---
name: panel-docking-tree
description: 面板停靠是嵌套分割树 + 标签组模型，非扁平 zone；改动布局逻辑先读这里
metadata:
  type: project
---

面板停靠（2026-07 重构）从扁平 `zone+order` 改为**嵌套分割树 + 标签组**，实现 PS 风格标签页、任意上下/左右嵌套分割、可拖动分割条调比例、精确到面板的落点判定。

**数据模型**（`src/lib/engine/layout.ts`，`version:2`）：每个区（left/right/bottom）持有一棵 `DockNode` 树——`TabGroupNode{kind:'tabs',nid,panels[],active}`（标签组叶）或 `SplitNode{kind:'split',nid,dir:'row'|'col',children[],sizes[]}`（sizes 为分数、和≈1）。`LayoutState` 另有 `floating[]`/`hidden[]`/`floats{}`/`home{}`。**不变式**：每个面板 id 恰好出现在一处（某树叶 / floating / hidden），由 store mutator 保证。`nid` 由 `nextNid()` 生成，兼作 `{#each}` key 与 DOM→叶命中测试锚点。纯 helper：`cloneTree/collectPanelIds/findLeafOf/findNode/firstLeafNid/removePanelFromTree(带塌缩+同向 flatten)/normalizeSizes/validateLayout`。`mergeLayout` 对 `version!==2` 直接重置为默认（v1 不兼容）。

**响应式规则**：mutator 一律 `cloneTree` 受影响区→改克隆→`this.layout = {...this.layout, regions:{...}}` 整体重赋，深层原地改动不会被 Svelte 5 追踪。

**store**（`editor.svelte.ts`）保留旧公有方法名（`movePanel/setPanelFloat/hidePanel/togglePanel/isPanelVisible/panelsInZone/setZoneSize/resetLayout/toggleConsole`）故 MenuBar/keybindings 未改；新增 `regionRoot/floatRect/setActiveTab/setSplitSizes`，`movePanel(id,region,target?)` 的 `target:DropTarget` 决定 tab/split。拖拽状态换成 `dropTarget:DropTarget` + `dropRect`（旧 `dropZone` 删除）。

**渲染**：`DockRegion.svelte`（区外 px 尺寸 + 边缘 resize + `data-region-root`）→ `DockNode.svelte`（`<svelte:self>` 递归：tabs 叶画标签条取代旧单面板标题栏、split 画 flex + `Splitter.svelte`）。`Panel.svelte` 现仅渲染浮动面板（拖拽时 `pointer-events:none` 让 `elementFromPoint` 命中下层）。旧 `DockZone.svelte` 已删。

**落点判定**（`src/lib/engine/dock-hit.ts` `computeDropTarget`）：`elementFromPoint`→`closest('[data-nid]')`，叶内 u,v∈[0.25,0.75] 中心→tab、否则主导轴定 edge→split；命中空区→region-empty、非空区边缘→region-edge；其余→float。

**验证限制**：无面板相关 AI 命令、无截图 API，拖放是纯指针交互无法脚本化；树逻辑靠对 `layout.ts` 纯函数跑 tsx 单测覆盖（塌缩/flatten/merge/prune）。`normalizeSizes` 只保证正分数和为 1，0.05 下限对极端输入不保留（Splitter 拖拽已先 clamp 5%）。见 [[no-hmr-use-rebuild]] [[project-overview]]。
