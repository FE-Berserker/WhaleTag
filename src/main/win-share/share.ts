import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  assertLexicallyWithinAllowedRoot,
  containsProtectedDir,
  isDeviceNamespacePath,
  isNetworkOrDevicePath,
  isProtectedDir,
  systemRootAtOrBelow,
} from '../allowed-roots';
import { withLock } from '../dir-lock';
import { hasMetaDirSegment } from '../meta-dir';
import {
  forgetWritableProbes,
  probeFolderWritable,
  readShareDescriptor,
  relatedShares,
  removeShareDescriptor,
  shareRoleOf,
  writeShareDescriptor,
} from './board';
import { getWinShareConfig, saveWinShareConfig } from './config';
import { setKeepAwake } from './keep-awake';
import { isSmbReachable } from './network';
import { runPowerShellScript, type PowerShellRunResult } from './run';
import { APPLY_SCRIPT, STATUS_SCRIPT } from './scripts';
import {
  SHARE_DESCRIPTOR_SCHEMA,
  isValidAccountName,
  isValidShareName,
  relativeInsidePath,
  shareAddress,
  suggestShareName,
} from '../../shared/win-share-rules';
import type {
  ShareBoard,
  ShareBoardShare,
  ShareLocationRole,
  WinShareAccessEntry,
  WinShareAccountState,
  WinShareActual,
  WinShareApplyPoolUser,
  WinShareApplyRequest,
  WinShareApplyResult,
  WinShareConfig,
  WinShareDescriptor,
  WinShareFolder,
  WinSharePermission,
  WinShareStatus,
  WinShareUser,
} from '../../shared/win-share-types';

/**
 * Windows folder sharing (docs/22): any number of folders shared through
 * Windows' own SMB server, each for some of the computer's share users. The
 * main process keeps the intended state (`config.ts`), queries Windows
 * read-only for `share:getStatus`, and turns a `share:apply` into one
 * elevated PowerShell run (UAC) that makes Windows match the draft.
 */

/** How long the elevated run may take: the UAC prompt itself gives up after ~2 minutes. */
const ELEVATED_TIMEOUT_MS = 5 * 60_000;

/**
 * Longest password the apply script accepts: a Windows local account's
 * password is at most 127 characters, so a longer one could only fail.
 */
const SHARE_PASSWORD_MAX = 127;

/**
 * What the elevated script is handed for one apply: the request plus what
 * it cannot know itself — the share users of the whole computer (only their
 * grants are ever taken off a folder that stops being shared), and the
 * shares that go when the list of shared folders changes.
 */
interface ApplyScriptInput {
  dryRun: boolean;
  accounts: string[];
  shares: { name: string; path: string; users: WinShareUser[] }[];
  removeShares: { name: string; path: string }[];
  users: { name: string; password?: string }[];
  removeUsers: string[];
  /** The shares that stay, for taking a removed user off them; their access lists are not touched. */
  keptShares: { name: string; path: string }[];
  share: { name: string; path: string; users: WinShareUser[] } | null;
  // Written to a file for the script as it is.
  [key: string]: unknown;
}

/**
 * Native `realpath` off the main thread. The promises API has no native
 * variant; the callback one runs on the thread pool. Native, because the
 * answers are compared with the share's folder path, which is spelled by
 * the native result too (short names expanded).
 */
