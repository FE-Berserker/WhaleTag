import { ipcMain } from 'electron';
import {
  getThumbnail,
  loadFolderThumbnail,
  loadFolderBackground,
  setFolderThumbnail,
  setFolderBackground,
  clearFolderThumbnail,
  clearFolderBackground,
} from '../thumbnail';
import { assertWithinAllowedRoot, assertWritable } from '../allowed-roots';
import { isPickedFile } from '../picked-sources';

/**
 * Thumbnail handlers (`thumbnail:*`): single-file + folder thumbnails and
 * backgrounds. Split out of the old god-registrar `ipc.ts` (docs/01 §12) —
 * behavior is verbatim.
 */

function assertPickedSource(sourcePath: string): void {
  if (!isPickedFile(sourcePath)) {
    throw new Error('Refused: image source was not picked by the user');
  }
}

export function registerThumbnailHandlers(): void {
  // ---- Image thumbnails (`.whale/thumbs/<file>.jpg`) ----
  // One channel for "cached, else generate, then load": the renderer used to
  // issue three IPCs per uncached cell and every one re-ran the guard.
  ipcMain.handle('thumbnail:get', (_event, filePath: string) => {
    assertWithinAllowedRoot(filePath); // reads <dir>/.whale/thumbs/, may write one
    return getThumbnail(filePath);
  });

  // ---- Folder thumbnails / backgrounds (`.whale/wst.jpg` / `.whale/wsb.jpg`) ----
  ipcMain.handle('thumbnail:loadFolder', (_event, dirPath: string) => {
    assertWithinAllowedRoot(dirPath);
    return loadFolderThumbnail(dirPath);
  });
  ipcMain.handle('thumbnail:loadFolderBackground', (_event, dirPath: string) => {
    assertWithinAllowedRoot(dirPath);
    return loadFolderBackground(dirPath);
  });
  // A set/clear rewrites `.whale/` inside the folder, so a read-only location
  // refuses it like every other metadata write. The `sourcePath` of a set may
  // live outside every location — but only because the user picked it in the
  // native image dialog: main hands that path to the renderer and accepts it
  // back once (picked-sources.ts). A source the renderer names on its own is
  // refused, whatever it points to.
  ipcMain.handle(
    'thumbnail:setFolderThumbnail',
    (_event, dirPath: string, sourcePath: string) => {
      assertWithinAllowedRoot(dirPath);
      assertWritable(dirPath);
      assertPickedSource(sourcePath);
      return setFolderThumbnail(dirPath, sourcePath);
    }
  );
  ipcMain.handle(
    'thumbnail:setFolderBackground',
    (_event, dirPath: string, sourcePath: string) => {
      assertWithinAllowedRoot(dirPath);
      assertWritable(dirPath);
      assertPickedSource(sourcePath);
      return setFolderBackground(dirPath, sourcePath);
    }
  );
  ipcMain.handle(
    'thumbnail:clearFolderThumbnail',
    (_event, dirPath: string) => {
      assertWithinAllowedRoot(dirPath);
      assertWritable(dirPath);
      return clearFolderThumbnail(dirPath);
    }
  );
  ipcMain.handle(
    'thumbnail:clearFolderBackground',
    (_event, dirPath: string) => {
      assertWithinAllowedRoot(dirPath);
      assertWritable(dirPath);
      return clearFolderBackground(dirPath);
    }
  );
}
