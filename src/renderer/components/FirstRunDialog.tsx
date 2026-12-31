import { useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import AutoStoriesOutlinedIcon from '@mui/icons-material/AutoStoriesOutlined';
import CreateNewFolderIcon from '@mui/icons-material/CreateNewFolder';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import { dismissFirstRun } from '-/reducers/settings';
import type { RootState } from '-/reducers';
import { useCreateSampleLocation } from '-/hooks/useCreateSampleLocation';
import { useOptionalSettingsDialog } from './SettingsDialogProvider';
import SampleOutcomeAlert from './SampleOutcomeAlert';

interface FirstRunDialogProps {
  /** Opens the "add location" picker (the sidebar's primary action). */
  onAddLocation: () => void;
}

const OPTION_SX = {
  flex: 1,
  minWidth: 0,
  p: 2,
  border: '1px solid',
  borderColor: 'divider',
  borderRadius: 2,
  textAlign: 'left',
} as const;

/**
 * One-time welcome dialog (docs/10 §18): a profile with no location yet is
 * asked, right at startup, how it wants to start — with the built-in sample
 * library (every tutorial claim can be tried on it) or with a folder of its
 * own. The welcome panel behind it says the same at length; the dialog is the
 * interruption that makes sure the first step is seen.
 *
 * Shown once per profile: every way out (choice, skip, Esc, backdrop) sets
 * `settings.onboarding.firstRunDismissed`. MainLayout mounts it behind
 * `PersistGate`, so the first render already sees the restored locations and
 * existing users never see it flash. A location added while it is open does
 * not close it — the sample outcome is reported inside, and the user leaves
 * through "Open" or the close button.
 */
export default function FirstRunDialog({ onAddLocation }: FirstRunDialogProps): JSX.Element | null {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const settings = useOptionalSettingsDialog();
  const locationCount = useSelector((state: RootState) => state.locations?.items?.length ?? 0);
  const dismissed = useSelector(
    (state: RootState) => state.settings?.onboarding?.firstRunDismissed ?? false
  );
  // Decided once, on the first render (see the component note).
  const [open, setOpen] = useState(() => locationCount === 0 && !dismissed);
  const sample = useCreateSampleLocation();

  if (!open || dismissed) return null;

  const dismiss = (): void => {
    setOpen(false);
    dispatch(dismissFirstRun());
  };

  return (
    <Dialog
      open
      onClose={dismiss}
      maxWidth="sm"
      fullWidth
      aria-labelledby="first-run-title"
    >
      <DialogTitle id="first-run-title">{t('firstRunTitle')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography color="text.secondary">{t('firstRunBody')}</Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
            <Stack spacing={1} sx={OPTION_SX} data-testid="first-run-option-sample">
              <Typography sx={{ fontWeight: 600 }}>{t('firstRunCreateSample')}</Typography>
              <Typography variant="body2" color="text.secondary">
                {t('firstRunCreateSampleHint')}
              </Typography>
              <Box>
                <Button
                  variant="contained"
                  disabled={sample.busy}
                  data-testid="first-run-create-sample"
                  startIcon={
                    sample.busy ? (
                      <CircularProgress size={16} color="inherit" />
                    ) : (
                      <AutoStoriesOutlinedIcon />
                    )
                  }
                  onClick={() => {
                    void (async () => {
                      const outcome = await sample.create();
                      // A freshly written library is where the user wants to
                      // be; one that already exists gets "Open" in the alert
                      // below (and "Update" when it lacks files).
                      if (outcome?.kind === 'created') {
                        sample.open(outcome.path);
                        dismiss();
                      }
                    })();
                  }}
                >
                  {t('firstRunCreateSample')}
                </Button>
              </Box>
            </Stack>
            <Stack spacing={1} sx={OPTION_SX} data-testid="first-run-option-folder">
              <Typography sx={{ fontWeight: 600 }}>{t('firstRunAddLocation')}</Typography>
              <Typography variant="body2" color="text.secondary">
                {t('firstRunAddLocationHint')}
              </Typography>
              <Box>
                <Button
                  variant="outlined"
                  data-testid="first-run-add-location"
                  startIcon={<CreateNewFolderIcon />}
                  onClick={() => {
                    dismiss();
                    onAddLocation();
                  }}
                >
                  {t('firstRunAddLocation')}
                </Button>
              </Box>
            </Stack>
          </Stack>
          <SampleOutcomeAlert api={sample} onOpen={dismiss} />
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        {settings ? (
          <Button
            color="inherit"
            size="small"
            data-testid="first-run-open-tutorial"
            startIcon={<MenuBookOutlinedIcon />}
            onClick={() => {
              dismiss();
              settings.openDialog({ section: 'tutorial' });
            }}
            sx={{ textTransform: 'none' }}
          >
            {t('firstRunOpenTutorial')}
          </Button>
        ) : null}
        <Box sx={{ flex: 1 }} />
        <Button color="inherit" size="small" data-testid="first-run-skip" onClick={dismiss} sx={{ textTransform: 'none' }}>
          {t('firstRunSkip')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
