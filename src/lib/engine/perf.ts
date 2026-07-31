// Simple ring buffer for performance timing — readable via the get_perf_log HTTP command.
const MAX = 200;
const entries: string[] = [];

export function perfLog(msg: string) {
  entries.push(msg);
  if (entries.length > MAX) entries.shift();
}

export function getPerfLog(): string[] {
  return [...entries];
}

export function clearPerfLog() {
  entries.length = 0;
}
