import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { runCommand } from './engine/commands';
import { parseCommandLine } from './engine/parse-command';
import { logs } from './stores/logs.svelte';

interface AiCommandPayload {
  id: string;
  command: string;
  args: Record<string, any>;
  // Present for text/plain requests: a raw single-line command to parse here,
  // using the same syntax as the in-app console.
  line?: string | null;
}

/**
 * Bridge the Rust HTTP server to the command registry.
 *
 * The server emits an `ai-command` event per incoming HTTP request; we run it
 * through the shared command registry (same code the UI uses) and post the
 * result back so the HTTP handler can respond to the caller.
 */
export async function startAiListener(): Promise<() => void> {
  // Surface the server's startup/bind lines (collected before the frontend was
  // ready) in the in-app log, replacing the old console-window output.
  try {
    const serverLines = await invoke<string[]>('get_server_log');
    for (const l of serverLines) logs.info(l);
  } catch (e) {
    logs.error(`get_server_log failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  const unlisten = await listen<AiCommandPayload>('ai-command', async (event) => {
    const { id, command, args, line } = event.payload;
    const label = line ?? `${command} ${JSON.stringify(args ?? {})}`;
    logs.info(`→ ${label}`);
    let res: Awaited<ReturnType<typeof runCommand>>;
    try {
      // A `line` means a text/plain request; parse it with the shared syntax.
      // Parsing can throw (bad JSON args), so it lives inside the try.
      const parsed = line ? parseCommandLine(line) : { name: command, args: args ?? {} };
      res = await runCommand(parsed.name, parsed.args);
    } catch (e) {
      res = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    if (res.ok) logs.ok(`✓ ${label}`);
    else logs.error(`✗ ${label} — ${res.error ?? '未知错误'}`);
    try {
      await invoke('ai_command_result', {
        id,
        response: {
          ok: res.ok,
          result: res.result ?? null,
          error: res.error ?? null,
        },
      });
    } catch (e) {
      // If we can't report back, the HTTP side will time out — nothing else to do.
      console.error('ai_command_result failed', e);
    }
  });
  return unlisten;
}
