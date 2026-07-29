// In-app log store. Collects runtime diagnostics that used to go to the
// console window (which is now hidden): the Rust HTTP server's startup lines
// and a trace of every AI command dispatched over HTTP. Displayed in the
// CommandConsole "日志" tab.

export type LogLevel = 'info' | 'ok' | 'error';

export interface LogEntry {
  time: string;   // HH:MM:SS
  level: LogLevel;
  text: string;
}

const CAP = 500; // keep the newest N entries

class LogStore {
  entries = $state<LogEntry[]>([]);

  add(level: LogLevel, text: string) {
    const d = new Date();
    const time = [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
    this.entries.push({ time, level, text });
    if (this.entries.length > CAP) {
      this.entries.splice(0, this.entries.length - CAP);
    }
  }

  info(text: string) { this.add('info', text); }
  ok(text: string) { this.add('ok', text); }
  error(text: string) { this.add('error', text); }

  clear() { this.entries = []; }
}

export const logs = new LogStore();
