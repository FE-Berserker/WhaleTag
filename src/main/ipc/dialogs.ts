import { dialog } from 'electron';
import { rememberPickedRoot } from '../known-roots';
import { rememberPickedFile } from '../picked-sources';
import { typedHandle } from './typed';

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
  rememberPickedFile(picked);
  return picked;
}

export function registerDialogHandlers(): void {
  typedHandle('dialog:openDirectory', () => openDirectoryDialog());
  typedHandle('dialog:openImageFile', () => openImageFileDialog());

  typedHandle(
    'dialog:saveImage',
    async (_event, defaultPath) => {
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
      if (picked) rememberPickedFile(picked);
      return picked;
    }
  );
}
