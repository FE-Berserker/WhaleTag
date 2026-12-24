import path from 'path';
import { statSync } from 'fs';
import { BrowserWindow, dialog } from 'electron';

import type { ClipboardImportResult } from '../../shared/ipc-types';
import {
  assertWithinAllowedRoot,
  isDeviceNamespacePath,
} from '../allowed-roots';
import { assertNotMetaDirPath, importExternal } from '../services/fs-write';
import { windowsFileClipboard } from '../services/file-clipboard';
import { typedHandle } from './typed';

/**
 * The renderer can name Whale-owned sources to copy OUT, but it can never
 * supply an OS clipboard source to copy IN. Main reads that list at paste time
 * and hands it straight to the same importer used by native file drops.
 */
export function registerFileClipboardHandlers(): void {
  typedHandle('clipboard:writeFiles', async (_event, paths) => {
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      paths.length > 10_000 ||
      paths.some((entry) => typeof entry !== 'string' || !path.isAbsolute(entry))
    ) {
      throw new Error('Invalid file clipboard paths');
    }
    for (const source of paths) {
      assertNotMetaDirPath(source);
      // This gate performs its lexical check before realpath, so an untrusted
      // UNC path cannot trigger SMB authentication merely by being stat'ed.
      await assertWithinAllowedRoot(source);
      statSync(source);
    }
    // Keep the existing app-local clipboard usable on other platforms.
    if (process.platform === 'win32') {
      await windowsFileClipboard.writePaths(paths);
    }
  });

  typedHandle('clipboard:hasFiles', async () => {
    if (process.platform !== 'win32') return false;
    try {
      return (await readClipboardSources()).length > 0;
    } catch {
      return false;
    }
  });

  typedHandle(
    'clipboard:importFiles',
    async (event, destDir, preferInternal): Promise<ClipboardImportResult> => {
      if (process.platform !== 'win32') return { kind: 'empty' };
      const sources = await readClipboardSources();
      if (sources.length === 0) return { kind: 'empty' };
      // Same-directory app copies use copyEntry's "- copy (n)" naming. Tell
      // the renderer to take that path only while the clipboard is unchanged.
      if (preferInternal && windowsFileClipboard.owns(sources)) {
        return { kind: 'internal' };
      }
      assertNotMetaDirPath(destDir);
      await assertWithinAllowedRoot(destDir);
      const windowId = event.sender.id;
      if (confirmingWindows.has(windowId)) return { kind: 'cancelled' };
      confirmingWindows.add(windowId);
      try {
      // Unlike a native File drop, a renderer IPC call is not proof of a user
      // gesture. Require an explicit native approval before granting access to
      // paths outside Whale's locations through the OS clipboard.
      const names = sources.slice(0, 8).map(dialogText);
      const detail = [
        ...names.map((name) => `• ${name}`),
        ...(sources.length > names.length
          ? [`… and ${sources.length - names.length} more`]
          : []),
        '',
        `Destination: ${dialogText(destDir)}`,
      ].join('\n');
      const options: Electron.MessageBoxOptions = {
        type: 'question',
        title: 'Paste files from Windows',
        message: `Paste ${sources.length} item${sources.length === 1 ? '' : 's'} from the Windows clipboard?`,
        detail,
        buttons: ['Paste', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      };
      const owner = BrowserWindow.fromWebContents(event.sender);
      const answer = owner
        ? await dialog.showMessageBox(owner, options)
        : await dialog.showMessageBox(options);
      if (answer.response !== 0) return { kind: 'cancelled' };
      // The modal does not stop other processes. Never approve one visible
      // snapshot and then import a different clipboard owner after confirmation.
      const confirmedSources = await readClipboardSources();
      if (!sameSources(sources, confirmedSources)) return { kind: 'cancelled' };
      const result = await importExternal(
        confirmedSources,
        destDir,
        undefined,
        (source, error) => {
          // Unlike drag/drop, these source paths came from the OS clipboard,
          // not from the renderer. Keep the detailed low-level path out of the
          // bridge while retaining a useful, per-item failure and error code.
          const code = (error as NodeJS.ErrnoException | null)?.code;
          return `${path.basename(source)}: ${code ?? 'copy failed'}`;
        }
      );
      return { kind: 'imported', sourceCount: confirmedSources.length, result };
      } finally {
        confirmingWindows.delete(windowId);
      }
    }
  );
}

/** Lexical only: never touch an external UNC/device path before approval. */
function normalizeClipboardSource(source: string): string {
  if (
    typeof source !== 'string' ||
    !path.isAbsolute(source) ||
    isDeviceNamespacePath(source)
  ) {
    throw new Error('Invalid Windows file clipboard source');
  }
  const resolved = path.resolve(source);
  const name = path.basename(resolved);
  if (resolved === path.parse(resolved).root || !name || name === '.' || name === '..') {
    throw new Error('Invalid Windows file clipboard source');
  }
  assertNotMetaDirPath(resolved);
  return resolved;
}

async function readClipboardSources(): Promise<string[]> {
  return (await windowsFileClipboard.readPaths()).map(normalizeClipboardSource);
}

function sameSources(a: string[], b: string[]): boolean {
  const fold = (value: string) => path.normalize(value).toLowerCase();
  return a.length === b.length && a.every((value, index) => fold(value) === fold(b[index]));
}

function dialogText(value: string): string {
  return Array.from(value, (char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 ? '�' : char;
  })
    .slice(0, 260)
    .join('');
}

// A compromised renderer must not be able to open a stack of native modal
// confirmations. Calls made while this window already has one are cancelled.
const confirmingWindows = new Set<number>();
