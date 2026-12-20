import { useEffect } from 'react';
import type { HostMessage } from '../../../shared/extension-types';
import { isImageFile } from '../../../shared/whale-meta';

/**
 * Forwards the renderer drag lifecycle into the iframe so the editor can
 * show (and clear) its drop overlay: the directory-tree drag events and the
 * window-wide `dragend` catch-all.
 */
export function useExternalDragForward({
  postToExtension,
}: {
  postToExtension: (message: HostMessage) => void;
}) {
  // Forward directory-tree drags (dispatched as window CustomEvents) into the
  // iframe so the editor knows the dragged file's path on drop.
  useEffect(() => {
    const onStart = (e: Event) => {
      const detail = (e as CustomEvent<{
        path: string;
        name: string;
        isDirectory?: boolean;
      }>).detail;
      if (!detail) return;
      const isDirectory = !!detail.isDirectory;
      postToExtension({
        type: 'externalDrag',
        active: true,
        path: detail.path,
        name: detail.name,
        isImage: !isDirectory && isImageFile(detail.name),
        isDirectory,
      });
    };
    const onEnd = () => postToExtension({ type: 'externalDrag', active: false });
    window.addEventListener('whale:extdrag-start', onStart);
    window.addEventListener('whale:extdrag-end', onEnd);
    return () => {
      window.removeEventListener('whale:extdrag-start', onStart);
      window.removeEventListener('whale:extdrag-end', onEnd);
    };
  }, [postToExtension]);

  // Catch-all dragend listener. The previous design relied on a custom
  // `whale:extdrag-end` event from DirectoryTree, but DirectoryTree never
  // dispatches it (starting a native OS drag fires the source's HTML5
  // dragend immediately, which is what we listen to here). Without this,
  // any drop that lands outside the iframe's overlay — on the toolbar, on
  // the wrapper's edge, on the sidebar — never tells the iframe to clear
  // its overlay, and the orange dashed box stays for the full 15 s safety
  // timer. Listening at window catches dragend from ANY source element in
  // the main renderer (toolbar rows, sidebar entries, breadcrumb, etc.) and
  // forwards a single "release" signal to the iframe. The iframe's own
  // fileEmbed handler runs in parallel if the drop actually landed on the
  // overlay — that path still inserts the cell correctly because we don't
  // clear `externalDragRef` on this signal (see app.tsx externalDrag
  // listener for the "stale ref is harmless" reasoning).
  useEffect(() => {
    const onDragEnd = () => {
      postToExtension({ type: 'externalDrag', active: false });
    };
    window.addEventListener('dragend', onDragEnd);
    return () => window.removeEventListener('dragend', onDragEnd);
  }, [postToExtension]);
}
