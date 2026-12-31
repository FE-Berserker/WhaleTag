import type { AnyAction } from 'redux';
import {
  DEFAULT_KEYBINDINGS,
  sanitizeKeybindings,
  type KeyAction,
} from '../../domain/keybindings';
import { REMOVE_LOCATION, type RemoveLocationAction } from '-/reducers/locations';
import { REMOVE_STAGE } from '-/reducers/workflow';

/**
 * System domain of the settings slice: default location, auto-update,
 * keybindings, task reminder (+ the two cross-slice reactions:
 * REMOVE_LOCATION / REMOVE_STAGE). Split out of the old god-slice
 * `settings.ts` (docs/01 §13) — verbatim fields / actions / migrations /
 * reducer cases.
 */
export interface SystemFields {
  /**
   * Location to auto-open on startup. `null` = no default (restore whatever
   * was last active). Cleared automatically when the location is removed.
   */
  defaultLocationId: string | null;
  /**
   * Phase 6: when true, main process auto-checks GitHub Releases ~5s after
   * `whenReady` for a newer version and pushes `app:update-available` to the
   * renderer. The manual "Check for updates" button in Settings always works
   * regardless of this flag (the user can opt out of the *background* check
   * without losing the manual trigger). Default `true` — the standard
   * desktop-app experience.
   */
  autoUpdateCheck: boolean;
  /**
   * Customizable key→action bindings for the file list (Settings ▸ Keyboard).
   * Keys are normalized `KeyboardEvent.key` tokens (see `renderer/domain/keybindings`);
   * values are `KeyAction`. A missing key (or one sanitized away) means "no
   * action" — the browser default for that key is preserved, which is what
   * lets Tab fall back to focus traversal when the user sets it to 'none'.
   * Defaults live in `DEFAULT_KEYBINDINGS`; persisted values are sanitized on
   * load via `sanitizeKeybindings`.
   */
  keybindings: Record<string, KeyAction>;
  /**
   * Task reminder: on startup, check the monitored location for files tagged
   * with a pending workflow status (not-started / in-progress) and list them.
   * Off by default.
   */
  taskReminderEnabled: boolean;
  /** Location id whose pending tasks are checked on startup; null = none chosen. */
  taskReminderLocationId: string | null;
  /**
   * Workflow stage IDs that count as "pending" for the startup task reminder.
   * `null` means the user has not configured it yet and the defaults should be
   * derived from the current workflow stages. Empty array = explicitly none.
   */
  taskReminderStageIds: string[] | null;
  /**
   * First-run tips (the `TipsBanner` strip above the file list, docs/10 §18)
   * the user has dismissed. Empty = show all of them. "Show tips again" in the
   * tutorial resets this to `[]`.
   */
  tipsDismissed: TipId[];
  /**
   * Getting-started checklist (the `GettingStartedStrip` above the file list,
   * docs/10 §18): milestones for the two steps that leave no trace in any
   * other slice ("opened a file", "tagged a file") plus the user's dismissal
   * of the strip. The remaining steps are derived from state (a location or a
   * smart collection exists, full-text indexing is on) and are not stored.
   */
  onboarding: OnboardingFields;
}

/**
 * Ids of the first-run tips; the banner's `TIPS` list is the source of the
 * order. `board` / `calendar` / `graph` only show while that view is active.
 */
export type TipId =
  | 'views'
  | 'properties'
  | 'search'
  | 'board'
  | 'calendar'
  | 'graph'
  | 'shortcuts';

/** Checklist steps that cannot be derived from the rest of the store. */
export type Milestone = 'open-file' | 'tag-file';

export interface OnboardingFields {
  milestones: Milestone[];
  /** True once the user closed the strip; "Show again" in the tutorial resets it. */
  checklistDismissed: boolean;
  /**
   * True once the user answered the first-run dialog (docs/10 §18). It is
   * one-time per profile and `resetOnboarding()` leaves it alone: that
   * button brings the tips and checklist back, not the welcome dialog.
   */
  firstRunDismissed: boolean;
}

export const onboardingInitial: OnboardingFields = {
  milestones: [],
  checklistDismissed: false,
  firstRunDismissed: false,
};

