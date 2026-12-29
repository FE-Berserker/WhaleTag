import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, LinearProgress, Stack, Typography,
} from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import type { ReceiptTempAction, ReceiptTempReview } from '../../../shared/ipc-types';
import { ipcApi } from '-/services/ipc-api';
import { SettingsGroup, SettingsRow } from './primitives';

const PAGE_SIZE = 10;
const states = {
  verified: 'receiptTempVerified', unbound: 'receiptTempUnbound', invalid: 'receiptTempInvalid',
  active: 'receiptTempActive', unavailable: 'receiptTempUnavailable', interrupted: 'receiptTempInterrupted',
};
const labels = {
  isolate: 'receiptTempIsolate', restore: 'receiptTempRestore', trash: 'receiptTempTrash',
  keepOriginal: 'receiptTempKeepOriginal', keepIsolated: 'receiptTempKeepIsolated',
};
const explanations = {
  isolate: 'receiptTempIsolateHint', restore: 'receiptTempRestoreHint', trash: 'receiptTempTrashHint',
  keepOriginal: 'receiptTempKeepOriginalHint', keepIsolated: 'receiptTempKeepIsolatedHint',
};
const done = {
  isolate: 'receiptTempIsolatedDone', restore: 'receiptTempRestoredDone', trash: 'receiptTempTrashedDone',
  keepOriginal: 'receiptTempKeptOriginal', keepIsolated: 'receiptTempKeptIsolated',
};
type Choice = { item: ReceiptTempReview; action: ReceiptTempAction };

