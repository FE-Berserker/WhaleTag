import { promises as fsp } from 'fs';
import { loadRecursiveScan } from '../recursive-cache';
import { assertWithinAllowedRoot, checkLocationRoot } from '../allowed-roots';
import { desktopSnapshot, startDirectoryWorker } from '../directory-worker-host';
import { MAX_DIRECTORY_ENTRIES, MAX_RECURSIVE_ENTRIES } from '../../shared/recursive-limits';
import {
  listDirectory,
  listDirectoryChanges,
  listDirectoryForTree,
  listDirectoryLimited,
  listDirectoryRecursive,
  readTextFile,
} from '../services/fs-read';
import { typedHandle } from './typed';

/**
 * Read-side `fs:*` handlers: directory listing (flat + recursive) and text /
 * base64 file reads. The operations themselves live in
 * `src/main/services/fs-read.ts`, shared with the MCP tools; this module binds
 * them to `ipcMain` and owns the desktop transport's half of the
 * confinement. Every path-taking handler here is confined to the configured
 * location roots. Split out of the old god-registrar `ipc.ts` (docs/01 §13).
 */

export function registerFsReadHandlers(): void {
  startDirectoryWorker();
  typedHandle('fs:checkLocationRoot', (_event, rootPath) => checkLocationRoot(rootPath));
  typedHandle('fs:directoryChanges', (_event, dirPath, names, showHiddenFiles) => {
    assertWithinAllowedRoot(dirPath);
    return listDirectoryChanges(dirPath, names, showHiddenFiles === true);
  });
  typedHandle('fs:directorySnapshot', async (event, dirPath, options, previewId) => {
    assertWithinAllowedRoot(dirPath);
    if ('tree' in options && options.tree === true) return desktopSnapshot(dirPath, { tree: true });
    if (!('limit' in options) || !Number.isFinite(options.limit)) {
      throw new Error('Invalid snapshot limit');
    }
    return desktopSnapshot(dirPath, {
      limit: Math.min(MAX_DIRECTORY_ENTRIES + 1, options.limit),
      showHiddenFiles: options.showHiddenFiles === true,
      compact: options.compact === true && !Number.isSafeInteger(previewId),
    }, Number.isSafeInteger(previewId)
      ? (payload) => event.senderFrame?.send('fs:directoryPreview', previewId, payload)
      : undefined);
  });

  // Listing is a read too, and `listDirectoryRecursive` even writes its scan
  // cache into `<dir>/.whale/index-recursive/` — so both are confined exactly
  // like file reads (docs/13 §10). Before 2026-11 they were bare `readdir`
  // calls, which let a compromised renderer enumerate any directory on disk.
  //
  // With `options.limit` the listing stats at most `limit` names instead of
  // every entry (a 100k-file directory is one `readdir` + `limit` stats, and
  // the IPC payload is bounded by the same number). The renderer passes
  // its display limit plus one entry to detect real truncation.
  typedHandle(
    'fs:listDirectory',
    (_event, dirPath, options) => {
      assertWithinAllowedRoot(dirPath);
      const limit = options?.limit;
      if (limit !== undefined) {
        return listDirectoryLimited(dirPath, limit, options?.showHiddenFiles !== false)
          .then((r) => r.entries);
      }
      if (options?.tree === true) return listDirectoryForTree(dirPath);
      return listDirectory(dirPath);
    }
  );

  typedHandle(
    'fs:listDirectoryRecursive',
    (_event, dirPath, options) => {
      assertWithinAllowedRoot(dirPath);
      const showHiddenFiles = options?.showHiddenFiles !== false;
      return loadRecursiveScan(
        dirPath,
        options?.maxDepth ?? 3,
        (dir, depth) => listDirectoryRecursive(dir, depth, MAX_RECURSIVE_ENTRIES + 1, showHiddenFiles),
        { showHiddenFiles, force: options?.force === true }
      );
    }
  );

  typedHandle('fs:readTextFile', (_event, filePath) => {
    assertWithinAllowedRoot(filePath);
    return readTextFile(filePath);
  });

  // Read-side confinement (docs/13 §10): reads, like writes, are confined to
  // configured locations.
  // Encode in Main so binary embeds cross IPC as one string rather than a
  // large numeric byte array that the renderer must convert one byte at a time.
  typedHandle('fs:readFileBase64', async (_event, filePath) => {
    assertWithinAllowedRoot(filePath);
    const buf = await fsp.readFile(filePath);
    return buf.toString('base64');
  });

  // `fs:pathExists` (an unconfined `existsSync`) went in 2026-11 and
  // `fs:readFile` (the byte-array read, typed `ArrayBuffer` but delivering a
  // `Uint8Array`) in 2026-12: no renderer code called either — the lightbox
  // and the extensions stream through `whale-file://`, everything else reads
  // base64 — and dead IPC surface is attack surface.
}
