import path from 'path';
import { existsSync, readFileSync } from 'fs';
import { app } from 'electron';
import { atomicWriteJson } from '../atomic-write';
import type {
  WinShareConfig,
  WinShareFolder,
  WinSharePoolUser,
  WinShareUser,
} from '../../shared/win-share-types';

/**
 * Intended state of Windows folder sharing — owned and persisted BY THE
 * MAIN PROCESS (`<userData>/win-share.json`, atomic tmp+rename), not by the
 * renderer's redux-persist: the computer's share users, and the shared
 * folders with which of those users may open each. Only names, folders and
 * permissions are stored; passwords go straight to the elevated PowerShell
 * run and are never written anywhere (docs/22 §2).
 */

export const WIN_SHARE_CONFIG_FILE = 'win-share.json';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A string field as text: trimmed, empty when it is not a string. */
function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The names in a list of `{ name }` entries (a bare string counts as one). */
function names(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    if (typeof entry === 'string') return [entry.trim()];
    const name = record(entry)?.name;
    return typeof name === 'string' ? [name.trim()] : [];
  });
}

/**
 * Who may open one shared folder, as persisted: every user of `list` at most
 * once, with `read` unless `change` is written (a bare name counts as one who
 * may only read).
 */
function accessOf(list: unknown): WinShareUser[] {
  if (!Array.isArray(list)) return [];
  const users: WinShareUser[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const item = record(entry);
    const name = text(typeof entry === 'string' ? entry : item?.name);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    users.push({ name, permission: item?.permission === 'change' ? 'change' : 'read' });
  }
  return users;
}

/** Keeps every name at most once, whatever its case. */
function uniqueNames(list: unknown): WinSharePoolUser[] {
  const users: WinSharePoolUser[] = [];
  const seen = new Set<string>();
  for (const name of names(list)) {
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    users.push({ name });
  }
  return users;
}

/**
 * Coerce an arbitrary parsed JSON document into a usable config. Exported so
 * the validation matrix can be unit-tested without the filesystem or
 * Electron.
 *
 * A document written before there were several shared folders (one folder,
 * switched on or off, and its users with their permissions) is taken over:
 * while it was on, the folder is the one shared folder and its users the
 * share users, permissions unchanged; while it was off nothing was left on
 * Windows, so the config starts empty. Once a share list is in the document
 * the earlier single folder is not read any more.
 */
export function normalizeWinShareConfig(loaded: unknown): WinShareConfig {
  const doc = record(loaded);
  if (!doc) return { users: [], shares: [] };

  // A pool without a share list keeps its names and shares nothing.
  const newLayout =
    Array.isArray(doc.shares) ||
    (Array.isArray(doc.users) && doc.enabled === undefined && doc.folderPath === undefined);
  if (newLayout) {
    const users = uniqueNames(doc.users);
    const known = new Set(users.map((u) => u.name.toLowerCase()));
    const shares: WinShareFolder[] = [];
    const foldersSeen = new Set<string>();
    const namesSeen = new Set<string>();
    for (const raw of Array.isArray(doc.shares) ? doc.shares : []) {
      const share = record(raw);
      const folderPath = text(share?.folderPath);
      const shareName = text(share?.shareName);
      const folderKey = folderPath.toLowerCase();
      const nameKey = shareName.toLowerCase();
      // No folder twice and no name twice: both would be two doors to one
      // place, and Windows would refuse the second name.
      if (!folderPath || !shareName || foldersSeen.has(folderKey) || namesSeen.has(nameKey)) continue;
      foldersSeen.add(folderKey);
      namesSeen.add(nameKey);
      shares.push({
        folderPath,
        shareName,
        users: accessOf(share?.users).filter((u) => known.has(u.name.toLowerCase())),
      });
    }
    return withKeepAwake({ users, shares }, doc.keepAwake);
  }

  // The earlier layout: one shared folder at the top level.
  const folderPath = text(doc.folderPath);
  const shareName = text(doc.shareName);
  if (doc.enabled !== true || !folderPath || !shareName) return { users: [], shares: [] };
  const users = accessOf(doc.users);
  return withKeepAwake({
    users: users.map(({ name }) => ({ name })),
    shares: [{ folderPath, shareName, users }],
  }, doc.keepAwake);
}

/**
 * The keep-awake switch of the document (docs/22 §3.7) on the config: on only
 * when it is written as the boolean `true` — anything else (absent, `false`,
 * a string) is off, and off is not written at all, so the file stays as it
 * was before the switch existed.
 */
function withKeepAwake(config: WinShareConfig, value: unknown): WinShareConfig {
  return value === true ? { ...config, keepAwake: true } : config;
}

let cached: WinShareConfig | null = null;

function configPath(): string {
  return path.join(app.getPath('userData'), WIN_SHARE_CONFIG_FILE);
}

function copyOf(config: WinShareConfig): WinShareConfig {
  const copy: WinShareConfig = {
    users: config.users.map((u) => ({ ...u })),
    shares: config.shares.map((s) => ({
      ...s,
      users: s.users.map((u) => ({ ...u })),
    })),
  };
  if (config.keepAwake === true) copy.keepAwake = true;
  return copy;
}

function loadWinShareConfig(): WinShareConfig {
  if (cached) return cached;
  let loaded: unknown = null;
  const p = configPath();
  try {
    if (existsSync(p)) {
      const parsed: unknown = JSON.parse(readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        loaded = parsed;
      } else {
        console.warn('[win-share] config file is not a JSON object; using defaults');
      }
    }
  } catch (e) {
    // Corrupt JSON: fall back to defaults. Nothing is written here — the
    // config is only persisted after a successful apply, so the damaged file
    // stays on disk for the user to inspect instead of being overwritten.
    console.warn('[win-share] config unreadable, using defaults:', e);
  }
  cached = normalizeWinShareConfig(loaded);
  return cached;
}

/** Read-only copy of the intended state (loads on first call). */
export function getWinShareConfig(): WinShareConfig {
  return copyOf(loadWinShareConfig());
}

/** Normalize, persist atomically and cache; throws when the write fails. */
export async function saveWinShareConfig(next: WinShareConfig): Promise<WinShareConfig> {
  const clean = normalizeWinShareConfig(next);
  await atomicWriteJson(configPath(), clean, { mode: 0o600 });
  cached = clean;
  return getWinShareConfig();
}

/** Test seam: drop the in-memory cache so the next read hits the file again. */
export function __resetWinShareConfigForTest(): void {
  cached = null;
}
