import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { TFunction } from 'i18next';
import type { Theme } from '@mui/material/styles';
import type ReactECharts from 'echarts-for-react';
import { useImageExport, base64FromDataUrl } from '-/hooks/useImageExport';

/**
 * Saves and copies the chart as a PNG: the chart's data URL, stripped of its
 * prefix, is what `useImageExport` hands around; saving and saving-as are its
 * actions, and the clipboard copy turns its two outcomes into the notice
 * text. Scoped to the location so two locations' exported clouds don't
 * overwrite each other in the same directory (P2-5).
 */
export function useTagCloudExport({
  chartRef,
  theme,
  locationId,
  setNotice,
  t,
}: {
  chartRef: RefObject<ReactECharts | null>;
  /** Read for the export background color. */
  theme: Theme;
  locationId: string | undefined;
  setNotice: Dispatch<SetStateAction<string | null>>;
  t: TFunction;
}) {
  const getChartDataUrl = useCallback((): string | null => {
    const instance = chartRef.current?.getEchartsInstance();
    if (!instance) return null;
    return instance.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: theme.palette.background.paper,
    });
  }, [chartRef, theme]);

  const {
    saving,
    error,
    handleSave,
    handleSaveAs,
    handleCopyToClipboard,
  } = useImageExport({
    capture: useCallback(async () => {
      const url = getChartDataUrl();
      return url ? base64FromDataUrl(url) : null;
    }, [getChartDataUrl]),
    // P2-5: scope the auto-generated filename to the location so two locations'
    // exported clouds don't overwrite each other in the same directory.
    prefix: `tag-cloud-${locationId ?? 'default'}`,
  });

  // P1-7: copy-to-clipboard with tailored notice. The hook returns 'image'
  // when the structured clipboard accepted the PNG blob, or 'text' when we
  // fell back to a base64 string — surface a different message for each so the
  // user knows whether they got a real image or something to paste manually.
  const onCopyToClipboard = useCallback(async () => {
    try {
      const kind = await handleCopyToClipboard();
      setNotice(kind === 'image' ? t('tagCloudCopied') : t('tagCloudCopiedAsBase64'));
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    }
  }, [handleCopyToClipboard, setNotice, t]);

  return { saving, error, handleSave, handleSaveAs, onCopyToClipboard };
}
