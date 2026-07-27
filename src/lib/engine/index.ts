export { createDocument, createLayer, createLayerFromPixels } from './document';
export type { Document, Layer, BlendMode } from './document';
export { HistoryManager } from './history';
export type { Command } from './history';
export { SRGB_TO_LINEAR, linearToSrgbByte } from './color';
export { StrokeSession, hexToRgb } from './stroke';
export type { RGB, StrokeOptions, DirtyRect } from './stroke';
