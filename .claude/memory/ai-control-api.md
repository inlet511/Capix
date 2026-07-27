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

**端点**：`GET /` 健康检查；`POST /command` body `{command, args}` 返回 `{ok, result, error}`。

**设计原则**：所有操作收敛到命令注册表，UI 和 AI 走同一套代码——UI 能做的 AI 都能做且效果一致。新增功能时同步在注册表加命令。AI 接入先调 `list_commands` 拿能力清单（含参数 schema）。

**安全**：只绑 loopback，外部机器访问不了；但本机任何进程无认证即可操作/导出。刻意开放。要加 token 认证的话在 ai_server.rs 加。相关：[[no-hmr-use-rebuild]]。
