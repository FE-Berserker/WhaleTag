import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector } from 'react-redux';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useDirectoryContentContext } from '-/hooks/DirectoryContentContextProvider';
import { useDirectoryTreeRefresh } from '-/hooks/DirectoryTreeRefreshContextProvider';
import type { RootState } from '-/reducers';
import { notifyApp } from '-/services/app-notice';
import { ipcApi } from '-/services/ipc-api';
import type { MetadataRetry, MetadataRetryList, MoveCopyCheck } from '../../shared/ipc-types';

const copyMessages: Record<MoveCopyCheck, string> = {
  owned: 'moveCopyOwned', checking: 'moveCopyChecking', missing: 'moveCopyMissing', incomplete: 'moveCopyIncomplete',
  matching: 'moveCopyMatching', changed: 'moveCopyChanged', unavailable: 'moveCopyUnavailable',
};

/** A toast can expire before a busy disk or network share is available again.
 * Keep the remaining items accessible across directories and renderer reloads. */
export default function MetadataRetryBar() {
  const { t } = useTranslation();
  const { refresh } = useDirectoryContentContext();
  const { refreshTree } = useDirectoryTreeRefresh();
  const stages = useSelector((s: RootState) => s.workflow?.stages);
  const [items, setItems] = useState<MetadataRetry[]>([]);
  const [storageError, setStorageError] = useState<MetadataRetryList['storageError']>();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const reload = useCallback(() => {
    const request = ++generation.current;
    void ipcApi.listMetadataRetries().then(({ items: next, storageError: issue }) => {
      if (request !== generation.current) return;
      setStorageError(issue);
      setItems(next);
      if (!next.length) setExpanded(false);
      else if (next.some((item) => item.cleanupSource || (item.status !== 'pending' && item.status !== 'running'))) setExpanded(true);
    }).catch((error) => {
      console.warn('[metadata] cannot read pending items', error);
      notifyApp(t('metadataRetryError'), 'error');
    });
  }, [t]);

  useEffect(() => {
    const unsubscribe = ipcApi.onMetadataRetriesChanged(reload);
    reload();
    return unsubscribe;
  }, [reload]);

  const warning = storageError && (
    <Alert severity="error">{t(storageError === 'read' ? 'metadataRetryLoadError' : 'metadataRetrySaveError')}</Alert>
  );
  if (!items.length) return warning ?? null;
  const cleanups = items.filter((item) => item.cleanupSource);
  const checks = cleanups.filter((item) => item.copyCheck && item.copyCheck !== 'owned');
  const verified = cleanups.length - checks.length;
  const tags = items.filter((item) => !item.cleanupSource);
  const actionable = tags.filter((item) => item.status !== 'review');
  const disabled = busy || items.some((item) => item.status === 'running');
  const run = async (selected: MetadataRetry[], discard = false) => {
    setBusy(true);
    try {
      if (discard) {
        await ipcApi.discardMetadataRetry(selected[0].id);
      } else if (selected.length === 1 && selected[0].cleanupSource) {
        const result = await ipcApi.resumeMoveCleanup(
          selected[0].id, (stages ?? []).map(({ value }) => value)
        );
        if (!result) return;
        notifyApp(t(result.metadataSynced ? 'moveCleanupDone' : 'moveCleanupTagsPending'), 'info');
        refreshTree();
        await refresh();
      } else {
        const count = await ipcApi.retryMetadata(
          selected.map(({ id }) => id), (stages ?? []).map(({ value }) => value)
        );
        if (count) {
          notifyApp(t('metadataRetryDone', { synced: count }), 'info');
          refreshTree();
          await refresh();
        }
      }
    } catch (error) {
      console.warn('[metadata] cannot update pending items', error);
      notifyApp(t(!discard && selected[0]?.cleanupSource ? 'moveCleanupStopped' : 'metadataRetryError'), 'error');
    } finally {
      setBusy(false);
      reload();
    }
  };

  return (
    <>
    {warning}
    <Alert severity="warning" data-testid="metadata-retry" sx={{
      flexShrink: 0, py: 0, alignItems: 'baseline',
      '& .MuiAlert-message': { flex: 1, minWidth: 0, py: 0.5 },
    }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
        <Typography variant="body2" sx={{ flex: 1 }}>
          {checks.length > 0 && t('moveCopyPending', { pending: checks.length })}
          {verified > 0 && ' ' + t('moveCleanupPending', { pending: verified })}
          {tags.length > 0 && ' ' + t('metadataRetryPending', { pending: tags.length })}
        </Typography>
        <Button size="small" color="inherit" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>
          {t(expanded ? 'collapse' : 'expand')}
        </Button>
        {checks.length > 0 && (
          <Button size="small" color="inherit" disabled={disabled} onClick={reload}>
            {t('moveCopyRecheck')}
          </Button>
        )}
        {actionable.length > 0 && (
          <Button size="small" disabled={disabled} onClick={() => void run(actionable)}>
            {t(actionable.length === 1 ? 'metadataRetryOne' : 'metadataRetryAll')}
          </Button>
        )}
      </Box>
      {expanded && (
        <Box sx={{ maxHeight: '25vh', overflow: 'auto' }}>
          {!storageError && actionable.length > 0 && <Typography variant="caption">{t('metadataRetryHint')}</Typography>}
          {cleanups.map((item) => (
            <Box key={item.id} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
              <Box sx={{ flex: 1, minWidth: 180 }}>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  {item.cleanupSource} → {item.target}
                </Typography>
                <Typography variant="caption">
                  {t(item.copyCheck ? copyMessages[item.copyCheck]
                    : item.status === 'failed' ? 'moveCleanupStopped' : 'moveCleanupHint')}
                </Typography>
              </Box>
              <Button size="small" color="inherit" disabled={disabled} onClick={() => void run([item], true)}>
                {t('moveCleanupDismiss')}
              </Button>
              {(!item.copyCheck || item.copyCheck === 'owned') && (
                <Button size="small" disabled={disabled} onClick={() => void run([item])}>
                  {t('moveCleanupResume')}
                </Button>
              )}
            </Box>
          ))}
          {tags.map((item) => (
            <Box key={item.id} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{item.target}</Typography>
                {item.status === 'review' && <Typography variant="caption">{t('metadataRetryReview')}</Typography>}
                {item.status === 'sourceAccess' && <Typography variant="caption">{t('metadataRetrySourceAccess')}</Typography>}
                {item.status === 'changed' && <Typography variant="caption">{t('metadataRetryChanged')}</Typography>}
                {item.status === 'failed' && <Typography variant="caption">{t('metadataRetryFailed')}</Typography>}
              </Box>
              <Button size="small" color="inherit" disabled={disabled} onClick={() => void run([item], true)}>
                {t('metadataRetryDismiss')}
              </Button>
              {actionable.length > 1 && item.status !== 'review' && (
                <Button size="small" disabled={disabled} onClick={() => void run([item])}>{t('retry')}</Button>
              )}
            </Box>
          ))}
        </Box>
      )}
    </Alert>
    </>
  );
}
