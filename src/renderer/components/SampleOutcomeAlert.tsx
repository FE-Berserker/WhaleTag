import { Alert, Box, Button, Stack } from '@mui/material';
import type { SxProps } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';
import { describeSampleOutcome } from '-/hooks/useCreateSampleLocation';
import type { CreateSampleLocationApi } from '-/hooks/useCreateSampleLocation';

interface SampleOutcomeAlertProps {
  api: CreateSampleLocationApi;
  /** Called after "Open" switched to the library (the tutorial closes itself). */
  onOpen?: () => void;
  sx?: SxProps;
}

// The message carries the full library path and can get long; the buttons
// keep their labels on one line instead of shrinking into two.
const ACTION_SX = { textTransform: 'none', whiteSpace: 'nowrap', flexShrink: 0 } as const;

/**
 * The one place the result of "Create sample location" is shown (welcome
 * panel, first-run dialog, tutorial): the message, "Open sample library", and
 * "Update sample content" when the library found lacks files of the current
 * pack — an older build's library, or one the user deleted files from
 * (docs/10 §18).
 */
export default function SampleOutcomeAlert({
  api,
  onOpen,
  sx,
}: SampleOutcomeAlertProps): JSX.Element | null {
  const { t } = useTranslation();
  const outcome = api.outcome;
  const feedback = outcome ? describeSampleOutcome(outcome, t) : null;
  if (!feedback) return null;
  const outdated = outcome?.kind === 'exists' && outcome.missingCount > 0;
  return (
    <Box>
      <Alert
        severity={feedback.severity}
        data-testid="sample-outcome"
        onClose={api.reset}
        action={
          feedback.severity === 'error' ? undefined : (
            <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', flexShrink: 0 }}>
              {outdated ? (
                <Button
                  color="inherit"
                  size="small"
                  disabled={api.busy}
                  data-testid="sample-upgrade"
                  onClick={() => {
                    void api.upgrade();
                  }}
                  sx={ACTION_SX}
                >
                  {t('sampleUpgrade')}
                </Button>
              ) : null}
              <Button
                color="inherit"
                size="small"
                data-testid="sample-open"
                onClick={() => {
                  api.open();
                  onOpen?.();
                }}
                sx={ACTION_SX}
              >
                {t('sampleOpen')}
              </Button>
            </Stack>
          )
        }
        sx={[{ alignItems: 'center' }, ...(sx ? (Array.isArray(sx) ? sx : [sx]) : [])]}
      >
        {feedback.text}
      </Alert>
    </Box>
  );
}
