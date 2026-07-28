<script lang="ts">
  import { editor } from '../stores/editor.svelte';
  import {
    ACTIONS, defaultKeybindings, eventToCombo, comboLabel,
  } from '../engine/keybindings';

  interface Props { onclose: () => void; }
  let { onclose }: Props = $props();

  // The action currently capturing a key press (null = none).
  let capturing = $state<string | null>(null);
  let conflict = $state<string | null>(null);

  // Group actions by category for display.
  const groups = $derived.by(() => {
    const m = new Map<string, typeof ACTIONS>();
    for (const a of ACTIONS) {
      const arr = m.get(a.category) ?? [];
      arr.push(a);
      m.set(a.category, arr);
    }
    return [...m.entries()];
  });

  function startCapture(actionId: string) {
    capturing = actionId;
    conflict = null;
  }

  function onCaptureKey(e: KeyboardEvent) {
    if (!capturing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { capturing = null; return; }
    const combo = eventToCombo(e);
    if (!combo) return; // pure modifier, keep waiting
    // Conflict: another action already uses this combo.
    const owner = Object.entries(editor.keybindings)
      .find(([id, c]) => c === combo && id !== capturing);
    if (owner) {
      const label = ACTIONS.find(a => a.id === owner[0])?.label ?? owner[0];
      conflict = `与「${label}」冲突，已覆盖`;
      // Clear the previous owner's binding so combos stay unique.
      editor.setKeybinding(owner[0], '');
    }
    editor.setKeybinding(capturing, combo);
    capturing = null;
  }

  function resetAll() {
    editor.resetKeybindings(defaultKeybindings());
    conflict = null;
  }
</script>

<svelte:window onkeydown={onCaptureKey} />

<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
<div class="modal-backdrop" onclick={onclose}>
  <div class="dialog" onclick={(e) => e.stopPropagation()}>
    <div class="dlg-head">
      <span>快捷键设置</span>
      <button class="x" onclick={onclose}>✕</button>
    </div>

    <div class="dlg-body">
      {#each groups as [category, actions]}
        <div class="cat">{category}</div>
        {#each actions as a}
          <div class="row">
            <span class="name">{a.label}</span>
            <button
              class="key"
              class:capturing={capturing === a.id}
              onclick={() => startCapture(a.id)}>
              {capturing === a.id ? '按下按键…' : comboLabel(editor.keybindings[a.id] ?? '')}
            </button>
          </div>
        {/each}
      {/each}
    </div>

    <div class="dlg-foot">
      {#if conflict}<span class="conflict">{conflict}</span>{/if}
      <span class="spacer"></span>
      <button onclick={resetAll}>恢复默认</button>
      <button class="btn-confirm" onclick={onclose}>完成</button>
    </div>
  </div>
</div>

<style>
  .modal-backdrop {
    position: fixed; inset: 0;
    background: rgba(0,0,0,0.55);
    display: flex; align-items: center; justify-content: center;
    z-index: 1000;
  }
  .dialog {
    background: var(--bg-secondary);
    border: 1px solid var(--border);
    border-radius: 8px;
    width: 380px; max-height: 80vh;
    display: flex; flex-direction: column;
    color: var(--text-primary);
  }
  .dlg-head {
    display: flex; align-items: center; justify-content: space-between;
    padding: 10px 14px; border-bottom: 1px solid var(--border);
    font-size: 13px; font-weight: 600;
  }
  .dlg-head .x {
    background: none; border: none; color: var(--text-secondary);
    cursor: pointer; font-size: 13px;
  }
  .dlg-body { padding: 8px 14px; overflow-y: auto; }
  .cat {
    color: var(--text-secondary); font-size: 11px;
    margin: 10px 0 4px; text-transform: uppercase;
  }
  .row {
    display: flex; align-items: center; justify-content: space-between;
    padding: 3px 0;
  }
  .name { font-size: 12px; }
  .key {
    min-width: 96px;
    background: var(--bg-tertiary); border: 1px solid var(--border);
    border-radius: 3px; color: var(--text-primary);
    padding: 3px 8px; font-size: 11px; cursor: pointer;
    font-family: monospace;
  }
  .key:hover { border-color: var(--accent); }
  .key.capturing { border-color: var(--accent); color: var(--accent); }
  .dlg-foot {
    display: flex; align-items: center; gap: 8px;
    padding: 10px 14px; border-top: 1px solid var(--border);
  }
  .dlg-foot .spacer { flex: 1; }
  .conflict { color: #e0a030; font-size: 11px; }
  .dlg-foot button {
    padding: 5px 14px; border-radius: 4px;
    border: 1px solid var(--border);
    background: var(--bg-tertiary); color: var(--text-primary);
    font-size: 12px; cursor: pointer;
  }
  .dlg-foot .btn-confirm {
    background: var(--accent); color: var(--text-active); border-color: var(--accent);
  }
</style>
