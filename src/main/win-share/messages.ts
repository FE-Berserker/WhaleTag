import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { app } from 'electron';

import {
  SHARE_READ_IDS_MAX,
  canDeleteShareMessage,
  createShareMessage,
  isShareMessageId,
  isValidMentionName,
  parseShareMessage,
  shareMessageParticipantKeys,
  type ShareMessage,
  type ShareMessageDraft,
  type ShareMessagesView,
  type ShareParticipant,
} from '../../shared/share-messages';
import { isSameOrInsidePath, relativeInsidePath } from '../../shared/win-share-rules';
import type { ShareLocationRole, WinShareConfig } from '../../shared/win-share-types';
import { META_DIR } from '../../shared/whale-meta';
import { atomicWriteJson, atomicWriteText } from '../atomic-write';
import { assertRealMetaPath, hasMetaDirSegment, metaPathIsRealAsync } from '../meta-dir';
import {
  forgetWritableProbes,
  probeFolderWritable,
  relatedShares,
  rememberedWritable,
  rememberWritable,
  shareRoleOf,
} from './board';
import { getWinShareConfig } from './config';
import { assertLocationPath, reachableLocationPath } from './share';

/**
 * The messages of a shared folder (docs/22 §8): short notes with which the
 * people of a share address each other.
 *
 * Every message is one JSON file under `<folder>/.whale/messages/`, written
 * once and never changed — two people can post at the same time without
 * overwriting each other, and everybody sees everything. A subdirectory on
 * purpose: a JSON file directly under `.whale` is read as a legacy sidecar
 * and merged away (`sidecar.ts` readLegacySidecars).
 *
 * What belongs to this computer only — which account it posts as on somebody
 * else's share, and which messages it has read — is kept in
 * `<userData>/share-messages.json`: the account is this user's business, and
 * "read" is a fact about the reader, not about the message.
 */

const MESSAGES_DIR = 'messages';
/** One empty, content-free tombstone per message participant, shared over SMB. */
const MESSAGE_DELETION_SUFFIX = '.delete';
const STATE_VERSION = 1;
const STATE_FILE = 'share-messages.json';
/** The newest this many messages are read; an older share is not a message board anymore. */
const SHARE_MESSAGES_MAX = 2000;
/** A longer file is not a message. */
const SHARE_MESSAGE_FILE_MAX_BYTES = 32_000;

interface ShareStateEntry {
  identity: string | null;
  readIds: string[];
}

interface ShareStateFile {
  version: typeof STATE_VERSION;
  shares: Record<string, ShareStateEntry>;
}

interface Located {
  /** The location as the renderer named it. */
  given: string;
  /** The same with links and short names resolved, as the share is classified. */
  real: string;
  role: ShareLocationRole;
  /**
   * The shared folder whose messages this request is about: on the sharing
   * side one of the shared folders around or inside the location (the one
   * the file is in, when a file is named), on somebody else's share the
   * location itself.
   */
  folder: string;
}

let stateDirForTest: string | null = null;
let stateCache: ShareStateFile | null = null;
let stateCacheFile = '';
const parsedCache = new Map<string, { mtimeMs: number; size: number; message: ShareMessage }>();

/** Test seam: forget the in-memory state and the write probes (the files stay). */
export function __resetShareMessageStateForTest(stateDir: string | null = null): void {
  stateDirForTest = stateDir;
  stateCache = null;
  stateCacheFile = '';
  forgetWritableProbes();
  parsedCache.clear();
}

/** `<folder>/.whale/messages` — see the module comment for why a subdirectory. */
export function shareMessagesDir(folder: string): string {
  return path.join(folder, META_DIR, MESSAGES_DIR);
}

function statePath(): string {
  return path.join(stateDirForTest ?? app.getPath('userData'), STATE_FILE);
}

