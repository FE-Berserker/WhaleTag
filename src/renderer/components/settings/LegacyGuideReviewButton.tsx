import { useState } from 'react';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, LinearProgress, Stack, Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { LegacyGuideReview } from '../../../shared/ipc-types';
import type { SidecarMeta } from '../../../shared/whale-meta';
import { ipcApi } from '-/services/ipc-api';

const reasons = {
  links: 'guideReviewLinks',
  modified: 'guideReviewModified',
  readOnly: 'guideReviewReadOnly',
  conflict: 'guideReviewConflict',
  unsafe: 'guideReviewUnsafe',
} as const;

function Entry({ label, path, meta, verified }: {
  label: string; path: string; meta?: SidecarMeta; verified: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Stack spacing={0.5} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Typography component="bdi" variant="body2" sx={{ fontWeight: 600 }}>{path}</Typography>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5 }}>
        {meta?.tags?.map((tag, index) => (
          <Chip key={index} label={tag} size="small"
            sx={{ height: 'auto', '& .MuiChip-label': { py: 0.25, whiteSpace: 'pre-wrap' } }} />
        ))}
        {meta?.color && <Chip label={meta.color} size="small" variant="outlined" />}
      </Stack>
      {meta?.description && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{meta.description}</Typography>}
      {meta?.created && <Typography variant="caption">{t('guideReviewCreated', { date: meta.created })}</Typography>}
      {meta?.modified && <Typography variant="caption">{t('cellModified', { date: meta.modified })}</Typography>}
      {verified && !meta?.tags?.length && !meta?.description && !meta?.color &&
        <Typography variant="body2" color="text.secondary">{t('guideReviewNoTags')}</Typography>}
    </Stack>
  );
}

type Feedback = 'cleaned' | 'cancelled' | 'changed' | 'failed';

export default function LegacyGuideReviewButton({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<LegacyGuideReview[]>([]);
  const [feedback, setFeedback] = useState<Feedback>();
  const run = async (token?: string) => {
    if (busy) return;
    setOpen(true);
    setBusy(true);
    setFeedback(undefined);
    try {
      if (token) setFeedback(await ipcApi.confirmLegacyGuide(token));
      // Each decision consumes its own ticket, including Cancel.
      setRows(await ipcApi.listLegacyGuides());
    } catch (error) {
      console.warn('[onboarding] guide review stopped', error);
      setRows([]);
      setFeedback('failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="outlined" disabled={disabled || busy} onClick={() => { void run(); }}
        data-testid="tutorial-review-guides">
        {t('guideReviewTitle')}
      </Button>
      <Dialog open={open} fullWidth maxWidth="sm" aria-labelledby="guide-review-title"
        onClose={() => { if (!busy) setOpen(false); }}>
        <DialogTitle id="guide-review-title">{t('guideReviewTitle')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2}>
            <Typography variant="body2">{t('guideReviewHelp')}</Typography>
            {busy && <LinearProgress aria-label={t('loading')} />}
            {feedback && <Alert severity={feedback === 'cleaned' ? 'success' :
              feedback === 'cancelled' ? 'info' : 'warning'}>
              {t(({ cleaned: 'guideReviewDone', cancelled: 'guideReviewCancelled',
                changed: 'guideReviewChanged', failed: 'guideReviewFailed' } as const)[feedback])}
            </Alert>}
            {!busy && !feedback && rows.length === 0 &&
              <Alert severity="info">{t('guideReviewEmpty')}</Alert>}
            {rows.map((row) => (
              <Stack key={row.source} spacing={1.5} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>
                {row.reason && <Alert severity="warning">{t(reasons[row.reason])}</Alert>}
                {row.token && row.modified !== undefined && <Typography variant="body2" color="text.secondary">
                  {t('guideReviewVerified', { bytes: row.bytes, time: new Date(row.modified).toLocaleString() })}
                </Typography>}
                <Entry label={t('guideReviewOld')} path={row.source} meta={row.sourceMeta}
                  verified={!!row.token || row.reason === 'conflict' || row.reason === 'readOnly'} />
                <Divider />
                <Entry label={t('guideReviewKeep')} path={row.target} meta={row.targetMeta}
                  verified={!!row.token || row.reason === 'conflict' || row.reason === 'readOnly'} />
                {row.token && <>
                  <Typography variant="body2">
                    {t(row.sourceMeta && !row.targetMeta ? 'guideReviewCopy' : 'guideReviewPreserve')}
                  </Typography>
                  <Box sx={{ textAlign: 'right' }}>
                    <Button variant="outlined" color="warning" disabled={busy}
                      onClick={() => { void run(row.token); }} data-testid="guide-review-confirm">
                      {t('guideReviewAction')}
                    </Button>
                  </Box>
                </>}
              </Stack>
            ))}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={() => { void run(); }}>{t('refresh')}</Button>
          <Button disabled={busy} onClick={() => setOpen(false)}>{t('close')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
