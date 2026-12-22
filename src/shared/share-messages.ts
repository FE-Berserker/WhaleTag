/**
 * Messages left in a shared folder (docs/22 §8): the short notes with which
 * the people of a share address each other. Every message is one JSON file
 * under `<folder>/.whale/messages/`, written once and never changed, so two
 * people can post at the same time without overwriting each other.
 *
 * These rules are shared by the renderer (instant feedback) and the main
 * process (the authoritative check before anything is written).
 */

import { META_DIR } from './whale-meta';

export const SHARE_MESSAGE_SCHEMA = 'whaletag-share-message/1';

/** A message is at most this many characters long. */
export const SHARE_MESSAGE_MAX_LENGTH = 2000;

/** At most this many people are addressed at once. */
export const SHARE_MESSAGE_MAX_MENTIONS = 20;

/**
 * An account name is at most this long: Windows allows 20 characters for a
 * local account, a Microsoft account signs in with a full e-mail address.
 */
export const SHARE_NAME_MAX_LENGTH = 64;

/** The newest this many read states are kept; anything older counts as unread. */
export const SHARE_READ_IDS_MAX = 5000;

// eslint-disable-next-line no-control-regex -- a control character in an account name is never meant for a mention
const NAME_FORBIDDEN = /[\x00-\x1f\x7f-\x9f@]/;

/** `<time in base 36>-<12 hex digits>`; the time part outgrows eight characters in 2059. */
const MESSAGE_ID = /^[0-9a-z]{1,10}-[0-9a-f]{12}$/;

/** Whether `id` is spelled like a message's: it becomes a file name, so nothing else may get through. */
export function isShareMessageId(id: unknown): id is string {
  return typeof id === 'string' && MESSAGE_ID.test(id);
}

export interface ShareMessage {
  schema: typeof SHARE_MESSAGE_SCHEMA;
  /** File name stem under `<folder>/.whale/messages/`; unique within the share. */
  id: string;
  /** The account name the sender posts as. */
  author: string;
  /** The account names addressed with @; at least one, never the author. */
  mentions: string[];
  text: string;
  /**
   * The file the message is about: relative to the shared folder, `\`
   * separators. Absent for a message about the share in general.
   */
  file?: string;
  /** ISO-8601. */
  createdAt: string;
}

/** A message before it has an id or a time; every field is still untrusted. */
export interface ShareMessageDraft {
  author: unknown;
  mentions: unknown;
  text: unknown;
  file?: unknown;
}

/** What is wrong with a draft, or null when it can be posted. */
export type ShareMessageProblem = 'author' | 'mentions' | 'text' | 'file';

/** One person who can be addressed on a share. */
export interface ShareParticipant {
  name: string;
  /** `owner` shared the folder; `member` is one of its access users. */
  role: 'owner' | 'member';
}

/** What the message panel of a location shows. */
export interface ShareMessagesView {
  /** The share's messages — only those about `file` when one was asked for — newest first. */
  messages: ShareMessage[];
  /** The owner first, then the access users. */
  participants: ShareParticipant[];
  /** The account this WhaleTag posts and receives as here; null until chosen on somebody else's share. */
  identity: string | null;
  /** False on somebody else's share, where the account may be chosen or changed. */
  identityLocked: boolean;
  /** Whether messages may be written here; false on a share this account may only read. */
  canWrite: boolean;
  /** Ids of the messages this account has read (the whole share, not only those about `file`). */
  readIds: string[];
}

/** Read the messages of a location; `file` (an absolute path) narrows them to one file. */
export interface ShareMessagesRequest {
  locationPath: string;
  file?: string;
}

export interface SharePostRequest extends ShareMessagesRequest {
  text: string;
  mentions: string[];
}

export interface ShareReadRequest extends ShareMessagesRequest {
  ids: string[];
}

export interface ShareDeleteRequest extends ShareMessagesRequest {
  id: string;
}

export interface ShareIdentityRequest {
  locationPath: string;
  name: string;
}

/** What an account is on a share, as far as deleting a message goes. */
export interface ShareDeleter {
  identity: string | null;
  /** Whether this computer shares the folder. It does not bypass participation. */
  ownShare: boolean;
  canWrite: boolean;
}

/** Author and recipients, case-folded: the people whose deletes retire a message. */
export function shareMessageParticipantKeys(
  message: Pick<ShareMessage, 'author' | 'mentions'>
): string[] {
  return [...new Set([message.author, ...message.mentions].map((name) => name.toLowerCase()))];
}

/**
 * Whether an account may delete a message from its own view. Senders and
 * recipients may do so; the shared file survives until every participant has
 * deleted it. Read-only accounts cannot create that shared deletion marker.
 */
