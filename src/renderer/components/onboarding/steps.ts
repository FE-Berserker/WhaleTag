import type { Milestone } from '-/reducers/settings';
import type { CoachTarget } from '-/hooks/useCoachHighlight';
import type { SampleLabels } from '../../../shared/sample-library';
import type { SettingsSectionId } from '../settings/meta';

/**
 * The one list of things a new user should do once, in order (docs/10 §18).
 * The tutorial's quick start (`settings/TutorialSection`) renders the steps
 * that have a paragraph, the getting-started checklist (`GettingStartedStrip`)
 * tracks all of them — so "Next: …" on the strip always names a step the
 * tutorial explains, and adding a step here shows up in both places.
 */
export type OnboardingStepId = 'add-location' | 'open-file' | 'tag-file' | 'save-search' | 'build-index';

export interface OnboardingStep {
  id: OnboardingStepId;
  /** Short label: checklist rows and the strip's "Next: …". */
  labelKey: string;
  /** One line on how to do it, under an undone checklist row. */
  hintKey: string;
  /** Quick-start paragraph in the tutorial; checklist-only steps leave it out. */
  tutorial?: { titleKey: string; bodyKey: string };
  /** Pulses the control the step describes (see `hooks/useCoachHighlight`). */
  show?: CoachTarget;
  /** Opens Settings on this section instead of highlighting a control. */
  settingsSection?: SettingsSectionId;
  settingsLabelKey?: string;
  /**
    * Where in the sample library this step is best tried: the folder (a key
    * of the pack's `SAMPLE_LABELS`, named in the library's language) or the
    * library's root. The tutorial turns it into a "Try it in the sample
    * library" button once the library is a location.
    */
  sampleFolder?: SampleFolder;
  /** The host owns this action (MainLayout opens the add-location dialog). */
  addLocation?: true;
}

export type SampleFolder = keyof SampleLabels | 'root';

// Static literals on purpose: scripts/check-unused-locale-keys.test.ts only
// sees keys written as quoted strings.
export const ONBOARDING_STEPS: readonly OnboardingStep[] = [
  {
    id: 'add-location',
    labelKey: 'gettingStartedAddLocation',
    hintKey: 'gettingStartedAddLocationHint',
    tutorial: { titleKey: 'tutorialStep1Title', bodyKey: 'tutorialStep1Body' },
    show: 'add-location',
    addLocation: true,
  },
  {
    id: 'open-file',
    labelKey: 'gettingStartedOpenFile',
    hintKey: 'gettingStartedOpenFileHint',
    tutorial: { titleKey: 'tutorialStep2Title', bodyKey: 'tutorialStep2Body' },
    show: 'views',
    sampleFolder: 'root',
  },
  {
    id: 'tag-file',
    labelKey: 'gettingStartedTagFile',
    hintKey: 'gettingStartedTagFileHint',
    tutorial: { titleKey: 'tutorialStep3Title', bodyKey: 'tutorialStep3Body' },
    show: 'properties',
    // Files with ratings and a "reading" tag: something to tag right away.
    sampleFolder: 'readingList',
  },
  {
    id: 'save-search',
    labelKey: 'gettingStartedSaveSearch',
    hintKey: 'gettingStartedSaveSearchHint',
    tutorial: { titleKey: 'tutorialStep4Title', bodyKey: 'tutorialStep4Body' },
    show: 'search',
    // Every file carries the "sample" tag, so one search finds them all.
    sampleFolder: 'root',
  },
  {
    id: 'build-index',
    labelKey: 'gettingStartedBuildIndex',
    hintKey: 'gettingStartedBuildIndexHint',
    settingsSection: 'advanced',
    settingsLabelKey: 'settingsSectionAdvanced',
  },
];

/** A step the tutorial explains (so `tutorial` is always there to read). */
export interface TutorialStep extends OnboardingStep {
  tutorial: { titleKey: string; bodyKey: string };
}

/** The tutorial's quick start: every step with a paragraph, in checklist order. */
export const TUTORIAL_STEPS: readonly TutorialStep[] = ONBOARDING_STEPS.filter(
  (step): step is TutorialStep => step.tutorial !== undefined
);

/** What the app already knows when judging the checklist. */
export interface OnboardingFacts {
  hasLocation: boolean;
  hasCollection: boolean;
  hasIndex: boolean;
  /** The two steps nothing else leaves a trace of, recorded where they happen. */
  milestones: readonly Milestone[];
}

export function isStepDone(step: OnboardingStep, facts: OnboardingFacts): boolean {
  switch (step.id) {
    case 'add-location':
      return facts.hasLocation;
    case 'open-file':
      return facts.milestones.includes('open-file');
    case 'tag-file':
      return facts.milestones.includes('tag-file');
    case 'save-search':
      return facts.hasCollection;
    case 'build-index':
      return facts.hasIndex;
  }
}
