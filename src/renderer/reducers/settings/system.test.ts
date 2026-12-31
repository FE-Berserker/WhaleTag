/**
 * Getting-started checklist state (docs/10 §18): milestones are idempotent,
 * dismissing and resetting touch both fields, a settings slice without the
 * `onboarding` field (hand-edited store, test doubles) does not crash the
 * reducer, and the migration keeps the REHYDRATE identity trap (H.25) at bay.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DISMISS_FIRST_RUN,
  DISMISS_CHECKLIST,
  MARK_MILESTONE,
  RESET_ONBOARDING,
  dismissFirstRun,
  dismissChecklist,
  markMilestone,
  migrateSystem,
  reduceSystem,
  resetOnboarding,
  systemInitial,
  type SystemFields,
} from './system';

describe('settings/system — getting-started checklist', () => {
  it('records each milestone once, in order, without touching the initial state', () => {
    let state = reduceSystem(systemInitial, markMilestone('open-file'));
    assert.deepEqual(state.onboarding.milestones, ['open-file']);

    const again = reduceSystem(state, markMilestone('open-file'));
    assert.equal(again, state, 'duplicate milestone keeps the same reference');

    state = reduceSystem(state, markMilestone('tag-file'));
    assert.deepEqual(state.onboarding.milestones, ['open-file', 'tag-file']);
    assert.equal(state.onboarding.checklistDismissed, false);
    assert.deepEqual(systemInitial.onboarding, {
      milestones: [],
      checklistDismissed: false,
      firstRunDismissed: false,
    });
  });

  it('dismisses the checklist once and reset clears both fields', () => {
    let state = reduceSystem(systemInitial, markMilestone('open-file'));
    state = reduceSystem(state, dismissChecklist());
    assert.equal(state.onboarding.checklistDismissed, true);

    const again = reduceSystem(state, dismissChecklist());
    assert.equal(again, state, 'second dismissal is a no-op');

    const reset = reduceSystem(state, resetOnboarding());
    assert.deepEqual(reset.onboarding, {
      milestones: [],
      checklistDismissed: false,
      firstRunDismissed: false,
    });
    assert.equal(reduceSystem(reset, resetOnboarding()), reset, 'reset on a fresh state is a no-op');
  });

  it('dismisses the first-run dialog once; the checklist reset keeps that flag', () => {
    const state = reduceSystem(systemInitial, dismissFirstRun());
    assert.equal(state.onboarding.firstRunDismissed, true);
    assert.equal(
      reduceSystem(state, dismissFirstRun()),
      state,
      'second dismissal keeps the same reference'
    );
    assert.equal(state.onboarding.checklistDismissed, false, 'does not touch the checklist');

    // "Show the getting-started checklist again" must not bring the startup
    // dialog back with it.
    const reset = reduceSystem(state, resetOnboarding());
    assert.equal(reset.onboarding.firstRunDismissed, true);
    assert.deepEqual(reset.onboarding.milestones, []);
    assert.equal(reset.onboarding.checklistDismissed, false);
  });

  it('exposes the action shape the devtools show', () => {
    assert.deepEqual(markMilestone('tag-file'), { type: MARK_MILESTONE, payload: 'tag-file' });
    assert.deepEqual(dismissChecklist(), { type: DISMISS_CHECKLIST });
    assert.deepEqual(dismissFirstRun(), { type: DISMISS_FIRST_RUN });
    assert.deepEqual(resetOnboarding(), { type: RESET_ONBOARDING });
  });

  it('tolerates a settings slice without the onboarding field', () => {
    const legacy: Partial<SystemFields> = { ...systemInitial };
    delete legacy.onboarding;
    const state = legacy as SystemFields;

    const marked = reduceSystem(state, markMilestone('tag-file'));
    assert.deepEqual(marked.onboarding, {
      milestones: ['tag-file'],
      checklistDismissed: false,
      firstRunDismissed: false,
    });
    assert.equal(reduceSystem(state, dismissChecklist()).onboarding.checklistDismissed, true);
    assert.equal(reduceSystem(state, dismissFirstRun()).onboarding.firstRunDismissed, true);
    assert.equal(reduceSystem(state, resetOnboarding()), state, 'nothing to reset → same reference');
  });

  it('migrateSystem backfills onboarding only when it is missing', () => {
    assert.equal(migrateSystem(systemInitial), systemInitial, 'present → identity kept');

    const legacy: Partial<SystemFields> = { ...systemInitial };
    delete legacy.onboarding;
    const migrated = migrateSystem(legacy as SystemFields);
    assert.notEqual(migrated, legacy);
    assert.deepEqual(migrated.onboarding, {
      milestones: [],
      checklistDismissed: false,
      firstRunDismissed: false,
    });
  });

  it('migrateSystem leaves an onboarding slice that already has the flag alone', () => {
    const dismissed: SystemFields = reduceSystem(systemInitial, dismissFirstRun());
    assert.equal(migrateSystem(dismissed), dismissed, 'present → identity kept');

    // A profile saved by an older build has `onboarding` without the flag:
    // it is filled in as "not dismissed" — never as a fresh object otherwise.
    const older: SystemFields = {
      ...systemInitial,
      onboarding: {
        milestones: ['open-file'],
        checklistDismissed: true,
      } as SystemFields['onboarding'],
    };
    const migrated = migrateSystem(older);
    assert.notEqual(migrated, older);
    assert.deepEqual(migrated.onboarding, {
      milestones: ['open-file'],
      checklistDismissed: true,
      firstRunDismissed: false,
    });
  });
});
