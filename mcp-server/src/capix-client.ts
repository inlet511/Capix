/**
 * Thin client for the Capix local HTTP control server.
 *
 * The MCP server is a protocol adapter — all real work happens in Capix's
 * command registry, reachable over HTTP. This module wraps the two endpoints
 * we need: introspection (list_commands) and dispatch (POST /command).
 */

export interface CapixParam {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'object';
  description: string;
  required?: boolean;
  enum?: string[];
}

export interface CapixCommand {
  name: string;
  description: string;
  params: Record<string, CapixParam>;
}

export interface CapixResponse {
  ok: boolean;
  result?: unknown;
  error?: string | null;
}

const DEFAULT_BASE = 'http://127.0.0.1:8787';

export class CapixClient {
  constructor(private baseUrl: string = process.env.CAPIX_URL ?? DEFAULT_BASE) {}

  // Is the Capix window running and reachable?
  async ping(): Promise<boolean> {
    try {
      const res = await fetch(`${this.baseUrl}/`, { method: 'GET' });
      return res.ok;
    } catch {
      return false;
    }
  }

  // Fetch the live command catalog for tool generation.
  async listCommands(): Promise<CapixCommand[]> {
    const resp = await this.run('list_commands', {});
    if (!resp.ok) throw new Error(resp.error ?? 'list_commands failed');
    return (resp.result as CapixCommand[]) ?? [];
  }

  // Dispatch a command to the editor.
  async run(command: string, args: Record<string, unknown>): Promise<CapixResponse> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command, args }),
      });
    } catch (e) {
      return {
        ok: false,
        error: `无法连接 Capix (${this.baseUrl})。请确认 Capix 窗口已打开。原始错误: ${
          e instanceof Error ? e.message : String(e)
        }`,
      };
    }
    try {
      return (await res.json()) as CapixResponse;
    } catch {
      return { ok: false, error: `Capix 返回了非 JSON 响应 (HTTP ${res.status})` };
    }
  }
}
