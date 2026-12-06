import { fileURLToPath } from 'url';
import { BrowserWindow, ipcMain, shell } from 'electron';
import { assertWithinAllowedRoot } from '../allowed-roots';
import { confirmLaunch, needsLaunchConfirmation } from '../executable-launch';
import {
  copyEntry,
  createDirectory,
  createTextFile,
  deletePath,
  importExternal,
  moveEntry,
  renameEntry,
  writeBinaryFile,
  zipDirectory,
  zipEntries,
} from '../services/fs-write';

/**
 * Write-side `fs:*` handlers: rename / move / copy / import / delete /
 * mkdir / create-file / zip + `fs:openNative`. The operations themselves live
 * in `src/main/services/fs-write.ts`, shared with the MCP tools; this module
 * only binds them to `ipcMain` and owns what is specific to the desktop
 * transport (the `file://` → path conversion and the launch confirmation
 * dialog, which needs the requesting window).
 */

/** Opens a file/folder with the OS default handler. Rejects on OS error. */
async function openNative(targetPath: string): Promise<void> {
  const errorMessage = await shell.openPath(targetPath);
  if (errorMessage) {
    throw new Error(errorMessage);
  }
}

/**
 * Extensions post `file://` links (drawio's relative-link support emits them);
 * everything else arrives as a plain path. Convert first so the allowedRoots
 * check sees a real filesystem path — otherwise the root check compared a URL
 * string and always failed, and drawio links silently did nothing.
 */
function openTargetPath(target: string): string {
  if (typeof target === 'string' && /^file:\/\//i.test(target)) {
    try {
      return fileURLToPath(target);
    } catch {
      throw new Error(`Invalid file URL: ${target}`);
    }
  }
  return target;
}

export function registerFsWriteHandlers(): void {
  ipcMain.handle(
    'fs:rename',
    (_event, oldPath: string, newPath: string) => renameEntry(oldPath, newPath)
  );

  ipcMain.handle(
    'fs:move',
    (_event, oldPath: string, newPath: string) => moveEntry(oldPath, newPath)
  );

  ipcMain.handle(
    'fs:copy',
    (_event, sourcePath: string, destPath: string) => copyEntry(sourcePath, destPath)
  );

  ipcMain.handle(
    'fs:importExternal',
    (_event, sources: string[], destDir: string) =>
      importExternal(sources, destDir)
  );

  ipcMain.handle(
    'fs:delete',
    (_event, targetPath: string, useTrash = true) =>
      deletePath(targetPath, useTrash)
  );

  ipcMain.handle('fs:mkdir', (_event, dirPath: string) =>
    createDirectory(dirPath)
  );

  ipcMain.handle(
    'fs:createTextFile',
    (_event, filePath: string, content: string) =>
      createTextFile(filePath, content)
  );

  ipcMain.handle(
    'fs:writeBinaryFile',
    (_event, filePath: string, base64: string) =>
      writeBinaryFile(filePath, base64)
  );

  // Read/exec-side confinement (docs/13 §13): extensions' `openLinkExternally`
  // (non-http) and `openNative` messages funnel here; the OS handler must not
  // be launchable on paths outside configured locations. `file://` URLs are
  // converted to a filesystem path BEFORE the check.
  ipcMain.handle('fs:openNative', async (event, targetPath: string) => {
    const target = openTargetPath(targetPath);
    assertWithinAllowedRoot(target);
    // `shell.openPath` RUNS executables and scripts rather than showing a
    // viewer, so a "file" the renderer wrote itself must not be launchable
    // with a single IPC call (that would sidestep the native approval
    // `shell:runCommand` requires — docs/13). The user decides in a native
    // dialog; cancelling is a plain no-op, not an error.
    if (await needsLaunchConfirmation(target)) {
      const approved = await confirmLaunch(
        target,
        BrowserWindow.fromWebContents(event.sender)
      );
      if (!approved) return;
    }
    return openNative(target);
  });

  ipcMain.handle('fs:zipDirectory', (_event, dirPath: string) =>
    zipDirectory(dirPath)
  );

  ipcMain.handle(
    'fs:zipEntries',
    (_event, paths: string[], zipPath: string) => zipEntries(paths, zipPath)
  );
}
