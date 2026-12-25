import { dialog } from 'electron';
import path from 'path';
import { assertNotProtectedDir, assertWithinAllowedRoot } from '../allowed-roots';
import { rememberPickedRoot } from '../known-roots';
import { rememberPickedFile } from '../picked-sources';
import { typedHandle } from './typed';
import { semanticEntryEndpointFromPath } from '../semantic-relations';

/**
 * Native file/folder dialog handlers (`dialog:*`). Split out of the old
 * god-registrar `ipc.ts` (docs/01 §12) — behavior is verbatim.
 */

/** Shows the native "select folder" dialog. Returns null if cancelled. */
async function openDirectoryDialog(): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const picked = result.filePaths[0];
  // Provenance for the location guard (known-roots.ts): only directories the
  // user picked here become registrable locations.
  rememberPickedRoot(picked);
  return picked;
}

/** Shows the native "select image file" dialog. Returns null if cancelled. */
async function openImageFileDialog(): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [
      { name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const picked = result.filePaths[0];
  // Provenance for `thumbnail:setFolderThumbnail` / `setFolderBackground`:
  // this is the only way an image outside every location becomes a usable
  // source (picked-sources.ts).
  rememberPickedFile(picked, 'image-source');
  return picked;
}

/**
 * The folder a "Save as…" dialog opens on is suggested by the renderer. Any
 * folder outside the locations is fair game — that is what the dialog is for
 * — but not the app's own data folder: the prompt would ask the user to
 * confirm overwriting the known-roots trust record or the persisted store,
 * and `fs:writeTextFile` would refuse only afterwards. Refuse before the
 * prompt, as the permanent-delete path check does.
 */
function assertSaveDialogDefaultPath(defaultPath: string): void {
  assertNotProtectedDir(defaultPath);
}

export function registerDialogHandlers(): void {
  typedHandle('dialog:openDirectory', () => openDirectoryDialog());
  typedHandle('dialog:openImageFile', () => openImageFileDialog());

  typedHandle('dialog:openSemanticPath', async (_event, locationRoot, kind) => {
    assertWithinAllowedRoot(locationRoot);
    if (kind !== 'file' && kind !== 'directory') throw new Error('Unknown semantic path kind');
    const result = await dialog.showOpenDialog({
      defaultPath: locationRoot,
      properties: [kind === 'file' ? 'openFile' : 'openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return (await semanticEntryEndpointFromPath(locationRoot, result.filePaths[0], kind)).path;
  });

  typedHandle(
    'dialog:saveImage',
    async (_event, defaultPath) => {
      assertSaveDialogDefaultPath(defaultPath);
      const result = await dialog.showSaveDialog({
        defaultPath,
        filters: [
          {
            name: 'Images',
            extensions: ['jpg', 'jpeg', 'png', 'webp', 'tiff', 'tif', 'avif'],
          },
        ],
      });
      const picked = result.canceled || !result.filePath ? null : result.filePath;
      // "Save image as…": the one path outside every location the renderer is
      // allowed to write to, and only because the user named it here
      // (`fs:writeBinaryFile` checks the grant, picked-sources.ts).
      if (picked) rememberPickedFile(picked, 'image-export');
      return picked;
    }
  );

  typedHandle('dialog:saveText', async (_event, defaultPath) => {
    assertSaveDialogDefaultPath(defaultPath);
    const result = await dialog.showSaveDialog({
      defaultPath,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    let picked = result.canceled || !result.filePath ? null : result.filePath;
    if (picked) {
      const extension = path.extname(picked);
      // No extension — or a bare trailing dot, which `extname` reports as
      // "." — takes the filter's extension; any other one is refused.
      if (extension === '' || extension === '.') {
        picked = `${picked.slice(0, picked.length - extension.length)}.json`;
      }
      if (path.extname(picked).toLowerCase() !== '.json') throw new Error('Export path must use the .json extension');
    }
    if (picked) rememberPickedFile(picked, 'text-export');
    return picked;
  });
}
