---
name: ai-control-api
description: Capix 的 AI 控制接口架构 —— 本地 HTTP 服务 + 统一命令注册表
metadata:
  type: project
---

Capix 有一个 AI 友好的控制接口，让第三方程序/AI 在界面打开时直接调命令拿响应。这是用户明确要的核心特性。

**架构链路**：第三方 HTTP POST → Rust tiny_http 服务（绑 `127.0.0.1:8787`，环境变量 `CAPIX_PORT` 可改）→ emit `ai-command` Tauri 事件 → 前端 `ai-listener.ts` → 统一命令注册表 `src/lib/engine/commands.ts` 的 `runCommand()` → 改状态 + 通过 `bridge.ts` 推 GPU → invoke `ai_command_result` 唤醒等待中的 HTTP 响应。30 秒超时。

**关键文件**：
- `src-tauri/src/ai_server.rs` — HTTP 服务，PendingMap 用 request id 关联异步响应
- `src/lib/engine/commands.ts` — 命令注册表，每个命令带 JSON schema 供 AI 自省
- `src/lib/engine/stroke.ts` — `StrokeSession`，UI 和 AI 命令共用的绘制引擎
- `src/lib/bridge.ts` — 命令层访问 renderer 的桥（Canvas.svelte 挂载时注册 renderer）

**端点**：`GET /` 健康检查；`POST /command` 返回 `{ok, result, error}`。入参两种形式，靠 `Content-Type` 分流：
- `application/json`：body `{command, args}`（原始形式，MCP 适配层仍走这个，向后兼容）
- `text/plain`：单行 `命令名 键=值 ...`（如 `fill_layer color=#ff0000 alpha=128`），或 `命令名 {json}` 传嵌套/数组参数。这是给 AI/脚本省 token 的简写。

单行语法的解析在 `src/lib/engine/parse-command.ts`（`parseCommandLine`/`coerce`），命令控制台和 HTTP listener 共用同一份，避免语法漂移。Rust 侧对 text/plain **不解析**，把整行放进 `CommandRequest.line` 透传给前端，由 `ai-listener.ts` 调 `parseCommandLine` 解析。值自动转型（数字/布尔/字符串）。响应结构（`{ok,result,error}`）刻意保留——那是结果不是命令，AI 要结构化读 `ok`/`error`。

**设计原则**：所有操作收敛到命令注册表，UI 和 AI 走同一套代码——UI 能做的 AI 都能做且效果一致。新增功能时同步在注册表加命令。AI 接入先调 `list_commands` 拿能力清单（含参数 schema）。

**前端命令控制台**：`src/lib/ui/CommandConsole.svelte` 是界面内的第三个门面（前两个是 HTTP 和 MCP）。底部可切换面板，三个 tab：「控制台」直接输入命令执行（语法 `命令名 键=值` 或 `命令名 {json}`，↑↓ 翻历史），「命令参考」列出全部命令 + 参数 schema，点命令名把模板填进输入框，「日志」显示运行时诊断（见下）。它调 `commands.ts` 的 `getCommands()`（新导出，返回 name/description/params）和 `runCommand()`，和 AI 走同一注册表——注册表加命令后三个门面自动都有。开关：反引号键 ` 或菜单「视图>命令控制台」，状态在 editor store 的 `consoleOpen`。

**无控制台窗口 + 内置日志**：`main.rs` 用无条件 `#![windows_subsystem = "windows"]`（不再 `cfg_attr(not(debug_assertions))`），所以即使 `--debug` 构建也不弹控制台窗口。原来 `ai_server.rs` 的 `eprintln!` 启动信息改写进 `ServerLog`（Arc<Mutex<Vec<String>>> 环形缓冲，管理在 main.rs，`get_server_log` 命令暴露给前端）。前端 `src/lib/stores/logs.svelte.ts` 是内存日志 store，「日志」tab 渲染。`ai-listener.ts` 启动时拉一次 `get_server_log`，之后每条进来的 AI 命令记 `→`/`✓`/`✗` 三态。要加新的运行时诊断就 `logs.info/ok/error()`。

**MCP 适配层**：`mcp-server/`（独立 Node/TS 进程，stdio 传输）把命令暴露成 MCP 工具给 Claude Desktop / Codex / Cursor 等客户端。它是纯协议翻译，不含业务逻辑：`tools/list` ← 调 Capix 的 `list_commands` 动态生成（新命令自动出现），`tools/call` → 转发到 `POST /command`。工具名加 `capix_` 前缀。环境变量 `CAPIX_URL` 指定 Capix 地址（默认 `http://127.0.0.1:8787`）。客户端配置 `command: node, args: [<abs>/mcp-server/dist/index.js]`。用前需 `pnpm build`，且 Capix 窗口必须开着。一个内核两个门面：HTTP（通用/脚本）+ MCP（AI 客户端即插即用）。

**安全**：只绑 loopback，外部机器访问不了；但本机任何进程无认证即可操作/导出。刻意开放。要加 token 认证的话在 ai_server.rs 加。相关：[[no-hmr-use-rebuild]]。
