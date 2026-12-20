import { useEffect, useState } from 'react';

import { ipcApi } from '-/services/ipc-api';
import { errorMessage } from '-/services/errors';
import { forgetSharePassword, rememberSharePassword } from '../../domain/share-credentials';
import { SHARE_CHANGED_EVENT } from '../../domain/share-network';
import { suggestShareName } from '../../../shared/win-share-rules';
import type { WinShareConfig, WinShareStatus } from '../../../shared/win-share-types';
import {
  buildApplyRequest,
  draftFromConfig,
  folderKey,
  isDirty,
  isPoolChanged,
  newKey,
  shareProblems,
  userProblems,
  type Draft,
  type DraftShare,
  type DraftUser,
  type NameProblem,
  type ShareProblem,
} from './draft';

/** What the "Folder sharing" pane reads and may change; the forms it opens beside the rows stay with the pane. */
export interface WinShareDraft {
  /** The last snapshot from main; null until the first one arrived. */
  status: WinShareStatus | null;
  /** The rows as they are edited; null until the snapshot arrived. */
  draft: Draft | null;
  /** What is saved; null until the snapshot arrived. */
  config: WinShareConfig | null;
  shares: DraftShare[];
  users: DraftUser[];
  /** The rows may be edited: the draft exists, nothing is on its way, and this is Windows. */
  canEdit: boolean;
  /** What is wrong with each shared-folder row, in its order; null where the row is sound. */
  problems: (ShareProblem | null)[];
  /** What is wrong with each share-user row, in its order; null where the row is sound. */
  userIssues: (NameProblem | null)[];
  /** A share Windows no longer has; it comes back by applying the list as it stands. */
  shareMissing: boolean;
  /** Whether Apply may be pressed. */
  canApply: boolean;
  /** An apply is on its way. */
  busy: boolean;
  /** The keep-awake switch (docs/22 §3.7): on in the saved settings. */
  keepAwake: boolean;
  canToggleKeepAwake: boolean;
  /** The keep-awake switch is being turned; it is the only control that waits. */
  keepAwakeBusy: boolean;
  /** The keep-awake switch failed to turn; its own wording, as nothing was "applied". */
  keepAwakeError: string | null;
  error: string | null;
  /** What happened on the last apply, for the line beside Apply. */
  notice: 'applied' | 'cancelled' | null;
  /** How many applies went through; it changes whenever the draft was replaced by what Windows now has. */
  applied: number;
  /** Set when Windows took the changes but something around them did not work. */
  warning: string | null;
  patchShare: (key: number, patch: Partial<DraftShare>) => void;
  patchUser: (key: number, patch: Partial<DraftUser>) => void;
  removeShare: (key: number) => void;
  removeUser: (key: number) => void;
  /** Puts a share user at the end of the list; a new user is not saved until the next apply. */
  addUser: (user: { name: string; persisted: boolean; password?: string }) => void;
  /** Puts a folder on the list with a suggested share name; false when it is already on it. */
  addFolder: (dir: string) => boolean;
  /** Sends the draft in one `share:apply`; does nothing while it may not be applied. */
  submit: () => void;
  /** Turns the keep-awake switch; it takes effect at once, with no UAC prompt and nothing to apply. */
  toggleKeepAwake: (enabled: boolean) => void;
  /** A failure outside this hook — a copy, say — goes to the pane's error line. */
  reportError: (message: string) => void;
  dismissError: () => void;
  dismissKeepAwakeError: () => void;
}

/**
 * The draft of the "Folder sharing" pane and what follows from it: what is
 * wrong with each row, whether Apply may be pressed, and the two ways out —
 * one apply for the rows, an immediate turn for the keep-awake switch.
 * `formsClosed` says no form is open beside the rows (a user being added, a
 * password being changed, a removal being asked about): nothing is applied
 * while one of them is.
 */
