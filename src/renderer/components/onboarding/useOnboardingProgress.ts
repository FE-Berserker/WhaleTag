import { useSelector } from 'react-redux';
import type { Milestone } from '-/reducers/settings';
import type { RootState } from '-/reducers';
import {
  ONBOARDING_STEPS,
  isStepDone,
  type OnboardingFacts,
  type OnboardingStep,
} from './steps';

/**
 * Live progress through the getting-started checklist, shared by the strip
 * above the file list (`GettingStartedStrip`) and the tutorial's quick start
 * (`settings/TutorialSection`) so the two always agree on what is done.
 *
 * Three steps are derived from state the app already keeps (a location
 * exists, a smart collection exists, full-text indexing is on); the other
 * two are milestones recorded where they happen (`settings.onboarding`).
 * Each selector returns a primitive, so a consumer only re-renders when one
 * of those facts flips — not on every file-list progress tick.
 */

const NO_MILESTONES: readonly Milestone[] = [];

export interface OnboardingProgress {
  isDone: (step: OnboardingStep) => boolean;
  doneCount: number;
  total: number;
  /** The first step that is not done yet, or undefined once all of them are. */
  next: OnboardingStep | undefined;
}

export function useOnboardingProgress(): OnboardingProgress {
  const hasLocation = useSelector(
    (state: RootState) => (state.locations?.items?.length ?? 0) > 0
  );
  const hasCollection = useSelector(
    (state: RootState) =>
      (state.savedsearches?.items?.length ?? 0) +
        (state.savedsearches?.collections?.length ?? 0) >
      0
  );
  const hasIndex = useSelector(
    (state: RootState) => (state.settings?.fulltextPaths?.length ?? 0) > 0
  );
  const milestones = useSelector(
    (state: RootState) => state.settings?.onboarding?.milestones ?? NO_MILESTONES
  );
  const facts: OnboardingFacts = { hasLocation, hasCollection, hasIndex, milestones };
  const isDone = (step: OnboardingStep): boolean => isStepDone(step, facts);
  return {
    isDone,
    doneCount: ONBOARDING_STEPS.filter(isDone).length,
    total: ONBOARDING_STEPS.length,
    next: ONBOARDING_STEPS.find((step) => !isDone(step)),
  };
}