function realpathNativeAsync(p: string): Promise<string> {
  return new Promise((resolve, reject) => {
    fs.realpath.native(p, (err, resolved) => {
      if (err) reject(err);
      else resolve(resolved);
    });
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A script's answer, read leniently: what is not a list is one item, or none. */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

/**
 * A list an untrusted request must carry. A missing or malformed list is
 * refused, not read as empty: an empty list means "remove everything there
 * was".
 */
function requiredList(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Invalid sharing request');
  return value;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isPermission(value: unknown): value is WinSharePermission {
  return value === 'read' || value === 'change';
}

/** The access list of one shared folder as a request carries it. */
function parseAccessUsers(list: unknown[]): WinShareUser[] {
  const users: WinShareUser[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const u = asRecord(entry);
    const name = textOf(u?.name);
    if (!u || !isValidAccountName(name)) throw new Error(`Invalid user name "${name}"`);
    if (seen.has(name.toLowerCase())) throw new Error(`User "${name}" is listed twice`);
    if (!isPermission(u.permission)) throw new Error(`Invalid permission for "${name}"`);
    seen.add(name.toLowerCase());
    users.push({ name, permission: u.permission });
  }
  return users;
}

/**
 * Validate an untrusted `share:apply` payload. Throws an `Error` whose
 * message is shown where the request came from. Exported for the
 * validation matrix.
 */
export function parseApplyRequest(raw: unknown): WinShareApplyRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid sharing request');
  }
  const req = raw as Record<string, unknown>;
  if (req.kind === 'shares') {
    const shares: { folderPath: string; shareName: string }[] = [];
    const foldersSeen = new Set<string>();
    const namesSeen = new Set<string>();
    for (const entry of requiredList(req.shares)) {
      const s = asRecord(entry);
      const folderPath = textOf(s?.folderPath);
      const shareName = textOf(s?.shareName);
      if (!s || !path.isAbsolute(folderPath)) throw new Error('Choose a folder to share');
      // A share is a folder of this computer. Resolving a network path would
      // open an SMB session — with the logged-on user's credentials — to
      // whatever host the request names, before anything else was checked;
      // a device namespace holds no folder at all. Both are refused here,
      // before any disk access and before the UAC prompt.
      if (isNetworkOrDevicePath(folderPath)) {
        throw new Error(`Only a folder on this computer can be shared: ${folderPath}`);
      }
      // An empty name is filled in from the folder by `applyWinShare`.
      if (shareName && !isValidShareName(shareName)) throw new Error('Invalid share name');
      const folderKey = folderPath.toLowerCase();
      const nameKey = shareName.toLowerCase();
      if (foldersSeen.has(folderKey)) throw new Error(`"${folderPath}" is listed twice`);
      if (shareName && namesSeen.has(nameKey)) {
        throw new Error(`The share name "${shareName}" is used twice`);
      }
      foldersSeen.add(folderKey);
      if (shareName) namesSeen.add(nameKey);
      shares.push({ folderPath, shareName });
    }
    if (req.users === undefined) return { kind: 'shares', shares };
    return { kind: 'shares', shares, users: parsePoolUsers(requiredList(req.users)) };
  }
  if (req.kind === 'users') {
    return { kind: 'users', users: parsePoolUsers(requiredList(req.users)) };
  }
  if (req.kind === 'access') {
    const folderPath = textOf(req.folderPath);
    // Only a folder this app shared can have an access list, and those are
    // local (see above).
    if (!path.isAbsolute(folderPath) || isNetworkOrDevicePath(folderPath)) {
      throw new Error('Invalid sharing request');
    }
    return { kind: 'access', folderPath, users: parseAccessUsers(requiredList(req.users)) };
  }
  throw new Error('Invalid sharing request');
}

/** The computer's whole list of share users as a request carries it. */
function parsePoolUsers(list: unknown[]): WinShareApplyPoolUser[] {
  const users: WinShareApplyPoolUser[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const u = asRecord(entry);
    const name = textOf(u?.name);
    if (!u || !isValidAccountName(name)) throw new Error(`Invalid user name "${name}"`);
    if (seen.has(name.toLowerCase())) throw new Error(`User "${name}" is listed twice`);
    seen.add(name.toLowerCase());
    const password = typeof u.password === 'string' ? u.password : '';
    if (password.length > 0) {
      if (password.length > SHARE_PASSWORD_MAX) {
        throw new Error(
          `The password for "${name}" is longer than ${SHARE_PASSWORD_MAX} characters`
        );
      }
      if (password.includes('\0')) {
        throw new Error(`The password for "${name}" contains a NUL character`);
      }
      users.push({ name, password });
    } else {
      users.push({ name });
    }
  }
  return users;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Human-readable failure of a run that produced no usable result. */
export function describeFailure(run: PowerShellRunResult): string {
  const errors = asArray(run.result?.errors).map(String).filter(Boolean);
  if (errors.length > 0) {
    if (run.result?.rolledBack !== true) return errors.join('; ');
    const undo = asArray(run.result.rollbackErrors).map(String).filter(Boolean);
    return undo.length > 0
      ? `${errors.join('; ')}; the changes this attempt had made were undone again, except: ${undo.join('; ')}`
      : `${errors.join('; ')}; the changes this attempt had made were undone again`;
  }
  if (run.timedOut) return 'Windows did not answer in time';
  const detail = run.stderr.trim() || run.stdout.trim();
  return detail
    ? `PowerShell exited with code ${run.exitCode ?? '?'}: ${detail}`
    : `PowerShell exited with code ${run.exitCode ?? '?'} without a result`;
}

function readActual(share: unknown): WinShareActual | null {
  const s = asRecord(share);
  if (!s) return null;
  const access = asArray(s.access)
    .map(asRecord)
    .filter((a): a is Record<string, unknown> => !!a)
    .map((a) => ({
      account: String(a.account ?? ''),
      right: String(a.right ?? '') as WinShareAccessEntry['right'],
    }));
  return { path: String(s.path ?? ''), access };
}

function readAccounts(raw: unknown, expected: string[]): WinShareAccountState[] {
  const found = new Map<string, WinShareAccountState>();
  for (const item of asArray(raw)) {
    const a = asRecord(item);
    if (!a) continue;
    const name = String(a.name ?? '');
    found.set(name.toLowerCase(), {
      name,
      exists: a.exists === true,
      enabled: a.enabled === true,
      managed: a.exists === true && a.managed === true,
    });
  }
  return expected.map(
    (name) =>
      found.get(name.toLowerCase()) ?? { name, exists: false, enabled: false, managed: false }
  );
}

function computerNameOf(run: PowerShellRunResult, fallback: string): string {
  const name = run.result?.computerName;
  return typeof name === 'string' && name.length > 0 ? name : fallback;
}

/** Read-only snapshot: the persisted intent next to what Windows currently has. */
export async function getWinShareStatus(): Promise<WinShareStatus> {
  const config = getWinShareConfig();
  const supported = process.platform === 'win32';
  const status: WinShareStatus = {
    platform: process.platform,
    supported,
    computerName: supported ? os.hostname() : null,
    config,
    actual: config.shares.map(() => null),
    accounts: config.users.map((u) => ({
      name: u.name,
      exists: false,
      enabled: false,
      managed: false,
    })),
    error: null,
  };
  if (!supported || (config.shares.length === 0 && config.users.length === 0)) {
    return status;
  }
  try {
    const run = await runStatusScript(config);
    status.computerName = computerNameOf(run, status.computerName ?? '');
    if (!run.result || run.result.ok !== true) throw new Error(describeFailure(run));
    // One entry per configured share, in the order sent; null when Windows has no such share.
    const actuals = asArray(run.result.shares);
    status.actual = config.shares.map((_, i) => readActual(actuals[i]));
    status.accounts = readAccounts(
      run.result.accounts,
      config.users.map((u) => u.name)
    );
  } catch (e) {
    status.error = messageOf(e);
  }
  return status;
}

/** The status script run in flight and the question it asks; callers with the same question share it. */
let statusRun: { question: string; run: Promise<PowerShellRunResult> } | null = null;

/**
 * Runs the status script once for all callers of the moment: the settings
 * page and every open share board ask on the same events, and one answer
 * serves them all. The result is not kept — the next caller after it
 * settles asks Windows afresh.
 */
function runStatusScript(config: WinShareConfig): Promise<PowerShellRunResult> {
  const input = {
    shares: config.shares.map((s) => s.shareName),
    accounts: config.users.map((u) => u.name),
  };
  // Sharing may have been applied since the run began: an answer to a
  // different question (other shares, other order) must not be passed on.
  const question = JSON.stringify(input);
  if (!statusRun || statusRun.question !== question) {
    const run = runPowerShellScript({
      script: STATUS_SCRIPT,
      input,
    }).finally(() => {
      if (statusRun?.run === run) statusRun = null;
    });
    statusRun = { question, run };
  }
  return statusRun.run;
}

function sameFolder(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Several lists of account names as one, every name once whatever its case. */
function unionNames(...lists: string[][]): string[] {
  const names = new Map<string, string>();
  for (const list of lists) {
    for (const name of list) {
      if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
    }
  }
  return [...names.values()];
}

/**
 * The folder as Windows spells it (links and short names resolved), after
 * the checks that save a UAC prompt: it exists and is a folder, and it is
 * neither the app's own data folder nor a system root.
 */
function checkedShareFolder(folderPath: string): string {
  let real: string;
  try {
    real = fs.realpathSync.native(folderPath);
  } catch {
    throw new Error(`Folder not found: ${folderPath}`);
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new Error(`Not a folder: ${folderPath}`);
  }
  // The app's own data folder is closed to every file channel; sharing it
  // over SMB with a password the renderer chose would go around that — and
  // so would sharing a folder above it, whose grants are inheritable.
  if (isProtectedDir(real) || containsProtectedDir(real)) {
    throw new Error(
      `Refused: ${folderPath} is or contains the app's own data folder, which may not be shared`
    );
  }
  // The grant the script puts on the folder is inheritable Modify: Windows
  // itself and the program-files roots are never meant to be handed out
  // (the list lives with the protected folders in allowed-roots.ts).
  const systemRoot = systemRootAtOrBelow(real);
  if (systemRoot) {
    throw new Error(`Refused: ${folderPath} is or contains ${systemRoot}, which may not be shared`);
  }
  return real;
}

/** The one lock every `share:apply` runs under (any spelling works; it is not a path). */
const APPLY_LOCK = 'win-share/apply';

/**
 * Make Windows match the request with one elevated run, then persist the
 * intent (without passwords) and return a fresh snapshot. A declined UAC
 * prompt is not an error: the result says `cancelled: true` and nothing changed.
 *
 * One apply at a time: a request computes everything — the shares that go,
 * the access lists that stay, the descriptors to write or remove — from the
 * list read at its start and replaces that list at its end. A second apply
 * started while the first waits at its UAC prompt would read the old list
 * and undo the first one's changes without knowing it, so it queues here.
 */
export function applyWinShare(raw: unknown): Promise<WinShareApplyResult> {
  return withLock(APPLY_LOCK, () => applyWinShareUnlocked(raw));
}

async function applyWinShareUnlocked(raw: unknown): Promise<WinShareApplyResult> {
  if (process.platform !== 'win32') {
    throw new Error('Folder sharing is only available on Windows');
  }
  const req = parseApplyRequest(raw);
  const previous = getWinShareConfig();
  const input: ApplyScriptInput = {
    dryRun: false,
    accounts: previous.users.map((u) => u.name),
    shares: [],
    removeShares: [],
    users: [],
    removeUsers: [],
    keptShares: [],
    share: null,
  };

  // The intended state this request leads to, decided before anything is asked of Windows.
  let next: WinShareConfig;

  if (req.kind === 'shares' || req.kind === 'users') {
    // Who the computer's share users are afterwards: a change of the folder
    // list may bring its own list of them.
    const pool = req.kind === 'users' ? req.users : (req.users ?? null);
    let nextUsers = previous.users.map((u) => ({ ...u }));
    if (pool) {
      input.users = pool.map((u) => ({ ...u }));
      const poolNames = new Set(pool.map((u) => u.name.toLowerCase()));
      input.removeUsers = previous.users
        .map((u) => u.name)
        .filter((n) => !poolNames.has(n.toLowerCase()));
      input.accounts = unionNames(
        input.accounts,
        pool.map((u) => u.name)
      );
      // The passwords never reach the config.
      nextUsers = pool.map(({ name }) => ({ name }));
    }
    // A user who goes loses access everywhere.
    const keptNames = new Set(nextUsers.map((u) => u.name.toLowerCase()));
    const withKeptUsers = (users: WinShareUser[]): WinShareUser[] =>
      users.filter((u) => keptNames.has(u.name.toLowerCase())).map((u) => ({ ...u }));
    if (req.kind === 'shares') {
      const kept: WinShareFolder[] = [];
      for (const entry of req.shares) {
        const folderPath = checkedShareFolder(entry.folderPath);
        const shareName = entry.shareName || suggestShareName(folderPath);
        if (!isValidShareName(shareName)) throw new Error('Invalid share name');
        // A folder that stays on the list keeps its users: it is found by its
        // folder (renamed) or, failing that, by its share name (moved).
        const before =
          previous.shares.find((s) => sameFolder(s.folderPath, folderPath)) ??
          previous.shares.find((s) => s.shareName.toLowerCase() === shareName.toLowerCase());
        kept.push({ folderPath, shareName, users: withKeptUsers(before ? before.users : []) });
      }
      // The shares Windows has that the new list does not name any more.
      input.removeShares = previous.shares
        .filter((p) => !kept.some((k) => k.shareName.toLowerCase() === p.shareName.toLowerCase()))
        .map((p) => ({ name: p.shareName, path: p.folderPath }));
      input.shares = kept.map((s) => ({
        name: s.shareName,
        path: s.folderPath,
        users: s.users.map(({ name, permission }) => ({ name, permission })),
      }));
      input.keptShares = input.shares.map(({ name, path }) => ({ name, path }));
      next = { users: nextUsers, shares: kept };
    } else {
      // The shares that stay, for taking a removed user off them; their access lists are not rewritten.
      input.keptShares = previous.shares.map((s) => ({
        name: s.shareName,
        path: s.folderPath,
      }));
      next = {
        users: nextUsers,
        shares: previous.shares.map((s) => ({ ...s, users: withKeptUsers(s.users) })),
      };
    }
  } else {
    const folderPath = textOf(req.folderPath);
    // Compared as spelled and as Windows spells it, so a short name or
    // another case finds the share too.
    let real = folderPath;
    try {
      real = fs.realpathSync.native(folderPath);
    } catch {
      // Not there: the spelled path is compared instead.
    }
    const share = previous.shares.find(
      (s) => sameFolder(s.folderPath, folderPath) || sameFolder(s.folderPath, real)
    );
    if (!share) throw new Error('This folder is not shared');
    input.share = {
      name: share.shareName,
      // Resolved afresh, like a folder that is newly shared: the stored path
      // is what the folder was when the share was applied, and the grants go
      // to whatever is there now (a moved folder, one now reached through a
      // link) — or the request is refused when that is not a folder any more,
      // or not one that may be shared.
      path: checkedShareFolder(share.folderPath),
      users: req.users.map(({ name, permission }) => ({ name, permission })),
    };
    next = {
      users: previous.users.map((u) => ({ ...u })),
      shares: previous.shares.map((s) =>
        sameFolder(s.folderPath, share.folderPath)
          ? { ...share, users: req.users.map(({ name, permission }) => ({ name, permission })) }
          : { ...s, users: s.users.map((u) => ({ ...u })) }
      ),
    };
  }

  // Non-elevated pre-check so an obvious mistake does not cost a UAC prompt:
  // an existing account WhaleTag did not create is never touched. The test is
  // the one the elevated script applies (the Description marker), so an
  // account an earlier failed run created is recognised too, not only the
  // accounts on the saved list.
  const withPassword = input.users.filter((u) => u.password);
  if (withPassword.length > 0) {
    const probe = await runPowerShellScript({
      script: STATUS_SCRIPT,
      input: { shares: [], accounts: withPassword.map((u) => u.name) },
    });
    if (!probe.result || probe.result.ok !== true) throw new Error(describeFailure(probe));
    for (const account of readAccounts(
      probe.result.accounts,
      withPassword.map((u) => u.name)
    )) {
      if (account.exists && !account.managed) {
        throw new Error(
          `A Windows account named "${account.name}" already exists. Choose another user name.`
        );
      }
    }
  }

  // Nothing to ask Windows for when the list of shared folders simply stays empty.
  // A folder the script left alone because it is reached through a link now
  // (`skipped`, docs/22 §5) is not a failure: everything else was applied.
  const skipped: string[] = [];
  if (
    input.shares.length > 0 ||
    input.removeShares.length > 0 ||
    input.users.length > 0 ||
    input.removeUsers.length > 0 ||
    input.share
  ) {
    const run = await runPowerShellScript({
      script: APPLY_SCRIPT,
      elevated: true,
      timeoutMs: ELEVATED_TIMEOUT_MS,
      input,
    });
    if (run.cancelled || run.result?.cancelled === true) {
      return { cancelled: true, status: await getWinShareStatus(), warning: null };
    }
    if (!run.result || run.result.ok !== true) throw new Error(describeFailure(run));
    skipped.push(...asArray(run.result.skipped).map(String).filter(Boolean));
  }

  // The keep-awake switch (docs/22 §3.7) is not decided by an apply: the
  // request replaces the folders and the users, the switch stays as it was.
  if (previous.keepAwake === true) next.keepAwake = true;
  await saveWinShareConfig(next);
  // The access users' rights may have changed: the next write asks again.
  forgetWritableProbes();
  const status = await getWinShareStatus();
  const descriptorWarning = await syncShareDescriptors(next, previous, status.computerName);
  return {
    cancelled: false,
    status,
    warning: [descriptorWarning, ...skipped].filter(Boolean).join('; ') || null,
  };
}

/**
 * Turn the keep-awake switch (docs/22 §3.7) on or off: persist it, make the
 * process hold or release the power save blocker, and answer a fresh
 * snapshot. No UAC prompt — nothing is asked of Windows; the blocker belongs
 * to this process. Runs under the apply lock because it, too, replaces the
 * whole intended state with one computed from the list read at its start.
 */
export function setWinShareKeepAwake(raw: unknown): Promise<WinShareStatus> {
  return withLock(APPLY_LOCK, () => setWinShareKeepAwakeUnlocked(raw));
}

async function setWinShareKeepAwakeUnlocked(raw: unknown): Promise<WinShareStatus> {
  if (process.platform !== 'win32') {
    throw new Error('Folder sharing is only available on Windows');
  }
  // The renderer's payload is untrusted: anything but a boolean is refused
  // rather than read as "on" or "off".
  if (typeof raw !== 'boolean') throw new Error('Keep-awake must be on or off');
  const previous = getWinShareConfig();
  if ((previous.keepAwake === true) !== raw) {
    await saveWinShareConfig({ ...previous, keepAwake: raw });
  }
  // Also when the intent already says so: a blocker lost along the way is
  // held again, and the blocker is idempotent while it is held.
  setKeepAwake(raw);
  return getWinShareStatus();
}

/**
 * Keep `.whale/wss.json` in step with the shared folders: written into every
 * folder that is shared (so a WhaleTag opening it over the network can
 * recognise the share), removed from folders that stop being shared — only
 * this computer's own. A failure here leaves the sharing working, so it is
 * returned as a warning instead of failing the apply.
 */
async function syncShareDescriptors(
  next: WinShareConfig,
  previous: WinShareConfig,
  computerName: string | null
): Promise<string | null> {
  const warnings: string[] = [];
  for (const before of previous.shares) {
    if (next.shares.some((s) => sameFolder(s.folderPath, before.folderPath))) continue;
    try {
      // Only this computer's own: a description another computer's WhaleTag
      // left in that folder is not ours to take.
      const existing = await readShareDescriptor(before.folderPath);
      if (
        existing &&
        computerName !== null &&
        existing.computerName.toLowerCase() === computerName.toLowerCase()
      ) {
        await removeShareDescriptor(before.folderPath);
      }
    } catch (e) {
      warnings.push(messageOf(e));
    }
  }
  for (const share of next.shares) {
    try {
      if (!computerName) {
        warnings.push(
          'The share is on, but its address could not be determined, so no description was written for other WhaleTag users.'
        );
        continue;
      }
      const existing = await readShareDescriptor(share.folderPath);
      const now = new Date().toISOString();
      const descriptor: WinShareDescriptor = {
        schema: SHARE_DESCRIPTOR_SCHEMA,
        shareName: share.shareName,
        computerName,
        address: shareAddress(computerName, share.shareName),
        owner: os.userInfo().username,
        users: share.users.map((user) => user.name),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      await writeShareDescriptor(share.folderPath, descriptor);
    } catch (e) {
      warnings.push(messageOf(e));
    }
  }
  return warnings.length > 0 ? [...new Set(warnings)].join('; ') : null;
}

/**
 * A location path as the board accepts it: absolute, outside any `.whale`,
 * and inside a configured location. The last check is lexical (nothing on
 * disk or on the network is touched for it) and comes first for the same
 * reason as in `assertWithinAllowedRoot`: the callers resolve the path, and
 * resolving an attacker-chosen `\\host\share` opens an SMB session with the
 * user's credentials before anything is compared. A network location the
 * user opened passes — that is the member side of a share — and the device
 * namespaces never do.
 */
export function assertLocationPath(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    raw.length === 0 ||
    raw.length > 32_000 ||
    !path.isAbsolute(raw)
  ) {
    throw new Error('Invalid location path');
  }
  if (isDeviceNamespacePath(raw)) throw new Error('Invalid location path');
  assertLexicallyWithinAllowedRoot(raw);
  if (hasMetaDirSegment(raw)) throw new Error('Invalid location path');
  return raw;
}

/** The computer part of a `\\computer\...` path, or null for a local path. */
function uncComputer(locationPath: string): string | null {
  const parts = locationPath.split(/[\\/]/).filter(Boolean);
  return /^[\\/]{2}/.test(locationPath) ? (parts[0] ?? null) : null;
}

/**
 * A location as the board sees it: with links, short names and trailing dots
 * resolved, so that it compares with the stored share folder. An offline
 * server is answered with null before anything touches the path.
 */
export async function reachableLocationPath(raw: unknown): Promise<string | null> {
  const given = assertLocationPath(raw);
  const computer = uncComputer(given);
  if (computer !== null && !(await isSmbReachable(computer))) return null;
  try {
    // Off the main thread: a slow SMB server must not stall the app.
    return await realpathNativeAsync(given);
  } catch (e) {
    // A path that is not there keeps its spelling (the board then says there
    // is no share). Anything else — access refused, a busy share, a link
    // that cannot be resolved — is a real failure and goes to the caller
    // instead of passing for "no share".
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return given;
    throw e;
  }
}

/** How a location relates to folder sharing; null for an ordinary or offline location. */
export async function describeShareLocation(rawPath: unknown): Promise<ShareLocationRole | null> {
  const locationPath = await reachableLocationPath(rawPath);
  if (locationPath === null) return null;
  return shareRoleOf(locationPath);
}

/**
 * Everything the share board shows for a location: for a folder this
 * computer shares its live status and every shared folder around or inside
 * it, for somebody else's share the description the other WhaleTag left and
 * whether this account may write there. Null when the location is neither
 * (or offline).
 */
export async function getShareBoard(rawPath: unknown): Promise<ShareBoard | null> {
  const locationPath = await reachableLocationPath(rawPath);
  if (locationPath === null) return null;
  const config = getWinShareConfig();
  const role = await shareRoleOf(locationPath, config);
  if (!role) return null;
  if (role.kind === 'member') {
    return {
      role: 'member',
      descriptor: role.descriptor,
      canWrite: await probeFolderWritable(locationPath),
    };
  }
  const status = await getWinShareStatus();
  const shares: ShareBoardShare[] = [];
  for (const share of relatedShares(locationPath, config)) {
    const index = config.shares.findIndex((s) => sameFolder(s.folderPath, share.folderPath));
    shares.push({
      index,
      folderPath: share.folderPath,
      relativePath: relativeInsidePath(share.folderPath, locationPath),
      descriptor: await readShareDescriptor(share.folderPath),
    });
  }
  return { role: 'admin', status, shares };
}