function entryOf(state: ShareStateFile, key: string): ShareStateEntry {
  const entry = state.shares[key];
  return {
    identity: typeof entry?.identity === 'string' ? entry.identity : null,
    readIds: Array.isArray(entry?.readIds)
      ? entry.readIds.filter((id): id is string => typeof id === 'string')
      : [],
  };
}

function loadState(): ShareStateFile {
  const file = statePath();
  if (stateCache && stateCacheFile === file) return stateCache;
  const state: ShareStateFile = { version: STATE_VERSION, shares: {} };
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const doc = raw as Record<string, unknown>;
      if (doc.version === STATE_VERSION && doc.shares && typeof doc.shares === 'object') {
        state.shares = doc.shares as ShareStateFile['shares'];
      }
    }
  } catch (error) {
    // Missing: the ordinary case before the first message. Damaged: what is
    // lost is a read mark, so start empty rather than refuse to work.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[win-share] message states unreadable; starting empty:', error);
    }
  }
  stateCache = state;
  stateCacheFile = file;
  return state;
}

async function saveState(state: ShareStateFile): Promise<void> {
  await atomicWriteJson(statePath(), state);
  stateCache = state;
  stateCacheFile = statePath();
}

/** The state of a share is keyed by its resolved path, so two spellings share one account. */
function shareStateKey(real: string): string {
  return real.toLowerCase();
}

function deletionHashForKey(participantKey: string): string {
  return createHash('sha256').update(participantKey, 'utf8').digest('hex');
}

function deletionNameForKey(id: string, participantKey: string): string {
  return `${id}.${deletionHashForKey(participantKey)}${MESSAGE_DELETION_SUFFIX}`;
}

function deletionName(id: string, identity: string): string {
  return deletionNameForKey(id, identity.toLowerCase());
}

/**
 * Original participants who still have an identity that can answer on this
 * share. If every participant was removed, retain the original keys: removing
 * accounts must not turn a configuration change into content deletion, but
 * markers already left by all original participants can still finish cleanup.
 */
function activeParticipantKeys(
  message: ShareMessage,
  participants: ShareParticipant[]
): string[] {
  const original = shareMessageParticipantKeys(message);
  const active = new Set(participants.map((participant) => participant.name.toLowerCase()));
  const remaining = original.filter((key) => active.has(key));
  return remaining.length > 0 ? remaining : original;
}

function deletionMarkers(entries: fs.Dirent[]): Map<string, Set<string>> {
  const markers = new Map<string, Set<string>>();
  for (const entry of entries) {
    const match = /^(.+)\.([a-f0-9]{64})\.delete$/.exec(entry.name);
    if (!entry.isFile() || match === null || !isShareMessageId(match[1])) continue;
    const hashes = markers.get(match[1]) ?? new Set<string>();
    hashes.add(match[2]);
    markers.set(match[1], hashes);
  }
  return markers;
}

function allMarked(
  message: ShareMessage,
  participants: ShareParticipant[],
  hashes: Set<string> | undefined
): boolean {
  const keys = activeParticipantKeys(message, participants);
  return keys.length > 0 && keys.every((key) => hashes?.has(deletionHashForKey(key)));
}

async function readMessageFile(
  file: string,
  stat: { mtimeMs: number; size: number }
): Promise<ShareMessage | null> {
  const cached = parsedCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.message;
  }
  if (stat.size > SHARE_MESSAGE_FILE_MAX_BYTES) return null;
  let message: ShareMessage | null = null;
  try {
    const text = await fs.promises.readFile(file, 'utf8');
    message = parseShareMessage(JSON.parse(text.replace(/^\uFEFF/, '')));
    if (message && path.basename(file, '.json') !== message.id) message = null;
  } catch {
    message = null;
  }
  if (message) {
    if (parsedCache.size > 4 * SHARE_MESSAGES_MAX) parsedCache.clear();
    parsedCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, message });
  }
  return message;
}

