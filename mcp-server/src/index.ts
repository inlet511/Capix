#!/usr/bin/env node
/**
 * Capix MCP server.
 *
 * A stdio MCP adapter that exposes Capix's editor commands as MCP tools so
 * AI clients (Claude Desktop, Codex, Cursor, …) can drive the running editor.
 *
 * It is a thin protocol translator over Capix's local HTTP control server:
 *   - tools/list  ← Capix `list_commands` (dynamic; new commands appear here)
 *   - tools/call  → Capix `POST /command`
 *
 * Capix must be running (its window open) for tools to work; the HTTP server
 * lives inside the app process.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { CapixClient } from './capix-client.js';
import { commandToTool, fromToolName } from './schema.js';

const client = new CapixClient();

const server = new Server(
  { name: 'capix-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

// tools/list — reflect Capix's live command catalog.
server.setRequestHandler(ListToolsRequestSchema, async () => {
  try {
    const commands = await client.listCommands();
    return { tools: commands.map(commandToTool) };
  } catch (e) {
    // If Capix isn't reachable, surface a single informational tool rather than
    // failing the handshake, so the client can still connect.
    return {
      tools: [
        {
          name: 'capix_status',
          description:
            'Capix 当前不可达。请先打开 Capix 窗口，然后重试。此工具用于检查连接。',
          inputSchema: { type: 'object', properties: {}, required: [] },
        },
      ],
    };
  }
});

// tools/call — forward to Capix and format the result for the client.
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const toolName = request.params.name;
  const args = (request.params.arguments ?? {}) as Record<string, unknown>;

  if (toolName === 'capix_status') {
    const alive = await client.ping();
    return {
      content: [
        {
          type: 'text',
          text: alive ? 'Capix 已连接。' : 'Capix 仍不可达，请打开 Capix 窗口。',
        },
      ],
    };
  }

  const command = fromToolName(toolName);
  const resp = await client.run(command, args);

  if (!resp.ok) {
    return {
      content: [{ type: 'text', text: `命令失败: ${resp.error ?? '未知错误'}` }],
      isError: true,
    };
  }

  const resultText =
    resp.result === undefined || resp.result === null
      ? 'OK'
      : JSON.stringify(resp.result, null, 2);
  return { content: [{ type: 'text', text: resultText }] };
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Never log to stdout — it's the MCP channel. stderr is safe for diagnostics.
  console.error('[capix-mcp] server started (stdio)');
}

main().catch((e) => {
  console.error('[capix-mcp] fatal:', e);
  process.exit(1);
});
