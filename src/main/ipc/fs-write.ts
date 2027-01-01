import { fileURLToPath } from 'url';
import { app, BrowserWindow, dialog, shell, type IpcMainInvokeEvent } from 'electron';
import { typedHandle } from './typed';
import { assertWithinAllowedRoot, getRawAllowedRoots } from '../allowed-roots';
import { syncIndexAfterWrite } from '../index-write-sync';
import { resumeMoveCleanup } from '../services/metadata-retry';
import { moveCleanupPrompt } from '../move-cleanup-prompt';
import { confirmLaunch, needsLaunchConfirmation } from '../executable-launch';
import {
  authorizePermanentDelete,
  confirmPermanentDelete,
  grantPermanentDeleteConsent,
} from '../permanent-delete';
import {
  assertDeletable,
  copyEntry,
  createDirectory,
  createTextFile,
  deletePath,
  importExternal,
  moveEntry,
  refreshMovedCaches,
  renameEntry,
  writeBinaryFile,
  writeTextFile,
  zipDirectory,
  zipEntries,
} from '../services/fs-write';
import { isTrashAvailable } from '../services/trash-support';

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

type InvokeEvent = IpcMainInvokeEvent;

/** The renderer asking; `-1` when the event carries no sender (tests). */
function senderIdOf(event: InvokeEvent): number {
  return event.sender?.id ?? -1;
}

/** The window to parent a native prompt to, if the sender still has one. */
function requestingWindow(event: InvokeEvent): BrowserWindow | null {
  return event.sender ? BrowserWindow.fromWebContents(event.sender) : null;
}

export function registerFsWriteHandlers(): void {
  typedHandle(
    'fs:rename',
    (_event, oldPath: string, newPath: string) => renameEntry(oldPath, newPath)
  );

  typedHandle(
    'fs:move',
    (_event, oldPath: string, newPath: string) => moveEntry(oldPath, newPath)
  );

  typedHandle('fs:resumeMoveCleanup', async (event, id, workflow) => {
    if (typeof id !== 'string' || !Array.isArray(workflow) || !workflow.every((s) => typeof s === 'string')) {
      throw new Error('Refused: invalid cleanup request');
    }
    const result = await resumeMoveCleanup(id, workflow, async (source, target) => {
      const options = moveCleanupPrompt(app.getLocale(), source, target);
      const win = requestingWindow(event);
      const answer = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
      return answer.response === 1;
    });
    if (!result) return null;
    const { source, target, metadataSynced } = result;
    await refreshMovedCaches(source, target);
    await syncIndexAfterWrite([source, target], getRawAllowedRoots());
    return { metadataSynced };
  });

  typedHandle(
    'fs:copy',
    (_event, sourcePath: string, destPath: string) => copyEntry(sourcePath, destPath)
  );

  typedHandle(
    'fs:importExternal',
    (_event, sources: string[], destDir: string) =>
      importExternal(sources, destDir)
  );

  // Permanent deletion needs the user's own answer in a NATIVE dialog: the
  // in-app confirm is renderer code, and this handler erases a whole tree on
  // one call. The renderer normally asks first (`fs:confirmPermanentDelete`)
  // and registers a single-use consent per path; a delete without one prompts
  // here, so no code path can erase anything unattended (docs/13).
  typedHandle(
    'fs:delete',
    async (event, targetPath: string, useTrash = true) => {
      if (!useTrash) {
        // Refusals come first: the user is never asked about a path that
        // would be refused anyway.
        assertDeletable(targetPath);
        await authorizePermanentDelete(
          senderIdOf(event),
          targetPath,
          requestingWindow(event)
        );
      }
      return deletePath(targetPath, useTrash);
    }
  );

  typedHandle('fs:confirmPermanentDelete', async (event, paths: string[]) => {
    const approved = await confirmPermanentDelete(
      paths,
      requestingWindow(event)
    );
    if (approved) grantPermanentDeleteConsent(senderIdOf(event), paths);
    return approved;
  });

  // Whether every given path sits on a volume with an OS Recycle Bin (Windows:
  // network shares and removable drives have none). Pure drive-type lookup —
  // no existence probe — so the renderer can word its delete confirm before
  // the operation instead of discovering the refusal afterwards.
  typedHandle('fs:trashAvailable', async (_event, paths: string[]) => {
    for (const target of paths) {
      if (!(await isTrashAvailable(target))) return false;
    }
    return true;
  });

  typedHandle('fs:mkdir', (_event, dirPath: string) =>
    createDirectory(dirPath)
  );

  typedHandle(
    'fs:createTextFile',
    (_event, filePath: string, content: string) =>
      createTextFile(filePath, content)
  );

  typedHandle(
    'fs:writeTextFile',
    (_event, filePath: string, content: string) =>
      writeTextFile(filePath, content)
  );

  typedHandle(
    'fs:writeBinaryFile',
    (_event, filePath: string, base64: string) =>
      writeBinaryFile(filePath, base64)
  );

  // Read/exec-side confinement (docs/13 §10): extensions' `openLinkExternally`
  // (non-http) and `openNative` messages funnel here; the OS handler must not
  // be launchable on paths outside configured locations. `file://` URLs are
  // converted to a filesystem path BEFORE the check.
  typedHandle('fs:openNative', async (event, targetPath: string) => {
    const target = openTargetPath(targetPath);
    assertWithinAllowedRoot(target);
    // `shell.openPath` RUNS executables and scripts rather than showing a
    // viewer, so a "file" the renderer wrote itself must not be launchable
    // with a single IPC call (that would sidestep the native approval
    // `shell:runCommand` requires — docs/13). The user decides in a native
    // dialog; cancelling is a plain no-op, not an error.
    if (await needsLaunchConfirmation(target)) {
      const approved = await confirmLaunch(target, requestingWindow(event));
      if (!approved) return 'cancelled' as const;
    }
    await openNative(target);
    return 'opened' as const;
  });

  typedHandle('fs:zipDirectory', (_event, dirPath: string) =>
    zipDirectory(dirPath)
  );

  typedHandle(
    'fs:zipEntries',
    (_event, paths: string[], zipPath: string) => zipEntries(paths, zipPath)
  );
}
