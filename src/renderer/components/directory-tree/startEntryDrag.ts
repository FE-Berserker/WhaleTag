import type { DragEvent } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import { ipcApi } from '-/services/ipc-api';

/** Shared drag-start handler for files AND folders. Triggers a native OS drag
 *  via `ipcApi.startFileDrag` (so the OS knows the dropped item is a real
 *  file/folder) and dispatches a window CustomEvent with the metadata the
 *  open extension needs — the sandboxed iframe can't read the dropped File's
 *  path itself, so the host side supplies it via `whale:extdrag-start`.
 *  We deliberately do NOT signal drag-end: starting a native OS drag fires the
 *  element's HTML5 dragend immediately, which would clear the path before the
 *  drop. The extension clears it on drop or via a safety timeout. */
export function startEntryDrag(entry: DirEntry) {
  return (e: DragEvent) => {
    e.preventDefault();
    // Fire-and-forget IPC (returns void at the bridge layer); the extension
    // clears the pending path on drop or via its safety timeout.
    ipcApi.startFileDrag(entry.path);
    window.dispatchEvent(
      new CustomEvent('whale:extdrag-start', {
        detail: {
          path: entry.path,
          name: entry.name,
          isDirectory: !!entry.isDirectory,
        },
      })
    );
  };
}