export const systemInitial: SystemFields = {
  defaultLocationId: null,
  autoUpdateCheck: true,
  // Fresh copy so accidental mutation of initialState never bleeds into the
  // shared DEFAULT_KEYBINDINGS reference (the reducer always treats state as
  // immutable, but defense-in-depth is cheap here).
  keybindings: { ...DEFAULT_KEYBINDINGS },
  taskReminderEnabled: false,
  taskReminderLocationId: null,
  taskReminderStageIds: null,
  tipsDismissed: [],
  onboarding: { milestones: [], checklistDismissed: false, firstRunDismissed: false },
};

// --- Action types ------------------------------------------------------------
export const SET_DEFAULT_LOCATION = 'settings/SET_DEFAULT_LOCATION';
export const SET_AUTO_UPDATE_CHECK = 'settings/SET_AUTO_UPDATE_CHECK';
export const SET_KEYBINDING = 'settings/SET_KEYBINDING';
export const RESET_KEYBINDINGS = 'settings/RESET_KEYBINDINGS';
export const SET_TASK_REMINDER_ENABLED = 'settings/SET_TASK_REMINDER_ENABLED';
export const SET_TASK_REMINDER_LOCATION_ID =
  'settings/SET_TASK_REMINDER_LOCATION_ID';
export const SET_TASK_REMINDER_STAGE_IDS =
  'settings/SET_TASK_REMINDER_STAGE_IDS';
export const DISMISS_TIP = 'settings/DISMISS_TIP';
export const RESET_TIPS = 'settings/RESET_TIPS';
export const MARK_MILESTONE = 'settings/MARK_MILESTONE';
export const DISMISS_CHECKLIST = 'settings/DISMISS_CHECKLIST';
export const RESET_ONBOARDING = 'settings/RESET_ONBOARDING';
export const DISMISS_FIRST_RUN = 'settings/DISMISS_FIRST_RUN';

export interface SetDefaultLocationAction extends AnyAction {
  type: typeof SET_DEFAULT_LOCATION;
  payload: string | null; // null = clear default
}
export interface SetAutoUpdateCheckAction extends AnyAction {
  type: typeof SET_AUTO_UPDATE_CHECK;
  /** `true` enables the 5s-delayed startup check; the manual button is always available. */
  payload: boolean;
}
export interface SetKeybindingAction extends AnyAction {
  type: typeof SET_KEYBINDING;
  /** `token` = normalized key (see `renderer/domain/keybindings`); `action === 'none'`
   *  removes the binding so the browser default for that key is restored
   *  (e.g. Tab → focus traversal). */
  payload: { token: string; action: KeyAction };
}
export interface ResetKeybindingsAction extends AnyAction {
  type: typeof RESET_KEYBINDINGS;
}
export interface SetTaskReminderEnabledAction extends AnyAction {
  type: typeof SET_TASK_REMINDER_ENABLED;
  payload: boolean;
}
export interface SetTaskReminderLocationIdAction extends AnyAction {
  type: typeof SET_TASK_REMINDER_LOCATION_ID;
  payload: string | null;
}
export interface SetTaskReminderStageIdsAction extends AnyAction {
  type: typeof SET_TASK_REMINDER_STAGE_IDS;
  payload: string[] | null;
}
export interface DismissTipAction extends AnyAction {
  type: typeof DISMISS_TIP;
  payload: TipId;
}
export interface ResetTipsAction extends AnyAction {
  type: typeof RESET_TIPS;
}
export interface MarkMilestoneAction extends AnyAction {
  type: typeof MARK_MILESTONE;
  payload: Milestone;
}
export interface DismissChecklistAction extends AnyAction {
  type: typeof DISMISS_CHECKLIST;
}
export interface ResetOnboardingAction extends AnyAction {
  type: typeof RESET_ONBOARDING;
}
export interface DismissFirstRunAction extends AnyAction {
  type: typeof DISMISS_FIRST_RUN;
}

// --- Action creators ---------------------------------------------------------
export function setDefaultLocation(
  id: string | null
): SetDefaultLocationAction {
  return { type: SET_DEFAULT_LOCATION, payload: id };
}

/** Phase 6: toggle the 5s-delayed startup GitHub Releases check. */
export function setAutoUpdateCheck(enabled: boolean): SetAutoUpdateCheckAction {
  return { type: SET_AUTO_UPDATE_CHECK, payload: enabled };
}

export function setKeybinding(
  token: string,
  action: KeyAction
): SetKeybindingAction {
  return { type: SET_KEYBINDING, payload: { token, action } };
}

export function resetKeybindings(): ResetKeybindingsAction {
  return { type: RESET_KEYBINDINGS };
}

