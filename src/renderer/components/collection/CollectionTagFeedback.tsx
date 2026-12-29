import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import CollectionTagFeedbackLegacy, { type LegacyReviewActions } from './CollectionTagFeedbackLegacy';
import type { CollectionTagChange, CollectionTagReport } from './collectionTagTypes';

interface Props extends LegacyReviewActions {
  report: CollectionTagReport;
  legacyPaths?: string[];
  change?: CollectionTagChange;
  restored?: boolean;
  busy: boolean;
  onRetry?: (filePath?: string) => void;
  onRefresh?: () => void;
  onDismiss?: () => void;
}

const PAGE_SIZE = 20;

export default function CollectionTagFeedback({
  report, change, restored, busy, onRetry, onRefresh, onDismiss, legacyPaths,
  onReadLegacy, onConfirmLegacy, onForgetLegacy,
}: Props) {
  const { t } = useTranslation();
  const { saved, failures, indexErrors, uncertain } = report;
  const count = failures.length + indexErrors.length + uncertain.length;
  const manual = new Set(legacyPaths);
  const legacy = uncertain.filter((path) => manual.has(path));
  const unknown = uncertain.filter((path) => !manual.has(path));
  const standard = count - legacy.length;
  const review = legacy.length ? t('collectionLegacyReview', { count: legacy.length }) : null;
  const [page, setPage] = useState<number | null>(null);
  const pages = Math.ceil(count / PAGE_SIZE);
  const current = Math.max(0, Math.min(page ?? 0, pages - 1));
  const start = current * PAGE_SIZE;
  const end = Math.min(count, start + PAGE_SIZE);
  const visible = legacy.slice(Math.max(0, start - standard), Math.max(0, end - standard));
  const close = () => setPage(null);
  useEffect(() => {
    if (!count) setPage(null);
  }, [count]);

  function failureText(message: string) {
    if (message.startsWith('The original file was replaced')) return t('collectionTagReplaced');
    if (message.startsWith('Sidecar busy')) return t('collectionTagBusy');
    if (message.startsWith('Sidecar ownership needs review')) return t('collectionTagOwnership');
    if (message.startsWith('Missing file identity')) return t('collectionTagNoIdentity');
    if (message.startsWith('Collection write checkpoint')) return t('collectionTagCheckpoint');
    return message;
  }

  // Keep per-path diagnostics separate from the result list. Even an offline
  // drive with thousands of failures only needs a single page of DOM nodes.
  function detail(index: number) {
    const failure = failures[index];
    const stale = indexErrors[index - failures.length];
    const filePath = failure?.filePath ?? stale?.filePath ??
      unknown[index - failures.length - indexErrors.length];
    return (
      <Box
        key={filePath} data-testid={failure ? 'collection-tag-failure' : 'collection-tag-pending'}
        sx={{ display: 'flex', alignItems: 'center', gap: 1, py: 1, borderBottom: 1, borderColor: 'divider' }}
      >
        <Box sx={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
          <Typography variant="body2" title={filePath}>{filePath}</Typography>
          <Typography variant="caption" title={failure?.error} color={failure ? 'error' : 'text.secondary'}>
            {failure ? failureText(failure.error) : (stale
              ? stale.error === 'Index refresh pending' ? t('collectionTagStale', { count: 1 })
                : t('collectionTagIndexError', { message: stale.error })
              : t('collectionTagUnknown', { count: 1 }))}
          </Typography>
        </Box>
        {failure && onRetry && (
          <Button data-testid="collection-retry-one" size="small" disabled={busy}
            onClick={() => { close(); onRetry(filePath); }}>
            {t('retry')}
          </Button>
        )}
      </Box>
    );
  }

  return (
    <>
      <Alert
        data-testid="collection-tag-feedback" severity={count ? 'warning' : 'success'}
        sx={{
          borderRadius: 0, py: 0, px: 1.5,
          '& .MuiAlert-message': {
            display: 'flex', alignItems: 'center', flex: 1, flexWrap: 'wrap', columnGap: 1, py: 0.5,
          },
        }}
      >
        <Box sx={{ flex: '1 1 180px', minWidth: 0 }}>
          {restored && (
            <Typography variant="subtitle2" data-testid="collection-tag-restored">
              {failures.length ? t('collectionTagRestored') : review ?? t('collectionTagVerify')}
            </Typography>
          )}
          {t('collectionTagSummary', { saved, failed: failures.length })}
          {!!failures.length && change && (
            <Box data-testid="collection-tag-intent" sx={{ overflowWrap: 'anywhere', maxHeight: '4.5em', overflowY: 'auto' }}>
              {!!change.add.length && <div>{t('collectionTagAdd')} · {change.add.join(', ')}</div>}
              {!!change.remove.length && <div>{t('collectionTagRemove')} · {change.remove.join(', ')}</div>}
            </Box>
          )}
          {!!indexErrors.length && <div>{t('collectionTagStale', { count: indexErrors.length })}</div>}
          {!!unknown.length && <div>{t('collectionTagUnknown', { count: unknown.length })}</div>}
          {review && (!restored || failures.length > 0) && <div>{review}</div>}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', ml: 'auto' }}>
          {count > 0 && (
            <Button size="small" disabled={busy} data-testid="collection-tag-details"
              onClick={() => setPage(0)}>{t('collectionTagDetails')}</Button>
          )}
          {failures.length > 0 && onRetry && (
            <Button size="small" disabled={busy} data-testid="collection-retry-failed"
              onClick={() => onRetry()}>{t('collectionTagRetry')}</Button>
          )}
          {onRefresh && (indexErrors.length > 0 || uncertain.length > 0) && (
            <Button size="small" disabled={busy} data-testid="collection-tag-refresh"
              onClick={onRefresh}>{t('collectionTagRefresh')}</Button>
          )}
          {!legacy.length && onDismiss && (failures.length ? (
            <Button size="small" disabled={busy} data-testid="collection-tag-dismiss" onClick={onDismiss}>
              {t('collectionTagForget')}
            </Button>
          ) : (
            <IconButton size="small" disabled={busy} data-testid="collection-tag-dismiss"
              aria-label={t('collectionTagDismiss')} onClick={onDismiss}><CloseIcon fontSize="small" /></IconButton>
          ))}
        </Box>
      </Alert>
      {page !== null && count > 0 && (
        <Dialog open fullWidth maxWidth="sm" onClose={close}
          slotProps={{ paper: { sx: { m: 1.5, width: 'calc(100% - 24px)', maxHeight: 'calc(100% - 24px)' } } }}>
          <DialogTitle sx={{ py: 1.5 }}>{t('collectionTagDetails')}</DialogTitle>
          <DialogContent dividers key={current} sx={{ px: { xs: 1.5, sm: 3 }, py: 1 }}>
            {Array.from({ length: Math.max(0, Math.min(standard, end) - start) }, (_, i) => detail(start + i))}
            {visible.length > 0 && (
              <CollectionTagFeedbackLegacy
                key={JSON.stringify([!!onReadLegacy, ...visible])} paths={visible} busy={busy}
                onReadLegacy={onReadLegacy} onConfirmLegacy={onConfirmLegacy} onForgetLegacy={onForgetLegacy}
              />
            )}
          </DialogContent>
          <DialogActions sx={{ flexWrap: 'wrap' }}>
            {pages > 1 && (
              <>
                <Button disabled={busy || current === 0}
                  onClick={() => setPage(current - 1)}>{t('previous')}</Button>
                <Typography variant="body2">{current + 1} / {pages}</Typography>
                <Button disabled={busy || current + 1 === pages}
                  onClick={() => setPage(current + 1)}>{t('next')}</Button>
              </>
            )}
            <Button onClick={close}>{t('close')}</Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}
