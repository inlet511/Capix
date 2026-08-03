# Memory Index

- [项目总览](project-overview.md) — Capix 目标、技术栈、开发阶段与当前进度
- [AI 控制接口架构](ai-control-api.md) — 本地 HTTP 服务 + 统一命令注册表，第三方/AI 可调
- [不用热重载，改完重启验证](no-hmr-use-rebuild.md) — Capix 开发验证流程，避免 HMR 状态错乱
- [构建的两个坑](build-gotchas.md) — pnpm 需 CI=true、Tauri 目录改名后清 build 缓存
- [工具接线三处](tool-wiring.md) — 工具从图标到可用要接命令/画布输入/选项栏，哪些工具还没接
- [撤销/重做机制](undo-history.md) — 所有像素编辑统一走差异区域快照，画笔/填充/油漆桶/移动都可撤销
- [面板停靠树模型](panel-docking-tree.md) — 嵌套分割树+标签组，改布局逻辑先读；数据模型/响应式规则/落点判定
- [笔刷动态/抖动](brush-dynamics.md) — 逐 dab 合成的覆盖累积模型（勿用 max/快照，否则软笔刷出白缝）；术语「笔形/笔触」
- [混合模式/复制图层](blend-modes.md) — GPU 离屏 ping-pong + CPU 共用一份 blend 数学；11 种 PS 模式；复制图层
