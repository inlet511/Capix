<script lang="ts">
  import { runCommand, getCommands, type CommandInfo } from '../engine/commands';
  import { parseCommandLine } from '../engine/parse-command';
  import { logs } from '../stores/logs.svelte';

  type Tab = 'console' | 'reference' | 'log';
  let tab = $state<Tab>('console');

  let logEnd = $state<HTMLDivElement | undefined>();
  // Auto-scroll the log view to the newest entry when it grows.
  $effect(() => {
    if (tab === 'log' && logs.entries.length) {
      queueMicrotask(() => logEnd?.scrollIntoView({ block: 'end' }));
    }
  });

  const commands: CommandInfo[] = getCommands();

  // Console I/O.
  interface Entry { input: string; ok: boolean; text: string }
  let input = $state('');
  let log = $state<Entry[]>([]);
  let history: string[] = [];       // submitted inputs, for up/down recall
  let historyIdx = $state(-1);      // -1 = editing a fresh line
  let inputEl = $state<HTMLInputElement | undefined>();
  let logEl = $state<HTMLDivElement | undefined>();

  // Reference filter.
  let filter = $state('');
  const filtered = $derived(
    commands.filter(c =>
      !filter ||
      c.name.includes(filter.toLowerCase()) ||
      c.description.toLowerCase().includes(filter.toLowerCase())
    )
  );

  async function submit() {
    const line = input.trim();
    if (!line) return;
    history.push(line);
    historyIdx = -1;

    let entry: Entry;
    try {
      const { name, args } = parseCommandLine(line);
      const res = await runCommand(name, args);
      entry = {
        input: line,
        ok: res.ok,
        text: res.ok
          ? JSON.stringify(res.result, null, 2)
          : (res.error ?? '未知错误'),
      };
    } catch (e) {
      entry = {
        input: line,
        ok: false,
        text: `解析错误: ${e instanceof Error ? e.message : String(e)}`,
      };
    }
    log = [...log, entry];
    input = '';
    // Scroll output to the bottom after the DOM updates.
    queueMicrotask(() => logEl?.scrollTo(0, logEl.scrollHeight));
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!history.length) return;
      historyIdx = historyIdx < 0 ? history.length - 1 : Math.max(0, historyIdx - 1);
      input = history[historyIdx];
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (historyIdx < 0) return;
      historyIdx++;
      if (historyIdx >= history.length) { historyIdx = -1; input = ''; }
      else input = history[historyIdx];
    }
  }

  // Build a runnable template for a command: every param is included so the
  // dropped-in line shows the full editable shape. Each param uses its declared
  // default when present, otherwise a placeholder derived from its type/enum.
  function template(cmd: CommandInfo): string {
    const entries = Object.entries(cmd.params);
    if (!entries.length) return cmd.name;
    const args: Record<string, any> = {};
    for (const [key, p] of entries) {
      args[key] = p.default !== undefined ? p.default : placeholder(p.type, p.enum);
    }
    return `${cmd.name} ${JSON.stringify(args)}`;
  }

  function placeholder(type: string, enumVals?: string[]): any {
    if (enumVals?.length) return enumVals[0];
    switch (type) {
      case 'number':
      case 'integer': return 0;
      case 'boolean': return true;
      case 'object': return {};
      default: return '';
    }
  }

  function useTemplate(cmd: CommandInfo) {
    input = template(cmd);
    tab = 'console';
    queueMicrotask(() => inputEl?.focus());
  }

  function clearLog() { log = []; }
</script>

