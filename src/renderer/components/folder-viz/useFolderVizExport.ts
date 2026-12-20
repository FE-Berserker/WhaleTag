import { useCallback, useState } from 'react';
import type { RefObject } from 'react';
import type ReactECharts from 'echarts-for-react';
import type { TFunction } from 'i18next';
import { useImageExport, base64FromDataUrl, type ClipboardKind } from '-/hooks/useImageExport';

export interface FolderVizExportInput {
  chartRef: RefObject<ReactECharts>;
  t: TFunction;
  /** `theme.palette.background.paper` — background of the captured PNG. */
  paperBackground: string;
}

/**
 * Save / save-as / copy-to-clipboard for the folder chart, plus the transient
 * notice Snackbar text. `setNotice` is also handed to the node actions so
 * right-click failures (reveal, folder thumbnail, native open) share the same
 * toast.
 */
export function useFolderVizExport({ chartRef, t, paperBackground }: FolderVizExportInput) {
  const getChartDataUrl = useCallback((): string | null => {
    const instance = chartRef.current?.getEchartsInstance();
    if (!instance) return null;
    return instance.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: paperBackground,
    });
  }, [chartRef, paperBackground]);

  // P2-3: shared save/save-as/copy-to-clipboard flow. The hook owns its own
  // `saving` / `error` so we rename to `exportError` (the view has a local
  // `error` that surfaces revealPath / setFolderThumbnail failures).
  const {
    saving,
    error: exportError,
    handleSave,
    handleSaveAs,
    handleCopyToClipboard,
  } = useImageExport({
    capture: useCallback(async () => {
      const url = getChartDataUrl();
      return url ? base64FromDataUrl(url) : null;
    }, [getChartDataUrl]),
    prefix: 'folder-viz',
  });

  // P2-3: copy-to-clipboard notice (mirrors TagCloud / Calendar). Tailored
  // message for image vs base64-fallback so the user knows what landed.
  const [notice, setNotice] = useState<string | null>(null);
  const onCopyToClipboard = useCallback(async () => {
    try {
      const kind: ClipboardKind = await handleCopyToClipboard();
      setNotice(kind === 'image' ? t('folderVizCopied') : t('folderVizCopiedAsBase64'));
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  }, [handleCopyToClipboard, t]);

  return {
    saving,
    exportError,
    handleSave,
    handleSaveAs,
    onCopyToClipboard,
    notice,
    setNotice,
  };
}
