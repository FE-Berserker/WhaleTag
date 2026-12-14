import type { DirEntry } from '../../../shared/ipc-types';

/** Position and optional target of the entry context menu. */
export interface ContextMenuPosition {
  x: number;
  y: number;
  /** `null` means the user right-clicked blank space below the rows. */
  entry: DirEntry | null;
}
