import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { runCommand } from './engine/commands';

interface AiCommandPayload {
  id: string;
  command: string;
  args: Record<string, any>;
}

/**
 * Bridge the Rust HTTP server to the command registry.
 *
 * The server emits an `ai-command` event per incoming HTTP request; we run it
 * through the shared command registry (same code the UI uses) and post the
 * result back so the HTTP handler can respond to the caller.
 */
export async function startAiListener(): Promise<() => void> {
  const unlisten = await listen<AiCommandPayload>('ai-command', async (event) => {
    const { id, command, args } = event.payload;
    const res = await runCommand(command, args ?? {});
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