/** The messages this identity has not deleted, newest first. */
async function listShareMessages(
  folder: string,
  identity: string | null,
  participants: ShareParticipant[],
  canWrite: boolean
): Promise<ShareMessage[]> {
  const dir = shareMessagesDir(folder);
  if (!(await metaPathIsRealAsync(folder, dir))) return [];
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Nothing was ever posted here (or `.whale` is not a folder).
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
  const markers = deletionMarkers(entries);
  const ownHash = identity === null ? null : deletionHashForKey(identity.toLowerCase());
  const names = entries
    // Only files spelled like a message count, so that files named to sort
    // last cannot push real messages out of the newest 2000.
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith('.json') &&
        isShareMessageId(entry.name.slice(0, -'.json'.length))
    )
    .map((entry) => entry.name)
    .sort();
  const newest = names.length > SHARE_MESSAGES_MAX ? names.slice(-SHARE_MESSAGES_MAX) : names;
  const newestIds = new Set(newest.map((name) => name.slice(0, -'.json'.length)));
  // Retry cleanup outside the display window too, without parsing the whole
  // history on every poll: only marked JSON files need this extra read.
  const readNames = canWrite
    ? names.filter((name) => {
        const id = name.slice(0, -'.json'.length);
        return newestIds.has(id) || markers.has(id);
      })
    : newest;
  if (canWrite) {
    // A crash may have removed the JSON but not its markers. Orphan markers
    // carry no content and are safe to reclaim; ENOENT is a concurrent cleanup.
    const live = new Set(names.map((name) => name.slice(0, -'.json'.length)));
    await Promise.all(
      [...markers].flatMap(([id, hashes]) =>
        live.has(id)
          ? []
          : [...hashes].map(async (hash) => {
              try {
                await fs.promises.unlink(path.join(dir, `${id}.${hash}${MESSAGE_DELETION_SUFFIX}`));
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                  console.warn(`[share-messages] could not reclaim an orphan marker for ${id}`, error);
                }
              }
            })
      )
    );
  }
  const stats = await Promise.all(
    readNames.map(async (name) => {
      const file = path.join(dir, name);
      try {
        // lstat: a link put among the messages is not followed.
        const stat = await fs.promises.lstat(file);
        if (!stat.isFile()) return null;
        return { file, mtimeMs: stat.mtimeMs, size: stat.size };
      } catch {
        return null;
      }
    })
  );
  const messages = (
    await Promise.all(
      stats.filter((item): item is NonNullable<typeof item> => item !== null).map((item) =>
        readMessageFile(item.file, item)
      )
    )
  ).filter((message): message is ShareMessage => message !== null);
  const retired = new Set(
    messages.filter((message) => allMarked(message, participants, markers.get(message.id)))
  );
  if (canWrite) {
    // The last marker write may have succeeded just before a crash or a failed
    // unlink. A later writable read retries instead of leaving hidden content.
    for (const message of retired) {
      try {
        await removeMessageAndMarkers(folder, message);
      } catch (error) {
        // Cleanup must not reject the whole poll or make a successfully posted
        // message look lost. It stays hidden and the next writable read retries.
        console.warn(`[share-messages] could not finish deleting ${message.id}; will retry`, error);
      }
    }
  }
  messages.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return messages.filter(
    (message) =>
      newestIds.has(message.id) &&
      !retired.has(message) &&
      !(ownHash !== null && markers.get(message.id)?.has(ownHash))
  );
}

async function allParticipantsDeleted(
  folder: string,
  message: ShareMessage,
  participants: ShareParticipant[]
): Promise<boolean> {
  const dir = shareMessagesDir(folder);
  const keys = activeParticipantKeys(message, participants);
  if (keys.length === 0) return false;
  const present = await Promise.all(
    keys.map(async (key) => {
      try {
        return (await fs.promises.lstat(path.join(dir, deletionNameForKey(message.id, key)))).isFile();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      }
    })
  );
  return present.every(Boolean);
}

