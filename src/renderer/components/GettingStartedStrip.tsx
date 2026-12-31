import { useId, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Button,
  IconButton,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Popover,
  Tooltip,
  Typography,
  type SxProps,
  type Theme,
} from '@mui/material';
import PlaylistAddCheckOutlinedIcon from '@mui/icons-material/PlaylistAddCheckOutlined';
import CheckCircleOutlineOutlinedIcon from '@mui/icons-material/CheckCircleOutlineOutlined';
import RadioButtonUncheckedOutlinedIcon from '@mui/icons-material/RadioButtonUncheckedOutlined';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';
import CloseIcon from '@mui/icons-material/Close';
import { dismissChecklist } from '-/reducers/settings';
import type { RootState } from '-/reducers';
import {
  highlightCoachTarget,
  useCoachHighlight,
  type CoachCallout,
} from '-/hooks/useCoachHighlight';
import { useOptionalSettingsDialog } from './SettingsDialogProvider';
import { ONBOARDING_STEPS, type OnboardingStep } from './onboarding/steps';
import { useOnboardingProgress } from './onboarding/useOnboardingProgress';

/**
 * Getting-started checklist as a one-line strip above the file list
 * (docs/10 §18). One row per thing a new user should do once; the progress
 * comes from `onboarding/useOnboardingProgress`, which the tutorial's quick
 * start reads too, so both agree on what is done.
 *
 * The steps come from `onboarding/steps` (the tutorial's quick start reads
 * the same list). The strip states the next unfinished step and offers the
 * same "Show me" / open-settings actions as the tips and the tutorial; its
 * popover lists every step. Once everything is done it turns into a single
 * "all set" row until the user closes it, and renders nothing while closed —
 * the tutorial's "Show the checklist again" brings a closed one back.
 */

const OUTLINED_BUTTON: SxProps<Theme> = { textTransform: 'none', whiteSpace: 'nowrap' };
const STRIP_SX: SxProps<Theme> = {
  display: 'flex',
  alignItems: 'center',
  gap: 1,
  px: 1.5,
  py: 0.5,
  borderBottom: '1px solid',
  borderColor: 'divider',
  bgcolor: 'action.hover',
  minHeight: 36,
};

export interface GettingStartedStripProps {
  /** Opens the add-location dialog (the first step's action). */
  onAddLocation?: () => void;
}