<div class="console">
  <div class="tabs">
    <button class:active={tab === 'console'} onclick={() => (tab = 'console')}>控制台</button>
    <button class:active={tab === 'reference'} onclick={() => (tab = 'reference')}>命令参考</button>
    <button class:active={tab === 'log'} onclick={() => (tab = 'log')}>日志</button>
    <span class="spacer"></span>
    {#if tab === 'console'}
      <button class="ghost" onclick={clearLog} title="清空输出">清空</button>
    {:else if tab === 'log'}
      <button class="ghost" onclick={() => logs.clear()} title="清空日志">清空</button>
    {/if}
  </div>

  {#if tab === 'console'}
    <div class="log" bind:this={logEl}>
      {#if !log.length}
        <div class="empty">输入命令并回车执行。语法：<code>命令名 键=值</code> 或 <code>命令名 {'{'}"键":值{'}'}</code>。例：<code>fill_layer color=#ff0000</code>。↑↓ 翻历史。</div>
      {/if}
      {#each log as entry}
        <div class="entry">
          <div class="cmd">&gt; {entry.input}</div>
          <pre class="result" class:err={!entry.ok}>{entry.text}</pre>
        </div>
      {/each}
    </div>
    <div class="prompt">
      <span class="chevron">&gt;</span>
      <input
        bind:this={inputEl}
        bind:value={input}
        onkeydown={onKeydown}
        placeholder="输入命令…"
        spellcheck="false"
        autocomplete="off" />
      <button class="run" onclick={submit}>执行</button>
    </div>
  {:else if tab === 'reference'}
    <div class="reference">
      <input class="filter" bind:value={filter} placeholder="筛选命令…" spellcheck="false" />
      <div class="cmd-list">
        {#each filtered as cmd}
          <div class="ref-item">
            <div class="ref-head">
              <button class="ref-name" onclick={() => useTemplate(cmd)} title="点击填入控制台">
                {cmd.name}
              </button>
              <span class="ref-desc">{cmd.description}</span>
            </div>
            {#if Object.keys(cmd.params).length}
              <table class="params">
                <tbody>
                  {#each Object.entries(cmd.params) as [key, p]}
                    <tr>
                      <td class="p-name">{key}{p.required ? ' *' : ''}</td>
                      <td class="p-type">{p.enum ? p.enum.join(' | ') : p.type}</td>
                      <td class="p-desc">{p.description}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}
          </div>
        {/each}
        {#if !filtered.length}
          <div class="empty">没有匹配的命令。</div>
        {/if}
      </div>
    </div>
  {:else}
    <div class="log">
      {#if !logs.entries.length}
        <div class="empty">运行日志为空。HTTP 服务启动信息和 AI 命令调用会显示在这里。</div>
      {/if}
      {#each logs.entries as e}
        <div class="log-line {e.level}">
          <span class="ts">{e.time}</span>
          <span class="msg">{e.text}</span>
        </div>
      {/each}
      <div bind:this={logEnd}></div>
    </div>
  {/if}
</div>

<style>
  .console {
    display: flex;
    flex-direction: column;
    height: 100%;
    background: var(--bg-panel);
    font-size: 12px;
  }
  .tabs {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px 6px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border);
  }
  .tabs button {
    background: none;
    border: none;
    color: var(--text-secondary);
    padding: 4px 12px;
    cursor: pointer;
    border-radius: 3px;
    font-size: 12px;
  }
  .tabs button.active {
    background: var(--bg-tertiary);
    color: var(--text-primary);
  }
  .tabs button.ghost { padding: 4px 8px; }
  .tabs button:hover { color: var(--text-primary); }
  .spacer { flex: 1; }

  .log {
    flex: 1;
    overflow-y: auto;
    padding: 8px 10px;
    font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
  }
  .empty { color: var(--text-secondary); line-height: 1.6; }
  .empty code {
    background: var(--bg-tertiary);
    padding: 1px 4px;
    border-radius: 3px;
  }
  .entry { margin-bottom: 8px; }
  .cmd { color: var(--accent); }
  .result {
    margin: 2px 0 0;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-primary);
  }
  .result.err { color: #ff7a7a; }

  .log-line {
    display: flex;
    gap: 8px;
    padding: 1px 0;
    font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .log-line .ts { color: var(--text-secondary); flex: none; }
  .log-line .msg { color: var(--text-primary); }
  .log-line.ok .msg { color: #7ee787; }
  .log-line.error .msg { color: #ff7a7a; }

  .prompt {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    border-top: 1px solid var(--border);
    background: var(--bg-secondary);
  }
  .chevron { color: var(--accent); font-family: monospace; }
  .prompt input {
    flex: 1;
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-primary);
    padding: 5px 8px;
    font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
    font-size: 12px;
  }
  .prompt input:focus { outline: 1px solid var(--accent); }
  .run {
    background: var(--accent);
    border: none;
    color: var(--text-active);
    padding: 5px 14px;
    border-radius: 3px;
    cursor: pointer;
    font-size: 12px;
  }

  .reference { flex: 1; display: flex; flex-direction: column; overflow: hidden; }
  .filter {
    margin: 6px 8px;
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    border-radius: 3px;
    color: var(--text-primary);
    padding: 5px 8px;
    font-size: 12px;
  }
  .filter:focus { outline: 1px solid var(--accent); }
  .cmd-list { flex: 1; overflow-y: auto; padding: 0 8px 8px; }
  .ref-item {
    padding: 8px 0;
    border-bottom: 1px solid var(--border);
  }
  .ref-head { display: flex; align-items: baseline; gap: 8px; }
  .ref-name {
    background: var(--bg-tertiary);
    border: 1px solid var(--border);
    color: var(--accent);
    padding: 2px 8px;
    border-radius: 3px;
    cursor: pointer;
    font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
    font-size: 12px;
    white-space: nowrap;
  }
  .ref-name:hover { background: var(--accent); color: var(--text-active); }
  .ref-desc { color: var(--text-secondary); }
  .params {
    margin-top: 6px;
    border-collapse: collapse;
    width: 100%;
  }
  .params td {
    padding: 2px 8px 2px 0;
    vertical-align: top;
    color: var(--text-secondary);
  }
  .p-name {
    font-family: ui-monospace, monospace;
    color: var(--text-primary);
    white-space: nowrap;
  }
  .p-type {
    font-family: ui-monospace, monospace;
    color: #9aa8c0;
    white-space: nowrap;
  }
  .p-desc { width: 100%; }
</style>
