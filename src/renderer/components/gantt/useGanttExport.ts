/**
 * PNG export of the visible Gantt timeline — save / save-as /
 * copy-to-clipboard plus the transient notice Snackbar text.
 *
 * Moved verbatim out of `GanttView.tsx` (docs/19 P3-28). modern-screenshot
 * turns the inner chart-content DOM (the `exportRef` GanttTimeline fills)
 * into a PNG; the dynamic import keeps it out of the test bundle and only
 * loads when the user actually exports.
 *
 * The save / save-as buttons rely on the `exportError` tooltip for failure
 * feedback rather than a notice — the dialog / write result already speaks
 * for itself. Only the clipboard copy records a notice (`exportNotice`).
 */
import { useCallback, useState, type RefObject } from 'react';
import { useTheme } from '@mui/material/styles';
import type { TFunction } from 'i18next';
import {
  useImageExport,
  base64FromDataUrl,
  type ClipboardKind,
} from '-/hooks/useImageExport';

type ImageExportActions = ReturnType<typeof useImageExport>;

export interface UseGanttExportResult {
  /** True while a capture / write is in flight — the toolbar disables
   *  its three export buttons. */
  exporting: boolean;
  /** Last save / save-as failure — the toolbar swaps its tooltips to
   *  `ganttExportFail`. */
  exportError: string | null;
  handleSave: ImageExportActions['handleSave'];
  handleSaveAs: ImageExportActions['handleSaveAs'];
  /** Copies the visible chart and records the outcome as `exportNotice`
   *  (image vs base64 fallback vs the failure message). */
  onCopyToClipboard: () => Promise<void>;
  exportNotice: string | null;
  clearExportNotice: () => void;
}

export function useGanttExport(
  exportRef: RefObject<HTMLDivElement | null>,
  t: TFunction
): UseGanttExportResult {
  const theme = useTheme();
  const capture = useCallback(async () => {
    if (!exportRef.current) return null;
    const { domToPng } = await import('modern-screenshot');
    const dataUrl = await domToPng(exportRef.current, {
      backgroundColor: theme.palette.background.default,
    });
    return base64FromDataUrl(dataUrl);
  }, [exportRef, theme.palette.background.default]);
  const {
    saving: exporting,
    error: exportError,
    handleSave,
    handleSaveAs,
    handleCopyToClipboard,
  } = useImageExport({
    capture,
    prefix: 'whale-gantt',
  });
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const onCopyToClipboard = useCallback(async () => {
    try {
      const kind: ClipboardKind = await handleCopyToClipboard();
      setExportNotice(kind === 'image' ? t('ganttExportCopied') : t('ganttExportCopiedAsBase64'));
    } catch (e) {
      setExportNotice(e instanceof Error ? e.message : String(e));
    }
  }, [handleCopyToClipboard, t]);
  const clearExportNotice = useCallback(() => setExportNotice(null), []);

  return {
    exporting,
    exportError,
    handleSave,
    handleSaveAs,
    onCopyToClipboard,
    exportNotice,
    clearExportNotice,
  };
}
