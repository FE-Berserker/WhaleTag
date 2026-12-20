import { promises as fsp } from 'fs';
import { loadRecursiveScan } from '../recursive-cache';
import { assertWithinAllowedRoot } from '../allowed-roots';
import {
  listDirectory,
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
 * location roots. Split out of the old god-registrar `ipc.ts` (docs/01 §12).
 */

export function registerFsReadHandlers(): void {
  // Listing is a read too, and `listDirectoryRecursive` even writes its scan
  // cache into `<dir>/.whale/index-recursive/` — so both are confined exactly
  // like file reads (docs/13 §10). Before 2026-11 they were bare `readdir`
  // calls, which let a compromised renderer enumerate any directory on disk.
  //
  // With `options.limit` the listing stats at most `limit` names instead of
  // every entry (a 100k-file directory is one `readdir` + `limit` stats, and
  // the IPC payload is bounded by the same number). The renderer passes
  // `MAX_DIRECTORY_ENTRIES` and reads `length >= limit` as "may be a sample".
  typedHandle(
    'fs:listDirectory',
    (_event, dirPath, options) => {
      assertWithinAllowedRoot(dirPath);
      const limit = options?.limit;
      if (limit !== undefined) {
        return listDirectoryLimited(dirPath, limit).then((r) => r.entries);
      }
      return listDirectory(dirPath);
    }
  );

  typedHandle(
    'fs:listDirectoryRecursive',
    (_event, dirPath, options) => {
      assertWithinAllowedRoot(dirPath);
      return loadRecursiveScan(dirPath, options?.maxDepth ?? 3, listDirectoryRecursive);
    }
  );

  typedHandle('fs:readTextFile', (_event, filePath) => {
    assertWithinAllowedRoot(filePath);
    return readTextFile(filePath);
  });

  // Read-side confinement (docs/13 §13): reads, like writes, are confined to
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
