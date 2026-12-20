import { useCallback, useEffect, useMemo, useState } from 'react';

import type { DirEntry } from '../../../shared/ipc-types';
import { isImageFile } from '../../../shared/whale-meta';
import type { ExtensionActions } from '-/hooks/ExtensionContextProvider';
import type { CurrentLocationContextValue } from '-/hooks/CurrentLocationContextProvider';
import type { IOActionsContextValue } from '-/hooks/IOActionsContextProvider';
import { selectExtension } from '-/services/extension-dispatch';
import { mediaPlaylist } from '../../domain/gallery';
import type { ShowNotice } from './useFileListNotice';

export interface UseFileListOpenEntryOptions {
  visible: DirEntry[];
  navigateTo: CurrentLocationContextValue['navigateTo'];
  /** The extension dispatch surface (`useExtensionActions()`). */
  extension: Pick<
    ExtensionActions,
    'openWithExtension' | 'registry' | 'userDefaults' | 'enabledOverrides'
  >;
  openNative: IOActionsContextValue['openNative'];
  showNotice: ShowNotice;
}

/**
 * Opening an entry and the full-screen media lightbox (P2 FileList split —
 * moved verbatim out of `FileList.tsx`): the lightbox state, the
 * `whale:open-lightbox` window event, the stable playlists, and `handleOpen`
 * (folder → navigate, image → lightbox, anything else → extension registry
 * with the OS default app as fallback).
 */
export type FileListOpenEntry = ReturnType<typeof useFileListOpenEntry>;

export function useFileListOpenEntry({
  visible,
  navigateTo,
  extension,
  openNative,
  showNotice,
}: UseFileListOpenEntryOptions) {
  const { openWithExtension, registry, userDefaults, enabledOverrides } =
    extension;

  // Full-screen media lightbox state.
  const [lightboxEntry, setLightboxEntry] = useState<DirEntry | null>(null);

  // Allow other UI (the directory tree) to request the lightbox without a ref
  // into FileList: it dispatches a `whale:open-lightbox` CustomEvent whose
  // detail is the DirEntry to show (images only — see openEntryInTab).
  useEffect(() => {
    const handler = (e: Event) => {
      const entry = (e as CustomEvent<DirEntry>).detail;
      if (entry && !entry.isDirectory) setLightboxEntry(entry);
    };
    window.addEventListener('whale:open-lightbox', handler);
    return () => window.removeEventListener('whale:open-lightbox', handler);
  }, []);

  // Keep both playlist identities stable across unrelated FileList renders.
  // MediaLightbox also memoizes its filtered playlist, so this completes the
  // chain instead of rebuilding `mediaPlaylist(visible)` in the JSX body.
  const lightboxPlaylist = useMemo(() => mediaPlaylist(visible), [visible]);
  const lightboxFallbackPlaylist = useMemo(
    () => (lightboxEntry ? [lightboxEntry] : []),
    [lightboxEntry]
  );

  // Images open in MediaLightbox for the zoom / pan / filmstrip single-image
  // preview; everything else dispatches through the extension registry and
  // falls back to the OS default app when no extension claims the type.
  const handleOpen = useCallback((entry: DirEntry) => {
    if (entry.isDirectory) {
      navigateTo(entry.path);
    } else if (isImageFile(entry.name)) {
      setLightboxEntry(entry);
    } else {
      const manifest = selectExtension(entry, {
        registry,
        userDefaults,
        enabledOverrides,
      });
      if (manifest) {
        openWithExtension(entry, manifest).catch((e: unknown) =>
          showNotice(e instanceof Error ? e.message : String(e))
        );
      } else {
        openNative(entry.path).catch((e: unknown) =>
          showNotice(e instanceof Error ? e.message : String(e))
        );
      }
    }
  }, [
    navigateTo,
    setLightboxEntry,
    registry,
    userDefaults,
    enabledOverrides,
    openWithExtension,
    openNative,
    showNotice,
  ]);

  return {
    lightboxEntry,
    setLightboxEntry,
    lightboxPlaylist,
    lightboxFallbackPlaylist,
    handleOpen,
  };
}
