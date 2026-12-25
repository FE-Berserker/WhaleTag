import { useCallback, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { Theme } from '@mui/material/styles';
import type { TFunction } from 'i18next';
import type ReactECharts from 'echarts-for-react';
import { base64FromDataUrl, useImageExport } from '-/hooks/useImageExport';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { useDirectoryUI } from '-/hooks/DirectoryContentContextProvider';
import { ipcApi } from '-/services/ipc-api';
import { joinPath } from '-/services/path-util';

export function useKnowledgeGraphExport({
  chartRef,
  theme,
  locationId,
  setNotice,
  t,
  getJson,
}: {
  chartRef: RefObject<ReactECharts | null>;
  theme: Theme;
  locationId: string | undefined;
  setNotice: Dispatch<SetStateAction<string | null>>;
  t: TFunction;
  getJson: () => string;
}) {
  const { currentDirectoryPath } = useCurrentLocationContext();
  const { refresh } = useDirectoryUI();
  const [jsonSaving, setJsonSaving] = useState(false);
  const { saving, error, clearError, handleSave, handleSaveAs, handleCopyToClipboard } = useImageExport({
    capture: useCallback(async () => {
      const chart = chartRef.current?.getEchartsInstance();
      if (!chart) return null;
      const url = chart.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: theme.palette.background.paper,
      });
      return base64FromDataUrl(url);
    }, [chartRef, theme]),
    prefix: `knowledge-graph-${locationId ?? 'default'}`,
  });

  const copy = useCallback(async () => {
    try {
      const kind = await handleCopyToClipboard();
      setNotice(kind === 'image' ? t('kgCopied') : t('kgCopiedAsBase64'));
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
    }
  }, [handleCopyToClipboard, setNotice, t]);

  const exportJson = useCallback(async () => {
    if (!currentDirectoryPath || jsonSaving) return;
    setJsonSaving(true);
    try {
      const content = getJson();
      const defaultPath = joinPath(currentDirectoryPath, `knowledge-graph-${locationId ?? 'default'}-${Date.now()}.json`);
      const destPath = await ipcApi.saveTextDialog(defaultPath);
      if (!destPath) return;
      await ipcApi.writeTextFile(destPath, content);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
      return;
    } finally {
      setJsonSaving(false);
    }
    // The file is on disk from here on, so the export counts as done. The list
    // refresh that follows only shows the new file; the list reports its own
    // failures, and they must not be shown as a failed export.
    setNotice(t('kgJsonExported'));
    await refresh().catch(() => undefined);
  }, [currentDirectoryPath, getJson, jsonSaving, locationId, refresh, setNotice, t]);

  return { saving, jsonSaving, error, clearError, handleSave, handleSaveAs, copy, exportJson };
}
