import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Button, Typography } from '@mui/material';
import type { CollectionReview, CollectionReviewSnapshot } from '../../../shared/ipc-types';

export interface LegacyReviewActions {
  onReadLegacy?: (paths: string[]) => Promise<CollectionReview[]>;
  onConfirmLegacy?: (item: CollectionReviewSnapshot) => Promise<boolean>;
  onForgetLegacy?: (filePath: string) => void;
}

interface Props extends LegacyReviewActions {
  paths: string[];
  busy: boolean;
}

/** A missing, malformed or duplicate reply must not look like a file with
 * no tags. A bare filename can never identify a row in a collection. */
async function readPage(paths: string[], read: Props['onReadLegacy']) {
  const rows = new Map<string, CollectionReview>();
  for (const filePath of paths) rows.set(filePath, { filePath, error: 'unavailable' });
  if (!read) return rows;
  const seen = new Set<string>();
  try {
    for (const item of await read(paths)) {
      if (!item || !rows.has(item.filePath)) continue;
      const { filePath } = item;
      if (seen.has(filePath)) {
        rows.set(filePath, { filePath, error: 'unavailable' });
      } else if ('error' in item || (
        typeof item.identity === 'string' && /^[a-f0-9]{64}$/.test(item.identity) &&
        typeof item.isDir === 'boolean' && Number.isSafeInteger(item.mtime) &&
        Number.isSafeInteger(item.size) && item.size >= 0 &&
        Array.isArray(item.tags) && item.tags.every((tag) => typeof tag === 'string')
      )) {
        rows.set(filePath, item);
      }
      seen.add(filePath);
    }
  } catch (error) {
    console.warn('[collection] unable to read current tags', error);
  }
  return rows;
}

/** Mounted only for the legacy paths on the visible page. The parent keys
 * this panel by path list and read permission, retiring stale responses on
 * pagination, close, or an acknowledgement that removed a row. */
export default function CollectionTagFeedbackLegacy({
  paths, busy, onReadLegacy, onConfirmLegacy, onForgetLegacy,
}: Props) {
  const { t } = useTranslation();
  const [initial] = useState({ paths, onReadLegacy });
  const [rows, setRows] = useState(new Map<string, CollectionReview>());
  const [forget, setForget] = useState<string | null>(null);
  const [changed, setChanged] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const pending = useRef(false);
  const active = useRef(false);
  const disabled = busy || working;

  useEffect(() => {
    active.current = true;
    let cancelled = false;
    void Promise.resolve().then(async () => {
      if (cancelled) return;
      const result = await readPage(initial.paths, initial.onReadLegacy);
      if (!cancelled) setRows(result);
    }).catch((error: unknown) => console.warn('[collection] review failed', error));
    return () => { cancelled = true; active.current = false; };
  }, [initial]);

  async function review(filePath: string, snapshot?: CollectionReviewSnapshot) {
    if (pending.current || busy) return;
    pending.current = true;
    setWorking(true);
    setForget(null);
    try {
      if (snapshot) {
        let accepted = false;
        try {
          accepted = await onConfirmLegacy?.(snapshot) === true;
        } catch (error) {
          console.warn('[collection] review confirmation failed', error);
        }
        if (accepted || !active.current) return;
        setChanged(filePath);
      }
      // Confirmation failed or the user requested a fresh read. Never let
      // the previous snapshot remain actionable if this read fails.
      setRows((old) => {
        const next = new Map(old);
        next.delete(filePath);
        return next;
      });
      const result = await readPage([filePath], onReadLegacy);
      if (active.current) setRows((old) => new Map([...old, ...result]));
    } finally {
      pending.current = false;
      if (active.current) setWorking(false);
    }
  }

  return (
    <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
        {t('collectionLegacyExplanation')}
      </Typography>
      {paths.map((filePath) => {
        const item = rows.get(filePath);
        const snapshot = item && !('error' in item) ? item : null;
        return (
          <Box key={filePath} data-testid="collection-tag-pending"
            sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 0.5, py: 1,
              borderTop: 1, borderColor: 'divider' }}>
            <Typography variant="body2" title={filePath} sx={{ fontWeight: 500, whiteSpace: 'pre-wrap' }}>
              {filePath}
            </Typography>
            {changed === filePath && (
              <Typography role="status" variant="body2" color="warning.main">
                {t('collectionLegacyRecheck')}
              </Typography>
            )}
            {!item ? (
              <Typography role="status" variant="body2">{t('loading')}</Typography>
            ) : 'error' in item ? (
              <Typography variant="body2" color="error" data-testid="collection-legacy-error">
                {item.error === 'missing' ? t('collectionLegacyMissing')
                  : item.error === 'conflict' ? t('collectionTagOwnership') : t('collectionLegacyUnavailable')}
              </Typography>
            ) : (
              <Box data-testid="collection-legacy-tags"
                sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
                <Typography variant="caption" color="text.secondary">{t('collectionLegacyCurrent')}</Typography>
                {!item.tags.length && <Typography variant="body2">{t('noTagsYet')}</Typography>}
                {item.tags.map((tag, i) => (
                  <Typography key={i} component="span" variant="body2" dir="auto"
                    sx={{ maxWidth: '100%', px: 0.75, borderRadius: 1, bgcolor: 'action.hover', whiteSpace: 'pre-wrap' }}>
                    {tag}
                  </Typography>
                ))}
              </Box>
            )}
            {forget === filePath && onForgetLegacy ? (
              <>
                <Typography variant="body2" color="warning.main">{t('collectionLegacyForgetHint')}</Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, justifyContent: 'flex-end' }}>
                  <Button size="small" disabled={disabled} onClick={() => setForget(null)}>{t('cancel')}</Button>
                  <Button size="small" disabled={disabled} color="error" data-testid="collection-legacy-forget-confirm"
                    onClick={() => { setForget(null); onForgetLegacy(filePath); }}>
                    {t('collectionLegacyForgetConfirm')}
                  </Button>
                </Box>
              </>
            ) : (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, alignItems: 'center' }}>
                {onForgetLegacy && (
                  <Button size="small" color="inherit" sx={{ mr: 'auto' }} disabled={disabled || !item}
                    data-testid="collection-legacy-forget" onClick={() => setForget(filePath)}>
                    {t('collectionLegacyForget')}
                  </Button>
                )}
                {onReadLegacy && (
                  <Button size="small" disabled={disabled || !item} data-testid="collection-legacy-reread"
                    onClick={() => { void review(filePath).catch(console.warn); }}>
                    {t('collectionLegacyRead')}
                  </Button>
                )}
                {snapshot && onConfirmLegacy && (
                  <Button size="small" variant="outlined" disabled={disabled} data-testid="collection-legacy-confirm"
                    onClick={() => { void review(filePath, snapshot).catch(console.warn); }}>
                    {t('collectionLegacyConfirm')}
                  </Button>
                )}
              </Box>
            )}
          </Box>
        );
      })}
    </Box>
  );
}
