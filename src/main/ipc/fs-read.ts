import { promises as fsp } from 'fs';
import { ipcMain } from 'electron';
import { loadRecursiveScan } from '../recursive-cache';
import { assertWithinAllowedRoot } from '../allowed-roots';
import {
  listDirectory,
  listDirectoryRecursive,
  readTextFile,
} from '../services/fs-read';
import { typedHandle } from './typed';

/**
 * Read-side `fs:*` handlers: directory listing (flat + recursive) and text /
 * binary file reads. The operations themselves live in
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
  typedHandle('fs:listDirectory', (_event, dirPath) => {
    assertWithinAllowedRoot(dirPath);
    return listDirectory(dirPath);
  });

  ipcMain.handle(
    'fs:listDirectoryRecursive',
    (_event, dirPath: string, options?: { maxDepth?: number }) => {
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
  ipcMain.handle('fs:readFile', (_event, filePath: string) => {
    assertWithinAllowedRoot(filePath);
    return fsp.readFile(filePath);
  });

  // Encode in Main so binary embeds cross IPC as one string rather than a
  // large numeric byte array that the renderer must convert one byte at a time.
  ipcMain.handle('fs:readFileBase64', async (_event, filePath: string) => {
    assertWithinAllowedRoot(filePath);
    const buf = await fsp.readFile(filePath);
    return buf.toString('base64');
  });

  // `fs:pathExists` used to live here: an unconfined `existsSync` that no
  // renderer code ever called. Removed in 2026-11 rather than confined —
  // dead IPC surface is attack surface.
}
