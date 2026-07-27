import type { Document } from './document';

export interface Command {
  execute(doc: Document): void;
  undo(doc: Document): void;
  description: string;
}

export class HistoryManager {
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];
  private maxHistory = 200;

  execute(cmd: Command, doc: Document) {
    cmd.execute(doc);
    this.undoStack.push(cmd);
    this.redoStack = [];
    if (this.undoStack.length > this.maxHistory) {
      this.undoStack.shift();
    }
  }

  undo(doc: Document): boolean {
    const cmd = this.undoStack.pop();
    if (!cmd) return false;
    cmd.undo(doc);
    this.redoStack.push(cmd);
    return true;
  }

  redo(doc: Document): boolean {
    const cmd = this.redoStack.pop();
    if (!cmd) return false;
    cmd.execute(doc);
    this.undoStack.push(cmd);
    return true;
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get undoDescription() { return this.undoStack.at(-1)?.description ?? ''; }
  get redoDescription() { return this.redoStack.at(-1)?.description ?? ''; }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }
}
