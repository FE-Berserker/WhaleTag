import type { DirectorySnapshotOptions } from '../../shared/ipc-types';
import { expandDirectory } from '../../shared/directory-stream';
import { MAX_DIRECTORY_ENTRIES } from '../../shared/recursive-limits';
import { invalidateSelection } from './directory-selection';
import { readDirectoryPage, treeSnapshot, type ReadAttributes } from './fs-read';

export interface DirectoryRequest {
  id: number;
  dir: string;
  real: string;
  options: DirectorySnapshotOptions;
  preview: boolean;
}

export type DirectoryReply =
  | { id: number; progress: string }
  | { id: number; result: string }
  | { id: number; error: string };

/** Shared by the isolated worker and its portable fallback. The caller
 * validates the location. Only JSON strings cross the two process bridges. */
export async function readDirectorySnapshot(
  dir: string, options: DirectorySnapshotOptions,
  progress?: (json: string) => void, readAttributes?: ReadAttributes
): Promise<string> {
  if ('tree' in options) return JSON.stringify(await treeSnapshot(dir));
  if (!progress) invalidateSelection(dir);
  let messages = 0;
  const { entries, bulk, streamed } = await readDirectoryPage(
    dir, Math.min(MAX_DIRECTORY_ENTRIES + 1, options.limit), options.showHiddenFiles === true,
    progress ? (message) => {
      progress(JSON.stringify(message));
      messages++;
    } : undefined,
    readAttributes, !progress
  );
  if (streamed) return JSON.stringify({ complete: entries.length + (bulk?.names.length ?? 0), messages });
  if (!bulk) return JSON.stringify(entries);
  return JSON.stringify(!progress && options.compact ? bulk : expandDirectory(bulk));
}