function ReceiptSummary({ item }: { item: ReceiptTempReview }) {
  const { t, i18n } = useTranslation();
  const interrupted = item.state === 'interrupted';
  const large = item.size > 32 * 1024 * 1024;
  const bytes = item.size.toLocaleString(i18n.language) + ' B';
  const modified = new Date(item.mtime).toLocaleString(i18n.language);
  return (
    <Stack sx={{ minWidth: 0, gap: 0.5, overflowWrap: 'anywhere' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
        {!interrupted && item.isolated && <Chip size="small" label={t('receiptTempIsolated')} color="info" />}
        {interrupted ? (
          <Chip size="small" label={t(states[item.state])} color="warning" />
        ) : (
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{t(states[item.state])}</Typography>
        )}
        {large && <Chip size="small" variant="outlined" label={t('receiptTempLarge')} />}
      </Box>
      {interrupted && <Typography variant="body2">{t('receiptTempInterruptedHint')}</Typography>}
      {item.collectionName && <Typography variant="body2">{item.collectionName}</Typography>}
      <Typography variant="body2" component="code" sx={{ fontFamily: 'monospace' }}>{item.name}</Typography>
      {item.operationId && !item.name.includes(item.operationId) && (
        <Typography variant="caption">{t('receiptTempOperation')} · {item.operationId}</Typography>
      )}
      {item.mtime > 0 && (
        <Typography variant="caption" color="text.secondary">
          {bytes} · {t('modified')} {modified}
        </Typography>
      )}
    </Stack>
  );
}

/** Open on demand. Do not scan the profile when a user only visits Settings. */
export default function ReceiptTempSettings() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<'scan' | 'manage' | null>(null);
  const [items, setItems] = useState<ReceiptTempReview[]>([]);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [page, setPage] = useState(0);
  const [notice, setNotice] = useState<{ error: boolean; key: string } | null>(null);
  const generation = useRef(0);
  const managing = useRef(false);

  async function scan(selected?: Choice) {
    if (managing.current) return;
    const id = ++generation.current;
    managing.current = !!selected;
    setBusy(selected ? 'manage' : 'scan');
    setNotice(null);
    setChoice(null);
    setItems([]);
    try {
      if (selected) {
        const { item, action } = selected;
        if (!item.token || !item.actions.includes(action)) throw new Error('Invalid receipt selection');
        await ipcApi.manageCollectionReceiptTemp(item.token, action);
        setNotice({ error: false, key: done[action] });
        managing.current = false;
        setBusy('scan');
      }
      // Never reuse the last list or confirmation after a failed check.
      const next = await ipcApi.listCollectionReceiptTemps();
      if (generation.current !== id) return;
      setItems(next);
      setPage((previous) => Math.max(0, Math.min(previous, Math.ceil(next.length / PAGE_SIZE) - 1)));
    } catch {
      if (generation.current !== id) return;
      // Never surface a raw filesystem error with userData paths or credentials.
      setNotice({ error: true, key: managing.current ? 'receiptTempActionFailed' : 'receiptTempScanFailed' });
    } finally {
      if (generation.current === id) {
        managing.current = false;
        setBusy(null);
      }
    }
  }

  function close() {
    if (managing.current) return;
    if (choice) {
      setChoice(null);
      return;
    }
    generation.current++;
    setOpen(false);
  }

  const start = page * PAGE_SIZE;
  const end = Math.min(items.length, start + PAGE_SIZE);
  return (
    <SettingsGroup>
      <SettingsRow id="settings-anchor-receipt-temps" label={t('receiptTempTitle')} hint={t('receiptTempHint')}>
        <Button size="small" variant="outlined" data-testid="receipt-temp-open" onClick={() => {
          setOpen(true);
          setPage(0);
          void scan();
        }}>{t('receiptTempOpen')}</Button>
      </SettingsRow>
      <Dialog open={open} onClose={close} fullWidth maxWidth="sm" data-testid="receipt-temp-dialog"
        aria-labelledby="receipt-temp-title"
        slotProps={{ paper: { sx: { m: 1.5, width: 'calc(100% - 24px)', maxHeight: 'calc(100% - 24px)' } } }}>
        <DialogTitle id="receipt-temp-title" sx={{ py: 1.5 }}>
          {choice ? t(labels[choice.action]) : t('receiptTempTitle')}
        </DialogTitle>
        {busy && <LinearProgress aria-label={t('loading')} />}
        <DialogContent dividers key={choice ? 'confirm' : page} sx={{ px: { xs: 1.5, sm: 3 }, py: 1.5 }}>
          {choice ? (
            <Stack sx={{ gap: 2 }}>
              <ReceiptSummary item={choice.item} />
              <Alert severity={choice.action === 'restore' ? 'info' : 'warning'}>
                {t(explanations[choice.action])}
              </Alert>
            </Stack>
          ) : (
            <>
              <Typography variant="body2" color="text.secondary">{t('receiptTempScope')}</Typography>
              {notice && <Alert data-testid="receipt-temp-notice" severity={notice.error ? 'error' : 'success'}
                sx={{ mt: 1 }}>{t(notice.key)}</Alert>}
              {!busy && !items.length && !notice?.error && (
                <Typography role="status" sx={{ py: 3, textAlign: 'center' }}>{t('receiptTempEmpty')}</Typography>
              )}
              {items.slice(start, end).map((item, i) => (
                <Box key={item.token ?? i} data-testid="receipt-temp-row"
                  sx={{ mt: 1.5, pt: 1.5, borderTop: 1, borderColor: 'divider' }}>
                  <ReceiptSummary item={item} />
                  {item.token && item.actions.length > 0 && (
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 1, mt: 1 }}>
                      {item.actions.map((action) => (
                        <Button key={action} size="small" variant="outlined" data-testid={'receipt-temp-' + action}
                          color={action === 'trash' ? 'error' : 'primary'}
                          onClick={() => setChoice({ item, action })}>{t(labels[action])}</Button>
                      ))}
                    </Box>
                  )}
                </Box>
              ))}
            </>
          )}
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', rowGap: 0.5 }}>
          {choice ? (
            <>
              <Button data-testid="receipt-temp-cancel" onClick={close}>{t('cancel')}</Button>
              <Button data-testid="receipt-temp-confirm" variant="contained"
                color={choice.action === 'trash' ? 'error' : 'primary'}
                onClick={() => { void scan(choice); }}>{t(labels[choice.action])}</Button>
            </>
          ) : (
            <>
              {items.length > PAGE_SIZE && (
                <Box sx={{ display: 'flex', alignItems: 'center', mr: 'auto' }}>
                  <IconButton size="small" aria-label={t('receiptTempPrevious')} disabled={!page}
                    onClick={() => setPage(page - 1)}><ChevronLeftIcon /></IconButton>
                  <Typography variant="caption">
                    {t('kgRelPageRange', { from: start + 1, to: end, count: items.length })}
                  </Typography>
                  <IconButton size="small" aria-label={t('receiptTempNext')} disabled={end >= items.length}
                    onClick={() => setPage(page + 1)}><ChevronRightIcon /></IconButton>
                </Box>
              )}
              <Button disabled={!!busy} data-testid="receipt-temp-refresh" onClick={() => { void scan(); }}>
                {t('refresh')}
              </Button>
              <Button disabled={busy === 'manage'} onClick={close}>{t('close')}</Button>
            </>
          )}
        </DialogActions>
      </Dialog>
    </SettingsGroup>
  );
}
