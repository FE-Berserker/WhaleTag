import { Button, CircularProgress, Stack, Typography } from '@mui/material';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import { resetOnboarding, resetTips } from '-/reducers/settings';
import type { RootState } from '-/reducers';
import { useCreateSampleLocation } from '-/hooks/useCreateSampleLocation';
import LegacyGuideReviewButton from './LegacyGuideReviewButton';
import SampleOutcomeAlert from '../SampleOutcomeAlert';
import { SettingsGroup } from './primitives';

/**
 * "Try it" block of the tutorial: creates the sample library (main writes it
 * next to a folder the user picks, `onboarding:createSampleLocation`), jumps
 * into it once it exists, and brings the dismissed first-run tips and
 * getting-started checklist back. Lives in the tutorial so the reading path
 * and the doing path are one screen (docs/10 §18). Kept to one line of copy
 * and one row of buttons — what the two "again" buttons do is in their
 * tooltips, and the outcome only appears after an action.
 */
export default function TutorialActions({ onClose }: { onClose?: () => void } = {}): JSX.Element {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const sample = useCreateSampleLocation();
  const { busy, create } = sample;
  const dismissed = useSelector(
    (state: RootState) => state.settings?.tipsDismissed ?? []
  );
  const checklistDismissed = useSelector(
    (state: RootState) => state.settings?.onboarding?.checklistDismissed ?? false
  );

  return (
    <SettingsGroup title={t('tutorialTryTitle')}>
      <Stack spacing={1.5} sx={{ p: 2 }} data-testid="tutorial-actions">
        <Typography variant="body2" color="text.secondary">
          {t('tutorialTryBody')}
        </Typography>
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
          <Button
            variant="contained"
            color="primary"
            disabled={busy}
            data-testid="tutorial-create-sample"
            onClick={() => {
              void create();
            }}
            startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
          >
            {t('tutorialCreateSample')}
          </Button>
          <LegacyGuideReviewButton disabled={busy} />
          <Button
            variant="outlined"
            disabled={dismissed.length === 0}
            data-testid="tutorial-reset-tips"
            title={t('tutorialShowTipsHint')}
            onClick={() => dispatch(resetTips())}
          >
            {t('tutorialShowTipsAgain')}
          </Button>
          <Button
            variant="outlined"
            disabled={!checklistDismissed}
            data-testid="tutorial-reset-checklist"
            title={t('gettingStartedShowAgainHint')}
            onClick={() => dispatch(resetOnboarding())}
          >
            {t('gettingStartedShowAgain')}
          </Button>
        </Stack>
        <SampleOutcomeAlert api={sample} onOpen={onClose} />
      </Stack>
    </SettingsGroup>
  );
}
