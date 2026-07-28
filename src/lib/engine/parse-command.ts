/**
 * Single-line command syntax, shared by the in-app console and the HTTP layer.
 *
 * A line is a command name followed by args in one of two forms:
 *   fill_layer color=#ff0000 alpha=128            ← key=value pairs
 *   fill_layer {"color":"#ff0000","alpha":128}    ← JSON object (for nested/array values)
 * A bare `command` with no args parses to {}.
 *
 * Keeping this in one place means the console and the AI/HTTP door never drift
 * apart on syntax.
 */

export interface ParsedCommand {
  name: string;
  args: Record<string, any>;
}

export function parseCommandLine(line: string): ParsedCommand {
  const trimmed = line.trim();
  const sp = trimmed.indexOf(' ');
  if (sp < 0) return { name: trimmed, args: {} };
  const name = trimmed.slice(0, sp);
  const rest = trimmed.slice(sp + 1).trim();
  if (!rest) return { name, args: {} };

  if (rest.startsWith('{')) {
    return { name, args: JSON.parse(rest) };
  }
  // key=value pairs. Values are coerced: numbers, booleans, else string.
  const args: Record<string, any> = {};
  for (const pair of rest.split(/\s+/)) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    const key = pair.slice(0, eq);
    const raw = pair.slice(eq + 1);
    args[key] = coerce(raw);
  }
  return { name, args };
}

export function coerce(raw: string): any {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw !== '' && !isNaN(Number(raw))) return Number(raw);
  return raw;
}
