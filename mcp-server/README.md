# Capix MCP Server

一个 [MCP](https://modelcontextprotocol.io) 适配层，把 Capix 编辑器的命令暴露成 MCP 工具，让 Claude Desktop、Codex、Cursor 等 AI 客户端能直接操控正在运行的 Capix。

## 工作原理

这是一个 stdio MCP server，本身不含业务逻辑——它是 Capix 本地 HTTP 控制服务的协议翻译层：

```
AI 客户端 ──stdio(MCP)──► capix-mcp ──HTTP──► Capix (127.0.0.1:8787)
                                              └── 统一命令注册表
```

- `tools/list` ← 从 Capix 的 `list_commands` **动态**生成，Capix 新增命令会自动出现
- `tools/call` → 转发到 Capix 的 `POST /command`

工具名统一加 `capix_` 前缀（如 `capix_brush_stroke`）。

## 前置条件

- **Capix 必须正在运行**（窗口打开）。HTTP 服务在 app 进程内，关窗即停。
- 已构建本 server：`pnpm install && pnpm build`（在本目录，或在仓库根运行 `pnpm -r build`）。

## 客户端配置

构建产物入口为 `dist/index.js`。把下面路径换成你机器上的绝对路径。

### Claude Desktop

编辑 `claude_desktop_config.json`（Windows: `%APPDATA%\Claude\claude_desktop_config.json`）：

```json
{
  "mcpServers": {
    "capix": {
      "command": "node",
      "args": ["C:\\Dev\\SimplePS\\mcp-server\\dist\\index.js"]
    }
  }
}
```

### Codex / Cursor / 其他

同样是"命令 + 参数"模型，配置一条：

```
command: node
args:    ["<绝对路径>/mcp-server/dist/index.js"]
```

## 配置项

- `CAPIX_URL` 环境变量：Capix HTTP 地址，默认 `http://127.0.0.1:8787`。若改了 Capix 的 `CAPIX_PORT`，这里要对应改。

## 使用

配置好后，在 AI 客户端里直接下达自然语言指令，例如：

> 在 Capix 里新建一个图层，用红色画笔从 (100,100) 画到 (500,400)，然后导出到 D:\out.png

客户端会自动调用 `capix_add_layer`、`capix_brush_stroke`、`capix_export_image`。可先让它调用 `capix_list_commands` 或 `capix_get_state` 了解当前状态与全部能力。