export function canDeleteShareMessage(
  message: Pick<ShareMessage, 'author' | 'mentions'>,
  account: ShareDeleter
): boolean {
  if (!account.canWrite || account.identity === null) return false;
  return shareMessageParticipantKeys(message).includes(account.identity.toLowerCase());
}

/**
 * A name as it may be posted under or addressed: one line of 1–64 characters
 * without control characters or `@` (which would blur the mentions), and no
 * whitespace around it.
 */
export function isValidMentionName(name: string): boolean {
  return (
    name === name.trim() &&
    name.length > 0 &&
    name.length <= SHARE_NAME_MAX_LENGTH &&
    !NAME_FORBIDDEN.test(name)
  );
}

/**
 * The mentions of a draft as they are stored: unique names, trimmed, in the
 * order first seen. Null when the list is empty, too long, or holds anything
 * that is not a valid name.
 */
export function normalizeMentions(raw: unknown): string[] | null {
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > SHARE_MESSAGE_MAX_MENTIONS
  ) {
    return null;
  }
  const seen = new Set<string>();
  const names: string[] = [];
  for (const item of raw) {
    const name = typeof item === 'string' ? item.trim() : '';
    if (!isValidMentionName(name)) return null;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

/**
 * The file a message is about: a relative path inside the shared folder with
 * `\` separators — no drive, no other separator (`/` is read as one by the
 * Win32 API, and so is a trailing space or dot, which would turn `.. ` into
 * `..`), no `..`, and nothing in the app's own `.whale` folder.
 */
export function isValidShareFile(file: unknown): file is string {
  if (typeof file !== 'string' || file.length === 0 || file.length > 1000) {
    return false;
  }
  if (
    // eslint-disable-next-line no-control-regex -- the pattern is the point: no control character may reach a path
    /[\x00-\x1f\x7f-\x9f/<>:"|?*]/.test(file) ||
    /^[\\/]/.test(file)
  ) {
    return false;
  }
  return file.split('\\').every((segment) => {
    const lower = segment.toLowerCase();
    return (
      segment.length > 0 &&
      !segment.endsWith('.') &&
      !/\s$/.test(segment) &&
      lower !== '.' &&
      lower !== '..' &&
      lower !== META_DIR
    );
  });
}

function mentionsAddressSomeoneElse(author: string, mentions: string[]): boolean {
  return mentions.some((name) => name.toLowerCase() !== author.toLowerCase());
}

/** What is wrong with a draft, or null when it can be posted. */
export function shareMessageProblem(draft: ShareMessageDraft): ShareMessageProblem | null {
  if (typeof draft.author !== 'string' || !isValidMentionName(draft.author)) {
    return 'author';
  }
  const mentions = normalizeMentions(draft.mentions);
  if (mentions === null || !mentionsAddressSomeoneElse(draft.author, mentions)) {
    return 'mentions';
  }
  if (
    typeof draft.text !== 'string' ||
    draft.text.trim().length === 0 ||
    draft.text.length > SHARE_MESSAGE_MAX_LENGTH
  ) {
    return 'text';
  }
  if (draft.file !== undefined && !isValidShareFile(draft.file)) {
    return 'file';
  }
  return null;
}

/** The message stored for a valid draft; the author is dropped from the mentions. Throws for an invalid one. */
export function createShareMessage(
  draft: ShareMessageDraft,
  id: string,
  createdAt: string
): ShareMessage {
  const problem = shareMessageProblem(draft);
  if (problem) throw new Error(`Invalid message (${problem})`);
  if (!isShareMessageId(id)) throw new Error('Invalid message (id)');
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) {
    throw new Error('Invalid message (createdAt)');
  }
  const author = draft.author as string;
  const message: ShareMessage = {
    schema: SHARE_MESSAGE_SCHEMA,
    id,
    author,
    mentions: (normalizeMentions(draft.mentions) ?? []).filter(
      (name) => name.toLowerCase() !== author.toLowerCase()
    ),
    text: (draft.text as string).trim(),
    createdAt,
  };
  if (draft.file !== undefined) message.file = draft.file as string;
  return message;
}

/**
 * The message in a stored file, or null unless every field is sound: a
 * damaged or foreign file is simply not shown.
 */
export function parseShareMessage(raw: unknown): ShareMessage | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.schema !== SHARE_MESSAGE_SCHEMA) return null;
  if (typeof record.id !== 'string' || !MESSAGE_ID.test(record.id)) return null;
  if (
    typeof record.createdAt !== 'string' ||
    !Number.isFinite(Date.parse(record.createdAt))
  ) {
    return null;
  }
  if (
    shareMessageProblem({
      author: record.author,
      mentions: record.mentions,
      text: record.text,
      file: record.file,
    }) !== null
  ) {
    return null;
  }
  return createShareMessage(
    {
      author: record.author,
      mentions: record.mentions,
      text: record.text,
      file: record.file,
    },
    record.id,
    record.createdAt
  );
}
