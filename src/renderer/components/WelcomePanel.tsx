import { useTranslation } from 'react-i18next';
import { Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import CreateNewFolderIcon from '@mui/icons-material/CreateNewFolder';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import logo from '-/assets/logo.png';
import { useOptionalSettingsDialog } from './SettingsDialogProvider';
import { useCreateSampleLocation } from '-/hooks/useCreateSampleLocation';
import SampleOutcomeAlert from './SampleOutcomeAlert';

interface WelcomePanelProps {
  onAddLocation: () => void;
}

// Static literals on purpose: scripts/check-unused-locale-keys.test.ts only
// sees keys written as quoted strings (no `t(`step${i}`)` template keys).
const STEPS: { titleKey: string; bodyKey: string }[] = [
  { titleKey: 'welcomeStep1Title', bodyKey: 'welcomeStep1Body' },
  { titleKey: 'welcomeStep2Title', bodyKey: 'welcomeStep2Body' },
  { titleKey: 'welcomeStep3Title', bodyKey: 'welcomeStep3Body' },
];

/**
 * Empty state shown when no location is configured yet. Besides the primary
 * "add location" action it doubles as the first-run orientation: three short
 * steps, a link into the in-app tutorial (Settings › Tutorial) and a
 * "create sample location" shortcut (docs/10 §18), so a new user learns the
 * basic loop without leaving the empty screen.
 */
export default function WelcomePanel({ onAddLocation }: WelcomePanelProps) {
  const { t } = useTranslation();
  const settings = useOptionalSettingsDialog();
  const sample = useCreateSampleLocation();
  return (
    <Stack
      sx={{
        flex: 1,
        p: 4,
        textAlign: 'center',
        alignItems: 'center',
        justifyContent: 'center',
        overflowY: 'auto',
      }}
    >
      <Box
        component="img"
        src={logo}
        alt="WhaleTag"
        sx={{ width: 96, height: 96 }}
      />
      <Typography variant="h5" sx={{ mt: 2 }}>
        {t('welcomeTitle')}
      </Typography>
      <Typography color="text.secondary" sx={{ mt: 1, maxWidth: 420 }}>
        {t('welcomeHint')}
      </Typography>
      <Button
        variant="contained"
        size="large"
        startIcon={<CreateNewFolderIcon />}
        sx={{ mt: 3 }}
        onClick={onAddLocation}
      >
        {t('addLocation')}
      </Button>
      <Button
        variant="text"
        size="small"
        disabled={sample.busy}
        data-testid="welcome-create-sample"
        startIcon={sample.busy ? <CircularProgress size={14} color="inherit" /> : undefined}
        sx={{ mt: 1 }}
        onClick={() => {
          void sample.create();
        }}
      >
        {t('welcomeCreateSample')}
      </Button>
      <SampleOutcomeAlert api={sample} sx={{ mt: 2, maxWidth: 560, textAlign: 'left' }} />

      <Stack
        component="ol"
        sx={{
          m: 0,
          p: 0,
          mt: 4,
          width: '100%',
          maxWidth: 760,
          listStyle: 'none',
          display: 'flex',
          flexDirection: { xs: 'column', sm: 'row' },
          gap: 1.5,
          textAlign: 'left',
        }}
      >
        {STEPS.map((step, index) => (
          <Box
            key={step.titleKey}
            component="li"
            sx={{
              flex: 1,
              minWidth: 0,
              p: 2,
              border: 1,
              borderColor: 'divider',
              borderRadius: 2,
              bgcolor: 'background.paper',
            }}
          >
            <Box
              aria-hidden="true"
              sx={{
                width: 24,
                height: 24,
                borderRadius: '50%',
                bgcolor: 'primary.main',
                color: 'primary.contrastText',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12,
                fontWeight: 600,
                mb: 1,
              }}
            >
              {index + 1}
            </Box>
            <Typography variant="body2" sx={{ fontWeight: 500 }}>
              {t(step.titleKey)}
            </Typography>
            <Typography variant="caption" color="text.secondary" component="div">
              {t(step.bodyKey)}
            </Typography>
          </Box>
        ))}
      </Stack>

      {settings ? (
        <Button
          variant="text"
          size="small"
          data-testid="welcome-open-tutorial"
          startIcon={<MenuBookOutlinedIcon />}
          sx={{ mt: 3 }}
          onClick={() => settings.openDialog({ section: 'tutorial' })}
        >
          {t('welcomeOpenTutorial')}
        </Button>
      ) : null}
    </Stack>
  );
}