export function useWinShareDraft(formsClosed: boolean): WinShareDraft {
  const [status, setStatus] = useState<WinShareStatus | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [keepAwakeBusy, setKeepAwakeBusy] = useState(false);
  const [keepAwakeError, setKeepAwakeError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<'applied' | 'cancelled' | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [applied, setApplied] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void ipcApi
      .getWinShareStatus()
      .then((s) => {
        if (cancelled) return;
        setStatus(s);
        setDraft(draftFromConfig(s.config));
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const patchShare = (key: number, p: Partial<DraftShare>): void =>
    setDraft((d) =>
      d ? { ...d, shares: d.shares.map((s) => (s.key === key ? { ...s, ...p } : s)) } : d
    );
  const patchUser = (key: number, p: Partial<DraftUser>): void =>
    setDraft((d) =>
      d ? { ...d, users: d.users.map((u) => (u.key === key ? { ...u, ...p } : u)) } : d
    );
  const removeShare = (key: number): void =>
    setDraft((d) => (d ? { ...d, shares: d.shares.filter((s) => s.key !== key) } : d));
  const removeUser = (key: number): void =>
    setDraft((d) => (d ? { ...d, users: d.users.filter((u) => u.key !== key) } : d));
  const addUser = (user: { name: string; persisted: boolean; password?: string }): void =>
    setDraft((d) => (d ? { ...d, users: [...d.users, { key: newKey(), ...user }] } : d));

  const config = status?.config ?? null;
  const shares = draft?.shares ?? [];
  const users = draft?.users ?? [];
  const canEdit = draft !== null && !busy && status?.supported === true;
  const problems = shareProblems(shares);
  const userIssues = userProblems(users);
  /** A share Windows no longer has comes back by applying the list as it stands. */
  const shareMissing = status !== null && status.actual.some((a) => a === null);
  const poolChanged = draft !== null && config !== null && isPoolChanged(draft, config);
  const dirty = draft !== null && config !== null && isDirty(draft, config, shareMissing);
  const canApply =
    canEdit &&
    dirty &&
    problems.every((p) => p === null) &&
    userIssues.every((p) => p === null) &&
    formsClosed;
  const keepAwake = config?.keepAwake === true;
  const canToggleKeepAwake = status?.supported === true && !busy && !keepAwakeBusy;

  /** Called with a folder chosen from one of the locations. */
  const addFolder = (dir: string): boolean => {
    if (!draft) return false;
    if (shares.some((s) => folderKey(s.folderPath) === folderKey(dir))) return false;
    setDraft({
      ...draft,
      shares: [...draft.shares, { key: newKey(), folderPath: dir, shareName: suggestShareName(dir) }],
    });
    return true;
  };

  const submit = (): void => {
    if (!draft || !config || !canApply) return;
    const { request, removedUsers } = buildApplyRequest(draft, config, poolChanged);
    setBusy(true);
    setError(null);
    setNotice(null);
    setWarning(null);
    void ipcApi
      .applyWinShare(request)
      .then((r) => {
        // A declined prompt leaves everything as it was: the draft stays, so
        // "Apply" can simply be pressed again.
        if (r.cancelled) {
          setNotice('cancelled');
          return;
        }
        // The sidebar and the workbenches re-read which locations share or are shared.
        window.dispatchEvent(new window.Event(SHARE_CHANGED_EVENT));
        setWarning(r.warning);
        // Passwords set by this apply stay in memory for the rest of the app
        // run so they can still be copied; a deleted account is forgotten.
        for (const name of removedUsers) forgetSharePassword(name);
        for (const u of draft.users) {
          if (u.password) rememberSharePassword(u.name, u.password);
        }
        setStatus(r.status);
        setDraft(draftFromConfig(r.status.config));
        setNotice('applied');
        setApplied((count) => count + 1);
      })
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setBusy(false));
  };

  /**
   * Turns the keep-awake switch (docs/22 §3.7). It takes effect at once — no
   * UAC prompt, nothing to apply — and the answered snapshot replaces the
   * status. The draft is left alone: the switch touches neither the folders
   * nor the users, so unsaved edits stay in place.
   */
  const toggleKeepAwake = (enabled: boolean): void => {
    setKeepAwakeBusy(true);
    setKeepAwakeError(null);
    void ipcApi
      .setShareKeepAwake(enabled)
      .then((s) => setStatus(s))
      .catch((e) => setKeepAwakeError(errorMessage(e)))
      .finally(() => setKeepAwakeBusy(false));
  };

  return {
    status,
    draft,
    config,
    shares,
    users,
    canEdit,
    problems,
    userIssues,
    shareMissing,
    canApply,
    busy,
    keepAwake,
    canToggleKeepAwake,
    keepAwakeBusy,
    keepAwakeError,
    error,
    notice,
    applied,
    warning,
    patchShare,
    patchUser,
    removeShare,
    removeUser,
    addUser,
    addFolder,
    submit,
    toggleKeepAwake,
    reportError: setError,
    dismissError: () => setError(null),
    dismissKeepAwakeError: () => setKeepAwakeError(null),
  };
}
