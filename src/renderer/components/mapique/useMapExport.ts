import { useCallback } from 'react';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import type { WhaleLocation } from '../../../shared/ipc-types';
import { ipcApi } from '-/services/ipc-api';
import { useImageExport, type ClipboardKind } from '-/hooks/useImageExport';
import type { MapiqueNotice } from './constants';

export interface MapExportParams {
  mapWrapperRef: RefObject<HTMLDivElement>;
  /** The active location; `null` outside any location. Its id names the export file. */
  currentLocation: Pick<WhaleLocation, 'id'> | null;
  setNotice: (notice: MapiqueNotice | null) => void;
}

export interface MapExport {
  saving: boolean;
  error: string | null;
  handleSave: () => Promise<void>;
  handleSaveAs: () => Promise<void>;
  onCopyToClipboard: () => Promise<void>;
  onCopyCoordinates: (lat: number, lng: number) => Promise<void>;
}

/**
 * H.26 P0-1 / P1-4: save / save-as / copy the rendered map as an image, and
 * copy a lat/lng pair to the clipboard. Extracted from `MapiqueView.tsx`
 * (docs/19 P3-30); the body is unchanged.
 */
export function useMapExport({ mapWrapperRef, currentLocation, setNotice }: MapExportParams): MapExport {
  const { t } = useTranslation();

  const captureMap = useCallback(async (): Promise<string | null> => {
    const el = mapWrapperRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return ipcApi.captureRegion({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
  }, [mapWrapperRef]);

  const {
    saving,
    error,
    handleSave,
    handleSaveAs,
    handleCopyToClipboard,
  } = useImageExport({
    capture: captureMap,
    prefix: `mapique-${currentLocation?.id ?? 'default'}`,
  });

  // H.26 P1-4: copy the rendered map image to the clipboard. The hook tells us
  // whether the OS accepted a real PNG blob or whether we fell back to base64.
  const onCopyToClipboard = useCallback(async () => {
    try {
      const kind: ClipboardKind = await handleCopyToClipboard();
      setNotice({ message: kind === 'image' ? t('tagCloudCopied') : t('tagCloudCopiedAsBase64') });
    } catch (e) {
      setNotice({ message: e instanceof Error ? e.message : String(e) });
    }
  }, [handleCopyToClipboard, t, setNotice]);

  // H.26 P0-1: copy coordinates to the OS clipboard and surface a notice.
  const onCopyCoordinates = useCallback(
    async (lat: number, lng: number) => {
      try {
        await navigator.clipboard.writeText(`${lat.toFixed(6)}, ${lng.toFixed(6)}`);
        setNotice({ message: t('mapiqueCopiedCoordinates') });
      } catch (e) {
        setNotice({ message: e instanceof Error ? e.message : String(e) });
      }
    },
    [t, setNotice]
  );

  return { saving, error, handleSave, handleSaveAs, onCopyToClipboard, onCopyCoordinates };
}
