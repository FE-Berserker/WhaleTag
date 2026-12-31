import { useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ReactReduxContext } from 'react-redux';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import { Box, Button, Chip, Stack, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import ArrowForwardOutlinedIcon from '@mui/icons-material/ArrowForwardOutlined';
import CheckIcon from '@mui/icons-material/Check';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import VisibilityOutlinedIcon from '@mui/icons-material/VisibilityOutlined';

import { useCoachHighlight, type CoachTarget } from '-/hooks/useCoachHighlight';
import type { SampleLibraryLocation } from '-/hooks/useSampleLibraryLocation';
import { joinPath } from '-/services/path-util';
import { SAMPLE_LABELS } from '../../../shared/sample-library';
import { TUTORIAL_STEPS, type SampleFolder } from '../onboarding/steps';
import { useOnboardingProgress, type OnboardingProgress } from '../onboarding/useOnboardingProgress';
import { SECTION_BY_ID, type SettingsSectionId } from './meta';
import { SettingsGroup } from './primitives';

export interface TutorialSectionProps {
  /**
   * Jump to another settings section. The "where to go next" buttons are
   * only rendered when this is provided (the shell passes `selectTab`).
   */
  onNavigate?: (section: SettingsSectionId) => void;
  /**
   * Close the settings dialog. When provided, each quick-start step gets a
   * "Show me" button that closes the dialog and spotlights the control it
   * talks about in the main window (dimmed window, ring, callout with the
   * step's text). The button only renders while that control is on screen —
   * with no location yet the toolbar is not, so only the sidebar's "add
   * location" step offers it.
   */
  onClose?: () => void;
  /**
   * The sample library once it is one of the locations (Settings passes
   * `useSampleLibraryLocation()`). With `onClose` and `onNavigateTo`, every
   * step that names a sample folder gets a "Try it in the sample library"
   * button: closes the dialog and opens that folder of the library.
   */
  sampleLibrary?: SampleLibraryLocation | null;
  /** Jumps to a directory of a location, switching to it first (`navigateToInLocation`). */
  onNavigateTo?: (locationId: string, dirPath: string) => void;
}

/** Absolute directory of a step's sample folder inside the library (its language, not the UI's). */
export function sampleFolderDir(
  sampleLibrary: SampleLibraryLocation,
  folder: SampleFolder
): string {
  return folder === 'root'
    ? sampleLibrary.location.path
    : joinPath(sampleLibrary.location.path, SAMPLE_LABELS[sampleLibrary.locale][folder]);
}

/**
 * In-app tutorial (Settings › System & help › Tutorial). The first screen is
 * only the quick start — the getting-started checklist's steps
 * (`onboarding/steps`) as four one-line cards, each with "Show me" (a pure
 * DOM spotlight, `hooks/useCoachHighlight`) and, once the sample library is
 * a location, "Try it in the sample library" (hands a directory to
 * `onNavigateTo`). Everything else — the core concepts, the privacy model
 * and the day-one shortcuts — sits in folded sections below, so the page
 * reads at a glance and unfolds on demand. No IO, no redux of its own; inside
 * a redux store the cards mirror the checklist's progress (done ticks and a
 * "Next up" chip, from `onboarding/useOnboardingProgress`), without one — a
 * focused test — they stay static.
 */

const CONCEPTS: { labelKey: string; hintKey: string }[] = [
  { labelKey: 'tutorialConceptLocation', hintKey: 'tutorialConceptLocationHint' },
  { labelKey: 'tutorialConceptTags', hintKey: 'tutorialConceptTagsHint' },
  { labelKey: 'tutorialConceptViews', hintKey: 'tutorialConceptViewsHint' },
  { labelKey: 'tutorialConceptMetadata', hintKey: 'tutorialConceptMetadataHint' },
];

/** Bindings worth knowing on day one (Settings › Keyboard has the full set). */
const SHORTCUTS: { keyKey: string; actionKey: string }[] = [
  { keyKey: 'keyF1', actionKey: 'actionOpenTutorial' },
  { keyKey: 'keyOpenSettings', actionKey: 'actionOpenSettings' },
  { keyKey: 'keyArrowUp', actionKey: 'actionNavigateUp' },
  { keyKey: 'keyArrowDown', actionKey: 'actionNavigateDown' },
  { keyKey: 'keyArrowRight', actionKey: 'actionOpen' },
  { keyKey: 'keyArrowLeft', actionKey: 'actionBack' },
  { keyKey: 'keySpace', actionKey: 'actionToggleSelect' },
  { keyKey: 'keyEscape', actionKey: 'actionClearSelection' },
  { keyKey: 'keyF2', actionKey: 'actionRename' },
  { keyKey: 'keyDelete', actionKey: 'actionDelete' },
];

const NEXT_SECTIONS: SettingsSectionId[] = ['view', 'tags', 'keyboard', 'advanced'];

function StepNumber({ index, done }: { index: number; done?: boolean }) {
  return (
    <Box
      aria-hidden="true"
      data-testid="tutorial-step-marker"
      sx={{
        width: 22,
        height: 22,
        flexShrink: 0,
        borderRadius: '50%',
        bgcolor: done ? 'success.main' : 'primary.main',
        color: done ? 'success.contrastText' : 'primary.contrastText',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 12,
        fontWeight: 600,
      }}
    >
      {done ? <CheckIcon sx={{ fontSize: 15 }} /> : index}
    </Box>
  );
}

function Step({
  id,
  index,
  title,
  body,
  show,
  onClose,
  sample,
  onTry,
  done = false,
  nextUp = false,
}: {
  id: string;
  index: number;
  title: string;
  body: string;
  show?: CoachTarget;
  onClose?: () => void;
  /** "Try it" target: a directory of the sample library (null/undefined = no button). */
  sample?: string | null;
  onTry?: (dirPath: string) => void;
  /** The checklist counts this step as done (only known inside a redux store). */
  done?: boolean;
  /** The first step that is not done yet. */
  nextUp?: boolean;
}) {
  const { t } = useTranslation();
  const target = onClose && show ? show : null;
  const tryTarget = onClose && onTry && sample ? sample : null;
  const { available, highlight } = useCoachHighlight(target, {
    title,
    body,
    dismissLabel: t('coachDismiss'),
    closeHint: t('coachCloseHint'),
  });
  const hasActions = Boolean((target && available) || tryTarget);
  return (
    <Box
      component="li"
      data-done={done ? 'true' : undefined}
      data-next-up={nextUp ? 'true' : undefined}
      data-testid={`tutorial-step-${id}`}
      sx={{
        minWidth: 0,
        p: 1.5,
        border: 1,
        borderRadius: 1.5,
        borderColor: nextUp ? 'primary.main' : done ? 'success.main' : 'divider',
        bgcolor: nextUp ? (theme) => alpha(theme.palette.primary.main, 0.06) : 'transparent',
        display: 'flex',
        flexDirection: 'column',
        gap: 0.75,
      }}
    >
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1, minWidth: 0 }}>
        <StepNumber index={index} done={done} />
        <Typography variant="body2" sx={{ fontWeight: 600, flex: 1, minWidth: 0 }}>
          {title}
        </Typography>
        {done ? (
          <Chip
            size="small"
            variant="outlined"
            color="success"
            label={t('tutorialDone')}
            data-testid={`tutorial-done-${id}`}
            sx={{ height: 22, fontSize: 11 }}
          />
        ) : null}
        {nextUp ? (
          <Chip
            size="small"
            variant="outlined"
            color="primary"
            label={t('tutorialNextUp')}
            data-testid={`tutorial-next-up-${id}`}
            sx={{ height: 22, fontSize: 11 }}
          />
        ) : null}
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div">
        {body}
      </Typography>
      {hasActions ? (
        <Stack direction="row" sx={{ gap: 0.5, flexWrap: 'wrap', mt: 'auto' }}>
          {target && available ? (
            <Button
              size="small"
              data-testid={`tutorial-show-${target}`}
              startIcon={<VisibilityOutlinedIcon />}
              onClick={() => {
                // Close first: the dialog unmounts on the next render, the
                // spotlight starts on the control underneath right away.
                onClose?.();
                highlight();
              }}
              sx={{ px: 1, py: 0 }}
            >
              {t('coachShow')}
            </Button>
          ) : null}
          {tryTarget ? (
            <Button
              size="small"
              data-testid={`tutorial-try-${id}`}
              startIcon={<ArrowForwardOutlinedIcon />}
              onClick={() => {
                onClose?.();
                onTry?.(tryTarget);
              }}
              sx={{ px: 1, py: 0 }}
            >
              {t('tutorialTryInSample')}
            </Button>
          ) : null}
        </Stack>
      ) : null}
    </Box>
  );
}

