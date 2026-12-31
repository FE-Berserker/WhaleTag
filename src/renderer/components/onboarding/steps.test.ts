/**
 * The shared onboarding step list (docs/10 §18): the tutorial's quick start
 * and the getting-started checklist read the same steps in the same order,
 * every key the list names exists, and "done" means exactly one fact per step.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import en from '../../locales/en/common.json';
import { SAMPLE_LABELS } from '../../../shared/sample-library';
import {
  ONBOARDING_STEPS,
  TUTORIAL_STEPS,
  isStepDone,
  type OnboardingFacts,
  type OnboardingStep,
  type SampleFolder,
} from './steps';

const nothing: OnboardingFacts = { hasLocation: false, hasCollection: false, hasIndex: false, milestones: [] };

describe('onboarding/steps', () => {
  it('orders the checklist steps and explains all but the last one in the tutorial', () => {
    assert.deepEqual(
      ONBOARDING_STEPS.map((step) => step.id),
      ['add-location', 'open-file', 'tag-file', 'save-search', 'build-index']
    );
    assert.deepEqual(
      TUTORIAL_STEPS.map((step) => step.id),
      ['add-location', 'open-file', 'tag-file', 'save-search']
    );
    assert.ok(TUTORIAL_STEPS.every((step) => step.tutorial), 'tutorial steps carry a paragraph');
  });

  it('only names locale keys that exist', () => {
    for (const step of ONBOARDING_STEPS) {
      const keys = [step.labelKey, step.hintKey];
      if (step.tutorial) keys.push(step.tutorial.titleKey, step.tutorial.bodyKey);
      if (step.settingsLabelKey) keys.push(step.settingsLabelKey);
      for (const key of keys) {
        assert.equal(typeof (en as Record<string, unknown>)[key], 'string', `missing locale key ${key}`);
      }
    }
  });

  it('judges each step by its own fact only', () => {
    const byId = Object.fromEntries(ONBOARDING_STEPS.map((step) => [step.id, step]));
    assert.equal(ONBOARDING_STEPS.filter((step) => isStepDone(step, nothing)).length, 0);

    assert.equal(isStepDone(byId['add-location'], { ...nothing, hasLocation: true }), true);
    assert.equal(isStepDone(byId['open-file'], { ...nothing, milestones: ['open-file'] }), true);
    assert.equal(isStepDone(byId['tag-file'], { ...nothing, milestones: ['tag-file'] }), true);
    assert.equal(isStepDone(byId['save-search'], { ...nothing, hasCollection: true }), true);
    assert.equal(isStepDone(byId['build-index'], { ...nothing, hasIndex: true }), true);

    // Cross-checks: a fact never completes a different step.
    assert.equal(isStepDone(byId['tag-file'], { ...nothing, milestones: ['open-file'] }), false);
    assert.equal(isStepDone(byId['add-location'], { ...nothing, hasCollection: true }), false);
    assert.equal(
      ONBOARDING_STEPS.filter((step) =>
        isStepDone(step, {
          hasLocation: true,
          hasCollection: true,
          hasIndex: true,
          milestones: ['open-file', 'tag-file'],
        })
      ).length,
      ONBOARDING_STEPS.length
    );
  });

  it('names a sample-library folder for exactly the steps that are tried on files', () => {
    const withFolder = ONBOARDING_STEPS.filter(hasSampleFolder);
    assert.deepEqual(
      withFolder.map((step) => [step.id, step.sampleFolder]),
      [
        ['open-file', 'root'],
        ['tag-file', 'readingList'],
        ['save-search', 'root'],
      ]
    );
    for (const step of withFolder) {
      assert.ok(step.tutorial, `${step.id} is explained in the tutorial`);
      if (step.sampleFolder !== 'root') {
        assert.ok(step.sampleFolder in SAMPLE_LABELS.en, `${step.id}: a folder every pack has`);
      }
    }
  });
});

function hasSampleFolder(
  step: OnboardingStep
): step is OnboardingStep & { sampleFolder: SampleFolder } {
  return step.sampleFolder !== undefined;
}