export default function GettingStartedStrip({
  onAddLocation,
}: GettingStartedStripProps = {}): JSX.Element | null {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const settings = useOptionalSettingsDialog();
  const { isDone, doneCount, next } = useOnboardingProgress();
  const dismissed = useSelector(
    (state: RootState) => state.settings?.onboarding?.checklistDismissed ?? false
  );
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const labelId = useId();
  const panelId = useId();

  // The spotlight's callout repeats the step so it reads on its own.
  const calloutFor = (step: OnboardingStep): CoachCallout => ({
    title: t(step.labelKey),
    body: t(step.hintKey),
    dismissLabel: t('coachDismiss'),
    closeHint: t('coachCloseHint'),
  });
  const { available, highlight } = useCoachHighlight(
    next?.show ?? null,
    next ? calloutFor(next) : undefined,
  );
  if (dismissed) return null;

  const closeButton = (
    <Tooltip title={t('gettingStartedDismiss')}>
      <IconButton
        size="small"
        aria-label={t('gettingStartedDismiss')}
        data-testid="getting-started-dismiss"
        onClick={() => dispatch(dismissChecklist())}
      >
        <CloseIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );

  // Everything done: one closing row instead of vanishing without a word.
  if (!next) {
    return (
      <Box component="section" aria-labelledby={labelId} data-testid="getting-started-done" sx={STRIP_SX}>
        <CheckCircleOutlineOutlinedIcon color="success" fontSize="small" />
        <Typography
          id={labelId}
          variant="body2"
          component="div"
          noWrap
          sx={{ flex: 1, minWidth: 0 }}
          color="text.secondary"
        >
          {t('gettingStartedDone')}
        </Typography>
        {settings ? (
          <Button
            size="small"
            variant="outlined"
            sx={OUTLINED_BUTTON}
            data-testid="getting-started-open-tutorial"
            onClick={() => settings.openDialog({ section: 'tutorial' })}
          >
            {t('settingsSectionTutorial')}
          </Button>
        ) : null}
        {closeButton}
      </Box>
    );
  }

  // Inline (next-step) "Show me" only renders while its control is on screen,
  // exactly like the tips banner; the popover keeps every action because its
  // hint says where the control lives.
  const canAct = (step: OnboardingStep, inline: boolean): boolean =>
    Boolean(step.addLocation && onAddLocation) ||
    (Boolean(step.show) && (!inline || available)) ||
    Boolean(step.settingsSection && settings);

  const runStep = (step: OnboardingStep): void => {
    setAnchor(null);
    if (step.addLocation) {
      onAddLocation?.();
    } else if (step.show) {
      if (step === next) highlight();
      else highlightCoachTarget(step.show, calloutFor(step));
    } else if (step.settingsSection) {
      settings?.openDialog({ section: step.settingsSection });
    }
  };

  const renderAction = (step: OnboardingStep, inline: boolean): JSX.Element | null => {
    if (!canAct(step, inline)) return null;
    const testId = `getting-started-act-${step.id}`;
    if (step.addLocation) {
      return (
        <Button size="small" variant="outlined" sx={OUTLINED_BUTTON} data-testid={testId} onClick={() => runStep(step)}>
          {t('addLocation')}
        </Button>
      );
    }
    if (step.show) {
      return (
        <Tooltip title={t('coachShow')}>
          <IconButton size="small" aria-label={t('coachShow')} data-testid={testId} onClick={() => runStep(step)}>
            <VisibilityOutlinedIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      );
    }
    if (step.settingsSection) {
      return (
        <Button size="small" variant="outlined" sx={OUTLINED_BUTTON} data-testid={testId} onClick={() => runStep(step)}>
          {t(step.settingsLabelKey ?? 'settingsSectionAdvanced')}
        </Button>
      );
    }
    return null;
  };

  const progress = t('gettingStartedProgress', { done: doneCount, total: ONBOARDING_STEPS.length });

  return (
    <Box
      component="section"
      aria-labelledby={labelId}
      data-testid="getting-started"
      sx={STRIP_SX}
    >
      <Button
        size="small"
        aria-describedby={panelId}
        aria-expanded={anchor !== null}
        aria-haspopup="true"
        data-testid="getting-started-toggle"
        onClick={(event) => setAnchor((current) => (current ? null : event.currentTarget))}
        sx={{ textTransform: 'none', px: 0.75, minWidth: 0, color: 'text.primary', fontWeight: 600 }}
      >
        <PlaylistAddCheckOutlinedIcon color="primary" fontSize="small" sx={{ mr: 0.75 }} />
        <span id={labelId}>
          {t('gettingStartedTitle')} · {progress}
        </span>
        <ArrowDropDownIcon fontSize="small" />
      </Button>
      <Typography variant="body2" component="div" noWrap sx={{ flex: 1, minWidth: 0 }} color="text.secondary">
        {t('gettingStartedNext', { step: t(next.labelKey) })}
      </Typography>
      <Box component="div" sx={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 0.5 }}>
        {renderAction(next, true)}
        {closeButton}
      </Box>
      <Popover
        id={panelId}
        open={anchor !== null}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        slotProps={{ paper: { sx: { mt: 0.5, width: 360, maxWidth: '90vw' } } }}
      >
        <Typography variant="subtitle2" component="div" sx={{ px: 1.5, pt: 1 }}>
          {t('gettingStartedTitle')} · {progress}
        </Typography>
        <List dense disablePadding sx={{ pt: 0.5 }}>
          {ONBOARDING_STEPS.map((step) => {
            const done = isDone(step);
            return (
              <ListItem
                key={step.id}
                data-testid={`getting-started-${step.id}`}
                data-done={done ? 'true' : 'false'}
                secondaryAction={done ? null : renderAction(step, false)}
              >
                <ListItemIcon sx={{ minWidth: 34 }}>
                  {done ? (
                    <CheckCircleOutlineOutlinedIcon color="success" fontSize="small" />
                  ) : (
                    <RadioButtonUncheckedOutlinedIcon color="action" fontSize="small" />
                  )}
                </ListItemIcon>
                <ListItemText
                  primary={t(step.labelKey)}
                  secondary={done ? null : t(step.hintKey)}
                  slotProps={{
                    primary: {
                      variant: 'body2',
                      sx: {
                        fontWeight: done ? 400 : 600,
                        color: done ? 'text.disabled' : 'text.primary',
                        textDecoration: done ? 'line-through' : 'none',
                      },
                    },
                    secondary: { variant: 'caption' },
                  }}
                  sx={{ pr: 6 }}
                />
              </ListItem>
            );
          })}
        </List>
        <Typography variant="caption" component="div" color="text.secondary" sx={{ px: 1.5, pb: 1 }}>
          {t('gettingStartedDismissHint')}
        </Typography>
      </Popover>
    </Box>
  );
}