export function setTaskReminderEnabled(
  enabled: boolean
): SetTaskReminderEnabledAction {
  return { type: SET_TASK_REMINDER_ENABLED, payload: enabled };
}

export function setTaskReminderLocationId(
  id: string | null
): SetTaskReminderLocationIdAction {
  return { type: SET_TASK_REMINDER_LOCATION_ID, payload: id };
}

export function setTaskReminderStageIds(
  ids: string[] | null
): SetTaskReminderStageIdsAction {
  return { type: SET_TASK_REMINDER_STAGE_IDS, payload: ids };
}

/** Hides one first-run tip for good (until `resetTips()`). Idempotent. */
export function dismissTip(id: TipId): DismissTipAction {
  return { type: DISMISS_TIP, payload: id };
}

export function resetTips(): ResetTipsAction {
  return { type: RESET_TIPS };
}

/** Records a getting-started step the user has performed. Idempotent. */
export function markMilestone(id: Milestone): MarkMilestoneAction {
  return { type: MARK_MILESTONE, payload: id };
}

/** Hides the getting-started checklist strip (until `resetOnboarding()`). */
export function dismissChecklist(): DismissChecklistAction {
  return { type: DISMISS_CHECKLIST };
}

/** Clears every milestone and brings the dismissed checklist back. */
export function resetOnboarding(): ResetOnboardingAction {
  return { type: RESET_ONBOARDING };
}

/** Answers the first-run dialog so it is not shown again. */
export function dismissFirstRun(): DismissFirstRunAction {
  return { type: DISMISS_FIRST_RUN };
}

// --- Migration (redux-persist backfill) --------------------------------------
export function migrateSystem<T extends SystemFields>(base: T): T {
  let next = base;
  if (next.defaultLocationId === undefined)
    next = { ...next, defaultLocationId: null };
  // Keybindings: backfill defaults for pre-keybindings persisted state, and
  // sanitize otherwise (drop unknown tokens / actions and 'none' entries so a
  // corrupt or hand-edited store can't crash handleKeyDown or shadow a real
  // key). Defaults are spread so the reducer never shares mutable state with
  // the `DEFAULT_KEYBINDINGS` export.
  //
  // CRITICAL: only allocate a new `base` object when sanitization actually
  // drops or changes something. `sanitizeKeybindings` always returns a fresh
  // object (by design — it must not alias the input), so naively wrapping it
  // in `base = { ...base, keybindings: sanitized }` would make every persisted
  // settings look "modified" to redux-persist's `autoMergeLevel1`
  // reconciler. That reconciler skips rehydration whenever
  // `originalState[key] !== reducedState[key]`, so an identity-different
  // keybindings object would silently drop the entire rehydrated settings
  // slice (themeMode, language, viewDepth, etc. all revert to defaults on
  // every restart) — which is the original H.25 bug. Comparing against the
  // previous keybindings keeps rehydration alive while still cleaning up
  // hand-edited blobs that need it.
  if (next.keybindings === undefined) {
    next = { ...next, keybindings: { ...DEFAULT_KEYBINDINGS } };
  } else {
    // WCAG 2.1.2: `Tab: 'switchView'` was the old default and trapped keyboard
    // focus inside the file list. Drop exactly that legacy default so browser
    // focus traversal works again; a user can still re-bind Tab explicitly.
    // Only allocate when the legacy entry is present, otherwise the H.25
    // `autoMergeLevel1` identity trap comes back.
    let migrated = next.keybindings;
    if (migrated.Tab === 'switchView') {
      migrated = { ...migrated };
      delete migrated.Tab;
    }
    const sanitized = sanitizeKeybindings(migrated);
    const prev = migrated;
    let bindingsChanged = Object.keys(sanitized).length !== Object.keys(prev).length;
    if (!bindingsChanged) {
      for (const token of Object.keys(sanitized)) {
        if (sanitized[token] !== prev[token]) {
          bindingsChanged = true;
          break;
        }
      }
    }
    if (migrated !== next.keybindings || bindingsChanged) {
      next = { ...next, keybindings: sanitized };
    }
  }
  if (next.taskReminderEnabled === undefined)
    next = { ...next, taskReminderEnabled: false };
  if (next.taskReminderLocationId === undefined)
    next = { ...next, taskReminderLocationId: null };
  if (next.taskReminderStageIds === undefined)
    next = { ...next, taskReminderStageIds: null };
  // Backfill only. The default state already carries `[]`, so this never
  // allocates on the REHYDRATE path (see the keybindings note above).
  if (next.tipsDismissed === undefined)
    next = { ...next, tipsDismissed: [] };
  if (next.onboarding === undefined)
    next = { ...next, onboarding: { ...onboardingInitial } };
  // Profiles saved before the first-run dialog existed carry an onboarding
  // object without the flag; allocate once to backfill it.
  if (next.onboarding !== undefined && typeof next.onboarding.firstRunDismissed !== 'boolean')
    next = { ...next, onboarding: { ...next.onboarding, firstRunDismissed: false } };
  return next;
}

