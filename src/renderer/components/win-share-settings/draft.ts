import { isValidAccountName, isValidShareName } from '../../../shared/win-share-rules';
import type {
  WinShareApplyRequest,
  WinShareConfig,
  WinShareFolder,
  WinSharePoolUser,
} from '../../../shared/win-share-types';

/**
 * The draft the "Folder sharing" pane edits (docs/22): the shared folders and
 * the computer's share users as rows, until "Apply" sends them in one
 * `share:apply`. Passwords are never persisted: they live in a row only
 * until that apply.
 */

/** One row of the shared-folder list. */
export interface DraftShare {
  /** Stable row identity, so a row keeps its fields while the list changes. */
  key: number;
  folderPath: string;
  shareName: string;
}

/** One row of the share-user list. `password` is kept only until the next apply. */
export interface DraftUser {
  key: number;
  name: string;
  /** Part of the persisted config, so its password can be changed. */
  persisted: boolean;
  password?: string;
}

export interface Draft {
  shares: DraftShare[];
  users: DraftUser[];
}

/** The "add user" form, while it is open. */
export interface AddingUser {
  name: string;
  password: string;
}

/** A share user whose removal waits to be confirmed. */
export interface RemovingUser {
  key: number;
  name: string;
  /** The shared folders they may open now, by name. */
  shares: string[];
}

let nextKey = 1;

/** A row identity nothing else has used in this app run. */
export function newKey(): number {
  return nextKey++;
}

export function draftFromConfig(config: WinShareConfig): Draft {
  return {
    shares: config.shares.map((s) => ({
      key: newKey(),
      folderPath: s.folderPath,
      shareName: s.shareName,
    })),
    users: config.users.map((u) => ({ key: newKey(), name: u.name, persisted: true })),
  };
}

/** Folders are compared as Windows compares them: case and slash do not matter, a trailing separator neither. */
export function folderKey(folderPath: string): string {
  return folderPath.trim().replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase();
}

export function sameShares(draft: DraftShare[], applied: WinShareFolder[]): boolean {
  return (
    draft.length === applied.length &&
    draft.every(
      (s, i) => s.folderPath.trim() === applied[i].folderPath && s.shareName.trim() === applied[i].shareName
    )
  );
}

export function sameUsers(draft: DraftUser[], applied: WinSharePoolUser[]): boolean {
  return draft.length === applied.length && draft.every((u, i) => u.name === applied[i].name);
}

export type ShareProblem = 'FolderRequired' | 'NameInvalid' | 'FolderTwice' | 'NameTwice';
export type NameProblem = 'Invalid' | 'Duplicate';

/** What is wrong with each shared-folder row, in its order; null when the row is sound. */
export function shareProblems(shares: DraftShare[]): (ShareProblem | null)[] {
  const folders = new Set<string>();
  const names = new Set<string>();
  return shares.map((s) => {
    const folderPath = s.folderPath.trim();
    const shareName = s.shareName.trim();
    if (folderPath === '') return 'FolderRequired';
    if (shareName === '' || !isValidShareName(shareName)) return 'NameInvalid';
    if (folders.has(folderKey(folderPath))) return 'FolderTwice';
    if (names.has(shareName.toLowerCase())) return 'NameTwice';
    folders.add(folderKey(folderPath));
    names.add(shareName.toLowerCase());
    return null;
  });
}

/** What is wrong with each share-user row, in its order; null when the row is sound. */
export function userProblems(users: DraftUser[]): (NameProblem | null)[] {
  const seen = new Set<string>();
  return users.map((u) => {
    const name = u.name.trim();
    if (!isValidAccountName(name)) return 'Invalid';
    if (seen.has(name.toLowerCase())) return 'Duplicate';
    seen.add(name.toLowerCase());
    return null;
  });
}

/** What is wrong about adding a user called `name` next to the rows there are; null while the name is sound — or empty. */
export function addingProblem(users: DraftUser[], name: string): NameProblem | null {
  const trimmed = name.trim();
  if (trimmed === '') return null;
  if (!isValidAccountName(trimmed)) return 'Invalid';
  return users.some((u) => u.name.toLowerCase() === trimmed.toLowerCase()) ? 'Duplicate' : null;
}

/** The list of share users travels along only when it changed: who may open a folder is not decided here. */
export function isPoolChanged(draft: Draft, config: WinShareConfig): boolean {
  return !sameUsers(draft.users, config.users) || draft.users.some((u) => u.password !== undefined);
}

/** Whether the draft differs from what is saved, or Windows lost a share that only an apply brings back. */
export function isDirty(draft: Draft, config: WinShareConfig, shareMissing: boolean): boolean {
  return !sameShares(draft.shares, config.shares) || isPoolChanged(draft, config) || shareMissing;
}

/** The shared folders a share user may open, whoever else may. */
export function sharesOfUser(config: WinShareConfig, name: string): WinShareFolder[] {
  return config.shares.filter((s) => s.users.some((u) => u.name.toLowerCase() === name.toLowerCase()));
}

/**
 * What an apply sends for the draft: every shared folder, and the share
 * users only when that list changed. A user dropped from the list loses
 * their account, and with it access to every share; their names are
 * returned apart, so their password can be forgotten once Windows agrees.
 */
export function buildApplyRequest(
  draft: Draft,
  config: WinShareConfig,
  poolChanged: boolean
): { request: WinShareApplyRequest; removedUsers: string[] } {
  const request: WinShareApplyRequest = {
    kind: 'shares',
    shares: draft.shares.map(({ folderPath, shareName }) => ({
      folderPath: folderPath.trim(),
      shareName: shareName.trim(),
    })),
    ...(poolChanged
      ? {
          users: draft.users.map(({ name, password }) => ({
            name,
            ...(password ? { password } : {}),
          })),
        }
      : {}),
  };
  const kept = new Set(draft.users.map((u) => u.name.toLowerCase()));
  const removedUsers = config.users.filter((u) => !kept.has(u.name.toLowerCase())).map((u) => u.name);
  return { request, removedUsers };
}