function KeyCap({ children }: { children: string }) {
  return (
    <Box
      component="kbd"
      sx={{
        px: 0.75,
        py: 0.25,
        borderRadius: 0.75,
        border: 1,
        borderColor: 'divider',
        bgcolor: 'background.default',
        fontFamily: 'monospace',
        fontSize: 12,
        lineHeight: 1.5,
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </Box>
  );
}

/** A bordered section that starts folded: overline header (same look as `SettingsGroup`) + details on demand. */
function Fold({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <Accordion
      disableGutters
      elevation={0}
      data-testid={testId}
      // Collapsed content leaves the DOM entirely (nothing for find-in-page or
      // screen readers to trip over); it mounts as soon as the header is clicked.
      slotProps={{ transition: { unmountOnExit: true } }}
      sx={{
        border: 1,
        borderColor: 'divider',
        borderRadius: 2,
        bgcolor: 'background.paper',
        overflow: 'hidden',
        '&::before': { display: 'none' },
      }}
    >
      <AccordionSummary
        expandIcon={<ExpandMoreIcon />}
        sx={{ px: 2, py: 0, minHeight: 44, '& .MuiAccordionSummary-content': { my: 0.75 } }}
      >
        <Typography variant="overline" component="div" sx={{ color: 'text.secondary', lineHeight: 1.6 }}>
          {title}
        </Typography>
      </AccordionSummary>
      <AccordionDetails sx={{ px: 2, pb: 2, pt: 0 }}>{children}</AccordionDetails>
    </Accordion>
  );
}

interface QuickStartProps {
  onClose?: () => void;
  canTry: boolean;
  sampleLibrary: SampleLibraryLocation | null;
  onNavigateTo?: (locationId: string, dirPath: string) => void;
}

function StepList({
  onClose,
  canTry,
  sampleLibrary,
  onNavigateTo,
  progress,
}: QuickStartProps & { progress: OnboardingProgress | null }) {
  const { t } = useTranslation();
  return (
    <Box
      component="ol"
      sx={{
        m: 0,
        p: 2,
        listStyle: 'none',
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
        gap: 1.5,
      }}
    >
      {TUTORIAL_STEPS.map((step, index) => (
        <Step
          key={step.id}
          id={step.id}
          index={index + 1}
          title={t(step.tutorial.titleKey)}
          body={t(step.tutorial.bodyKey)}
          show={step.show}
          onClose={onClose}
          sample={
            canTry && step.sampleFolder && sampleLibrary
              ? sampleFolderDir(sampleLibrary, step.sampleFolder)
              : null
          }
          onTry={
            sampleLibrary && onNavigateTo
              ? (dirPath) => onNavigateTo(sampleLibrary.location.id, dirPath)
              : undefined
          }
          done={progress?.isDone(step) ?? false}
          nextUp={progress?.next?.id === step.id}
        />
      ))}
    </Box>
  );
}

function ProgressStepList(props: QuickStartProps): JSX.Element {
  const progress = useOnboardingProgress();
  return <StepList {...props} progress={progress} />;
}

/**
 * The quick start mirrors the checklist's progress only where a redux store
 * exists (the app); a focused test without a Provider keeps the static list.
 */
function QuickStartSteps(props: QuickStartProps): JSX.Element {
  const hasStore = useContext(ReactReduxContext) !== null;
  return hasStore ? <ProgressStepList {...props} /> : <StepList {...props} progress={null} />;
}

export function TutorialSection({
  onNavigate,
  onClose,
  sampleLibrary = null,
  onNavigateTo,
}: TutorialSectionProps) {
  const { t } = useTranslation();
  const canTry = Boolean(onNavigateTo) && sampleLibrary !== null;
  return (
    <Stack sx={{ gap: 2 }}>
      <SettingsGroup title={t('tutorialQuickStart')}>
        <QuickStartSteps
          onClose={onClose}
          canTry={canTry}
          sampleLibrary={sampleLibrary}
          onNavigateTo={onNavigateTo}
        />
      </SettingsGroup>

      <Fold title={t('tutorialConcepts')} testId="tutorial-concepts">
        <Stack sx={{ gap: 1.5 }}>
          {CONCEPTS.map((concept) => (
            <Box key={concept.labelKey} sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 500 }}>
                {t(concept.labelKey)}
              </Typography>
              <Typography variant="caption" color="text.secondary" component="div">
                {t(concept.hintKey)}
              </Typography>
            </Box>
          ))}
        </Stack>
      </Fold>

      <Fold title={t('tutorialPrivacy')} testId="tutorial-privacy">
        <Typography variant="body2" color="text.secondary">
          {t('tutorialPrivacyBody')}
        </Typography>
      </Fold>

      <Fold title={t('tutorialShortcuts')} testId="tutorial-shortcuts">
        <Box
          component="ul"
          sx={{
            m: 0,
            p: 0,
            listStyle: 'none',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
            gap: 1,
          }}
        >
          {SHORTCUTS.map((shortcut) => (
            <Stack
              key={shortcut.keyKey}
              component="li"
              direction="row"
              sx={{ alignItems: 'center', gap: 1, minWidth: 0 }}
            >
              <KeyCap>{t(shortcut.keyKey)}</KeyCap>
              <Typography variant="caption" color="text.secondary" noWrap>
                {t(shortcut.actionKey)}
              </Typography>
            </Stack>
          ))}
        </Box>
      </Fold>

      {onNavigate ? (
        <SettingsGroup title={t('tutorialNext')}>
          <Stack direction="row" sx={{ px: 2, py: 1.5, flexWrap: 'wrap', gap: 1 }}>
            {NEXT_SECTIONS.map((id) => {
              const Icon = SECTION_BY_ID[id].Icon;
              return (
                <Button
                  key={id}
                  variant="outlined"
                  size="small"
                  startIcon={<Icon />}
                  onClick={() => onNavigate(id)}
                >
                  {t(SECTION_BY_ID[id].labelKey)}
                </Button>
              );
            })}
          </Stack>
        </SettingsGroup>
      ) : null}
    </Stack>
  );
}

export default TutorialSection;