// --- Reducer (this domain's cases, incl. the cross-slice reactions) ----------
export function reduceSystem<T extends SystemFields>(
  state: T,
  action: AnyAction
): T {
  switch (action.type) {
    case SET_DEFAULT_LOCATION:
      return { ...state, defaultLocationId: action.payload };
    case SET_AUTO_UPDATE_CHECK:
      return { ...state, autoUpdateCheck: action.payload };
    case SET_KEYBINDING: {
      // Rename the payload's `action` field to avoid shadowing the reducer's
      // `action` param. Setting a key to 'none' removes it entirely so the
      // browser default (e.g. Tab focus traversal) is restored for that key.
      const { token, action: keyAction } = action.payload;
      const keybindings = { ...state.keybindings };
      if (keyAction === 'none') delete keybindings[token];
      else keybindings[token] = keyAction;
      return { ...state, keybindings };
    }
    case RESET_KEYBINDINGS:
      return { ...state, keybindings: { ...DEFAULT_KEYBINDINGS } };
    case SET_TASK_REMINDER_ENABLED:
      return { ...state, taskReminderEnabled: action.payload };
    case SET_TASK_REMINDER_LOCATION_ID:
      return { ...state, taskReminderLocationId: action.payload };
    case SET_TASK_REMINDER_STAGE_IDS:
      return { ...state, taskReminderStageIds: action.payload };
    case DISMISS_TIP: {
      if (state.tipsDismissed.includes(action.payload)) return state;
      return { ...state, tipsDismissed: [...state.tipsDismissed, action.payload] };
    }
    case RESET_TIPS:
      return state.tipsDismissed.length === 0
        ? state
        : { ...state, tipsDismissed: [] };
    case MARK_MILESTONE: {
      // Tests (and hand-edited stores) may carry a `settings` slice without
      // the onboarding field; fall back to the initial value instead of
      // crashing on `undefined.milestones`.
      const onboarding = state.onboarding ?? onboardingInitial;
      if (onboarding.milestones.includes(action.payload)) return state;
      return {
        ...state,
        onboarding: {
          ...onboarding,
          milestones: [...onboarding.milestones, action.payload],
        },
      };
    }
    case DISMISS_CHECKLIST: {
      const onboarding = state.onboarding ?? onboardingInitial;
      if (onboarding.checklistDismissed) return state;
      return { ...state, onboarding: { ...onboarding, checklistDismissed: true } };
    }
    case RESET_ONBOARDING: {
      const onboarding = state.onboarding ?? onboardingInitial;
      if (onboarding.milestones.length === 0 && !onboarding.checklistDismissed) {
        return state;
      }
      return {
        ...state,
        onboarding: { milestones: [], checklistDismissed: false, firstRunDismissed: onboarding.firstRunDismissed ?? false },
      };
    }
    case DISMISS_FIRST_RUN: {
      const onboarding = state.onboarding ?? onboardingInitial;
      if (onboarding.firstRunDismissed) return state;
      return { ...state, onboarding: { ...onboarding, firstRunDismissed: true } };
    }
    case REMOVE_STAGE: {
      // A deleted workflow stage should no longer count as pending.
      const removedId = action.payload as string;
      const ids = state.taskReminderStageIds;
      if (!ids || !ids.includes(removedId)) return state;
      return {
        ...state,
        taskReminderStageIds: ids.filter((id) => id !== removedId),
      };
    }
    case REMOVE_LOCATION: {
      // Drop the default and the reminder target if the removed location was it.
      const removed = (action as RemoveLocationAction).payload;
      let next = state;
      if (next.defaultLocationId === removed)
        next = { ...next, defaultLocationId: null };
      if (next.taskReminderLocationId === removed)
        next = { ...next, taskReminderLocationId: null };
      return next;
    }
    default:
      return state;
  }
}
