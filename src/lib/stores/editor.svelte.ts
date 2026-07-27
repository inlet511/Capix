import { createDocument, HistoryManager } from '../engine';
import type { Document, Layer, Command } from '../engine';

class EditorState {
  doc = $state<Document>(createDocument(1920, 1080));
  history = new HistoryManager();
  zoom = $state(1);
  panX = $state(0);
  panY = $state(0);
  activeTool = $state<string>('brush');
  foregroundColor = $state('#000000');
  backgroundColor = $state('#ffffff');
  brushSize = $state(10);
  brushHardness = $state(100);

  get activeLayer(): Layer | null {
    return this.doc.layers.find(l => l.id === this.doc.activeLayerId) ?? null;
  }

  execute(cmd: Command) {
    this.history.execute(cmd, this.doc);
  }

  undo() { this.history.undo(this.doc); }
  redo() { this.history.redo(this.doc); }

  setActiveLayer(id: string) {
    this.doc.activeLayerId = id;
  }

  setZoom(z: number) {
    this.zoom = Math.max(0.1, Math.min(32, z));
  }

  resetView() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
  }
}

export const editor = new EditorState();