async function removeMessageAndMarkers(folder: string, message: ShareMessage): Promise<void> {
  const dir = shareMessagesDir(folder);
  const file = path.join(dir, `${message.id}.json`);
  try {
    await fs.promises.unlink(file);
  } catch (error) {
    // The last two participants may finish concurrently on two computers.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  parsedCache.delete(file);
  await Promise.all(
    shareMessageParticipantKeys(message).map(async (key) => {
      try {
        await fs.promises.unlink(path.join(dir, deletionNameForKey(message.id, key)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    })
  );
}

async function writeShareMessage(folder: string, message: ShareMessage): Promise<void> {
  const dir = shareMessagesDir(folder);
  assertRealMetaPath(folder, dir);
  await fs.promises.mkdir(dir, { recursive: true });
  await atomicWriteText(path.join(dir, `${message.id}.json`), `${JSON.stringify(message)}\n`);
}

/** Whether this account may write into the share; the probe's answer is reused for a minute. */
async function shareIsWritable(folder: string): Promise<boolean> {
  const remembered = rememberedWritable(folder);
  if (remembered !== null) return remembered;
  const value = await probeFolderWritable(folder);
  // An undecided probe counts as "may not write" for this call and is not kept.
  if (value === null) return false;
  rememberWritable(folder, value);
  return value;
}

/**
 * The shared folder whose messages a location's board shows. Without a file
 * it is the one {@link relatedShares} puts first. With one it is the shared
 * folder the file lies in, when any: a location may hold several shared
 * folders, and a file belongs to the one around it. The file is taken as
 * relative to the location as the renderer spelled it, as `fileInsideShare`
 * does; a path that names no file inside the location changes nothing here
 * (that function then refuses it).
 */
function shareFolderFor(
  real: string,
  given: string,
  config: WinShareConfig,
  rawFile: unknown
): string {
  const related = relatedShares(real, config);
  const primary = related[0]?.folderPath ?? real;
  if (typeof rawFile !== 'string' || !path.isAbsolute(rawFile) || hasMetaDirSegment(rawFile)) {
    return primary;
  }
  const fromLocation = relativeInsidePath(given, rawFile);
  if (fromLocation === null) return primary;
  const file = path.join(real, fromLocation);
  return related.find((share) => isSameOrInsidePath(share.folderPath, file))?.folderPath ?? primary;
}

async function locate(rawPath: unknown, rawFile?: unknown): Promise<Located> {
  const given = assertLocationPath(rawPath);
  const real = await reachableLocationPath(rawPath);
  if (real === null) throw new Error('The share cannot be reached');
  const config = getWinShareConfig();
  const role = await shareRoleOf(real, config);
  if (!role) throw new Error('This location takes part in no share');
  const folder = role.kind === 'admin' ? shareFolderFor(real, given, config, rawFile) : real;
  return { given, real, role, folder };
}

/**
 * The file a message is about, as it is stored: relative to the shared
 * folder. The path is taken as relative to the location the renderer knows,
 * so a short or differently spelt share folder does not matter.
 */
function fileInsideShare({ given, real, role, folder }: Located, rawFile: unknown): string {
  if (
    typeof rawFile !== 'string' ||
    rawFile.length === 0 ||
    rawFile.length > 32_000 ||
    !path.isAbsolute(rawFile)
  ) {
    throw new Error('Invalid file path');
  }
  if (hasMetaDirSegment(rawFile)) throw new Error('Invalid file path');
  const fromLocation = relativeInsidePath(given, rawFile);
  if (fromLocation === null) throw new Error('The file is not in this location');
  if (role.kind === 'member') return fromLocation;
  const locationInsideFolder = relativeInsidePath(folder, real);
  if (locationInsideFolder !== null) return `${locationInsideFolder}\\${fromLocation}`;
  const fromFolder = relativeInsidePath(folder, path.join(real, fromLocation));
  if (fromFolder === null) throw new Error('The file is not in the shared folder');
  return fromFolder;
}

function participantsOf(role: ShareLocationRole, folder: string): ShareParticipant[] {
  if (role.kind === 'admin') {
    // Who may open this shared folder, not the computer's whole list of share users.
    const users =
      getWinShareConfig().shares.find((share) => share.folderPath === folder)?.users ?? [];
    return [
      { name: os.userInfo().username, role: 'owner' },
      ...users.map((user) => ({ name: user.name, role: 'member' as const })),
    ];
  }
  return [
    { name: role.descriptor.owner, role: 'owner' },
    ...role.descriptor.users.map((name) => ({ name, role: 'member' as const })),
  ];
}

async function buildView(located: Located, about: string | undefined): Promise<ShareMessagesView> {
  const folder = located.folder;
  const entry = entryOf(loadState(), shareStateKey(located.real));
  const identity = located.role.kind === 'admin' ? os.userInfo().username : entry.identity;
  const canWrite = await shareIsWritable(folder);
  const participants = participantsOf(located.role, folder);
  const messages = await listShareMessages(folder, identity, participants, canWrite);
  const wanted = about?.toLowerCase();
  return {
    messages: wanted === undefined ? messages : messages.filter((m) => m.file?.toLowerCase() === wanted),
    participants,
    identity,
    identityLocked: located.role.kind === 'admin',
    canWrite,
    readIds: entry.readIds,
  };
}

function requestOf(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid message request');
  }
  return raw as Record<string, unknown>;
}

/** `file` as given in a request, when one was given. */
function aboutOf(located: Located, rawFile: unknown): string | undefined {
  return rawFile === undefined || rawFile === null ? undefined : fileInsideShare(located, rawFile);
}

/** The messages of a location; `file` narrows them to one file. */
export async function getShareMessages(raw: unknown): Promise<ShareMessagesView> {
  const request = requestOf(raw);
  const located = await locate(request.locationPath, request.file);
  return buildView(located, aboutOf(located, request.file));
}

/** Post a message as this account; the stored messages afterwards. */
export async function postShareMessage(raw: unknown): Promise<ShareMessagesView> {
  const request = requestOf(raw);
  const located = await locate(request.locationPath, request.file);
  const folder = located.folder;
  if (!(await shareIsWritable(folder))) {
    throw new Error('This account may only read this share');
  }
  const entry = entryOf(loadState(), shareStateKey(located.real));
  const author = located.role.kind === 'admin' ? os.userInfo().username : entry.identity;
  if (author === null) throw new Error('Choose an account for this share first');
  const about = aboutOf(located, request.file);
  const draft: ShareMessageDraft = {
    author,
    mentions: request.mentions,
    text: request.text,
    file: about,
  };
  const message = createShareMessage(
    draft,
    `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`,
    new Date().toISOString()
  );
  const known = new Set(
    participantsOf(located.role, folder).map((participant) => participant.name.toLowerCase())
  );
  // A legacy member descriptor has no access-user list at all. Its identity
  // chooser intentionally accepts any non-owner name, so there is no roster
  // against which an author or mention could have been "removed".
  const legacyMember =
    located.role.kind === 'member' && located.role.descriptor.users.length === 0;
  if (!legacyMember && !known.has(message.author.toLowerCase())) {
    throw new Error('The selected account is no longer in this share. Choose another before posting.');
  }
  if (!legacyMember && message.mentions.some((name) => !known.has(name.toLowerCase()))) {
    throw new Error('A mentioned account is not in this share');
  }
  await writeShareMessage(folder, message);
  return buildView(located, about);
}

/** Mark messages as read for this account; the stored messages afterwards. */
export async function readShareMessages(raw: unknown): Promise<ShareMessagesView> {
  const request = requestOf(raw);
  if (!Array.isArray(request.ids)) throw new Error('Invalid message ids');
  if (request.ids.length > SHARE_READ_IDS_MAX) throw new Error('Invalid message ids');
  // Entries that are not message ids (a number, a path) are left out, not
  // refused: the list only says what this account has already seen.
  const ids = [...new Set(request.ids.filter(isShareMessageId))];
  const located = await locate(request.locationPath, request.file);
  const key = shareStateKey(located.real);
  const state = loadState();
  const entry = entryOf(state, key);
  entry.readIds = [...new Set([...entry.readIds, ...ids])].slice(-SHARE_READ_IDS_MAX);
  state.shares[key] = entry;
  await saveState(state);
  return buildView(located, aboutOf(located, request.file));
}

/**
 * Delete a message from this participant's view. The shared JSON survives
 * until the author and every recipient have each left a deletion marker;
 * only then is its content unlinked. One already gone is no error, and a
 * file that is not a message is left alone.
 */
export async function deleteShareMessage(raw: unknown): Promise<ShareMessagesView> {
  const request = requestOf(raw);
  if (!isShareMessageId(request.id)) throw new Error('Invalid message id');
  const located = await locate(request.locationPath, request.file);
  const role = located.role;
  const ownShare = role.kind === 'admin';
  const folder = located.folder;
  const dir = shareMessagesDir(folder);
  assertRealMetaPath(folder, dir);
  const file = path.join(dir, `${request.id}.json`);
  let stored: ShareMessage | null = null;
  try {
    // lstat: a link is not a message and is not followed.
    const stat = await fs.promises.lstat(file);
    stored = stat.isFile() ? await readMessageFile(file, stat) : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (stored === null) return buildView(located, aboutOf(located, request.file));
  // Probed after the message was found: deleting one that is already gone is
  // no error, whatever this account may do here.
  if (!(await shareIsWritable(folder))) {
    throw new Error('This account may only read this share');
  }

  const key = shareStateKey(located.real);
  const state = loadState();
  const entry = entryOf(state, key);
  const identity = ownShare ? os.userInfo().username : entry.identity;
  if (identity === null) throw new Error('Choose an account for this share first');
  if (!canDeleteShareMessage(stored, { identity, ownShare, canWrite: true })) {
    throw new Error('Only messages sent to or by this account can be deleted');
  }
  await atomicWriteText(path.join(dir, deletionName(request.id, identity)), '');
  if (await allParticipantsDeleted(folder, stored, participantsOf(role, folder))) {
    await removeMessageAndMarkers(folder, stored);
  }
  // This account's read mark of it goes with it.
  if (entry.readIds.includes(request.id)) {
    entry.readIds = entry.readIds.filter((id) => id !== request.id);
    state.shares[key] = entry;
    await saveState(state);
  }
  return buildView(located, aboutOf(located, request.file));
}

/** Choose the account this WhaleTag posts as on somebody else's share. */
export async function setShareMessageIdentity(raw: unknown): Promise<ShareMessagesView> {
  const request = requestOf(raw);
  let name = typeof request.name === 'string' ? request.name.trim() : '';
  if (!isValidMentionName(name)) throw new Error('Invalid account name');
  const located = await locate(request.locationPath);
  if (located.role.kind === 'admin') {
    throw new Error('The sharing side posts as its own Windows account');
  }
  if (name.toLowerCase() === located.role.descriptor.owner.toLowerCase()) {
    throw new Error('That name belongs to whoever shares the folder');
  }
  // Only an access user of this share: another name would let this account
  // post as, and delete the messages of, that other person. (A description
  // from before the user list was kept names nobody: any name goes there.)
  const users = located.role.descriptor.users;
  if (users.length > 0) {
    const known = users.find((user) => user.toLowerCase() === name.toLowerCase());
    if (known === undefined) {
      throw new Error('Choose one of the access users of this share');
    }
    name = known;
  }
  const key = shareStateKey(located.real);
  const state = loadState();
  state.shares[key] = { ...entryOf(state, key), identity: name };
  await saveState(state);
  return buildView(located, undefined);
}
