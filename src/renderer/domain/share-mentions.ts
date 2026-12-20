import { isSameOrInsidePath } from '../../shared/win-share-rules';
import type {
  ShareMessage,
  ShareMessagesView,
  ShareParticipant,
} from '../../shared/share-messages';

/**
 * @-mentions of the share message panel: pure text and list logic, so the
 * panel itself only renders (docs/22 §8).
 */

/**
 * Scripts written without spaces between words (Chinese, Japanese, Korean):
 * a `@` right behind a character of one begins a mention of its own, not the
 * inside of a word.
 */
const CJK_SCRIPTS = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}`;
/**
 * The punctuation of those scripts and of wide typesetting — `「（」》、`,
 * `“”`, full-width `！` — but not the full-width `＠` itself (U+FF20), which
 * is no boundary, just as `@@` is none.
 */
const WIDE_PUNCTUATION = String.raw`\u2000-\u206F\u2E80-\u303F\uFE30-\uFE4F\uFF01-\uFF1F\uFF21-\uFFEF`;
/**
 * What may stand before the `@` of a mention: the start of the text,
 * whitespace, a CJK character or wide punctuation. Never a letter, a digit
 * or another `@`: that is an e-mail address or the inside of a word.
 */
const BEFORE_MENTION = new RegExp(`^[\\s${CJK_SCRIPTS}${WIDE_PUNCTUATION}]$`, 'u');
/**
 * `@name` behind such a boundary — the boundary is only looked at, not
 * taken, so `@张三和@李四` finds both; the name is one word, and the
 * punctuation that closes it is cut off below.
 */
const MENTION = new RegExp(`(?<=^|[\\s${CJK_SCRIPTS}${WIDE_PUNCTUATION}])@([^\\s@]+)`, 'gu');
/**
 * What may close a name without being part of it: a sentence mark, or the
 * bracket or quote that ends it — ASCII (`)`, `]`, `"`), full-width (`）`,
 * `！`) or CJK (`」`, `》`, `”`). A name may still end in `_`, `-` or `(`.
 */
const TRAILING_PUNCTUATION = /[\p{Pe}\p{Pf}"'＇＂,.:;!?，．：；！？、。]+$/u;
/**
 * Wide punctuation ends the name even when more text follows it without a
 * space, as is usual in those scripts (`@张三，请看`, `（@张三）看一下`).
 * Only wide marks: an account name may well hold `)` or `.`.
 */
const WIDE_MARK = new RegExp(`[${WIDE_PUNCTUATION}]`, 'u');
/** What ends a word in a script written without spaces: a CJK character or wide punctuation. */
const WIDE_TEXT = new RegExp(`[${CJK_SCRIPTS}${WIDE_PUNCTUATION}]`, 'u');
/** Whitespace or wide punctuation right before the caret: a mention inserted there needs no space. */
const AFTER_BOUNDARY = new RegExp(`[\\s${WIDE_PUNCTUATION}]$`, 'u');
/** A space or a punctuation mark right behind the caret: a mention inserted there needs no space behind it. */
const STARTS_SEPARATED = /^[\s\p{P}]/u;

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The name in the word behind an `@`: up to the first wide punctuation mark, without the punctuation that follows it. */
function typedName(word: string): string {
  const mark = word.search(WIDE_MARK);
  return (mark < 0 ? word : word.slice(0, mark)).replace(TRAILING_PUNCTUATION, '');
}

/** Whether the `@` at `at` begins a mention: what stands before it is a boundary. */
function mentionStartsAt(text: string, at: number): boolean {
  if (at === 0) return true;
  // One character, even one of two code units (the rarer Han characters are):
  // the character before the `@` starts at its high surrogate, if there is one.
  const unit = text.charCodeAt(at - 1);
  const lead = unit >= 0xdc00 && unit <= 0xdfff ? at - 2 : at - 1;
  const before = lead >= 0 ? text.codePointAt(lead) : undefined;
  return before !== undefined && BEFORE_MENTION.test(String.fromCodePoint(before));
}

/** The name behind one match of `MENTION`, or null when it is nobody's. */
function named(match: RegExpExecArray, participants: readonly ShareParticipant[]): string | null {
  const typed = typedName(match[1]);
  if (typed === '') return null;
  return participants.find((p) => sameName(p.name, typed))?.name ?? null;
}

export interface MentionReading {
  /** The participants the text names, in the spelling the share knows, in order of appearance. */
  mentions: string[];
  /** @names that match no participant, as typed. */
  unknown: string[];
}

/** Reads the @names of a draft against the participants of the share. */
export function readMentions(
  text: string,
  participants: readonly ShareParticipant[]
): MentionReading {
  const mentions: string[] = [];
  const unknown: string[] = [];
  for (const match of text.matchAll(MENTION)) {
    const raw = typedName(match[1]);
    const canonical = named(match, participants);
    if (canonical === null) {
      if (raw !== '' && !unknown.some((u) => sameName(u, raw))) unknown.push(raw);
      continue;
    }
    if (!mentions.some((m) => sameName(m, canonical))) mentions.push(canonical);
  }
  return { mentions, unknown };
}

/**
 * `@name ` at the caret, separated from the word before it when there is one
 * — and from the one behind it, which brings its own separation when it
 * begins with a space or a mark: no second space is put there.
 */
export function insertMention(
  text: string,
  name: string,
  caret: number
): { text: string; caret: number } {
  const at = Math.max(0, Math.min(text.length, caret));
  const before = text.slice(0, at);
  const lead = at === 0 || AFTER_BOUNDARY.test(before) ? '' : ' ';
  const trail = STARTS_SEPARATED.test(text.slice(at)) ? '' : ' ';
  const inserted = `${lead}@${name}${trail}`;
  return { text: before + inserted + text.slice(at), caret: at + inserted.length };
}

/** The @-mention being typed: where its `@` is and what was typed behind it, up to the caret. */
export interface MentionQuery {
  at: number;
  typed: string;
  caret: number;
}

/**
 * The @-mention the caret is in the middle of: an `@` behind a boundary (the
 * start of the text, whitespace, a CJK character or wide punctuation — the
 * places a mention counts), with the caret right behind what is typed so
 * far, all one word. Null anywhere else: an `@` inside a word or an e-mail
 * address offers nobody.
 */
export function mentionQueryAt(text: string, caret: number): MentionQuery | null {
  const at = Math.max(0, Math.min(text.length, caret));
  const start = text.lastIndexOf('@', at - 1);
  if (start < 0 || !mentionStartsAt(text, start)) return null;
  const typed = text.slice(start + 1, at);
  if (/\s|@/.test(typed)) return null;
  return { at: start, typed, caret: at };
}

/** How many accounts the list under the field offers at most. */
export const MENTION_SUGGESTIONS_MAX = 8;

/**
 * Who is offered for a mention being typed: the other accounts of the share
 * whose name has what was typed in it — those beginning with it first — in
 * alphabetical order.
 */
export function mentionCandidates(
  query: MentionQuery,
  participants: readonly ShareParticipant[],
  identity: string | null
): ShareParticipant[] {
  const needle = query.typed.toLowerCase();
  return participants
    .filter((p) => identity === null || !sameName(p.name, identity))
    .map((p) => ({ p, found: p.name.toLowerCase().indexOf(needle) }))
    .filter((hit) => hit.found >= 0)
    .sort((a, b) => a.found - b.found || a.p.name.localeCompare(b.p.name))
    .slice(0, MENTION_SUGGESTIONS_MAX)
    .map((hit) => hit.p);
}

/** The end of the word that runs on from `from`: the next whitespace or `@`, or the end of the text. */
function wordEnd(text: string, from: number): number {
  let end = from;
  while (end < text.length && !/[\s@]/.test(text[end])) end += 1;
  return end;
}

/** How much of `rest` is the tail of `name` behind what was typed — `ice` of `alice` behind `al`. */
function tailLength(rest: string, name: string, typed: string): number {
  const tail = name.slice(typed.length);
  if (tail === '' || !sameName(name.slice(0, typed.length), typed)) return 0;
  let length = 0;
  while (
    length < tail.length &&
    length < rest.length &&
    rest[length].toLowerCase() === tail[length].toLowerCase()
  ) {
    length += 1;
  }
  return length === tail.length ? length : 0;
}

/**
 * The text with the mention being typed completed as `@name`. The caret may
 * stand inside an existing @word: the rest of the word goes with what was
 * typed when it is the tail of the name (`@al|ice` becomes `@Alice`, not
 * `@Alice ice`) or, in a script written with spaces, any continuation of the
 * word (`@c|arol` completed as Cedric gives `@Cedric`); the punctuation that
 * closes the word stays behind the name. In a script written without spaces
 * what follows the caret may be the next word, so only the tail of the name
 * is taken (`请@张|三看一下` becomes `请@张三 看一下`). A space follows
 * unless one — or a sentence mark — is already there; the caret behind it.
 */
export function completeMention(
  text: string,
  query: MentionQuery,
  name: string
): { text: string; caret: number } {
  const caret = Math.max(query.at, Math.min(text.length, query.caret));
  const end = wordEnd(text, caret);
  const rest = text.slice(caret, end);
  const typed = text.slice(query.at + 1, caret);
  let cut = tailLength(rest, name, typed);
  if (cut === 0 && !WIDE_TEXT.test(rest)) {
    cut = rest.replace(TRAILING_PUNCTUATION, '').length;
  }
  const inserted = `@${name}`;
  const space = /^[\s\p{P}]/u.test(text.slice(caret + cut)) ? '' : ' ';
  return {
    text: `${text.slice(0, query.at)}${inserted}${space}${text.slice(caret + cut)}`,
    caret: query.at + inserted.length + space.length,
  };
}

export type MessageSegment = { text: string; mention: string | null };

/** The text of a message in pieces, so the panel can set its @names apart. */
export function splitMessageText(
  text: string,
  participants: readonly ShareParticipant[]
): MessageSegment[] {
  const segments: MessageSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(MENTION)) {
    const canonical = named(match, participants);
    if (canonical === null) continue;
    const start = match.index;
    const end = start + 1 + typedName(match[1]).length;
    if (start > last) segments.push({ text: text.slice(last, start), mention: null });
    segments.push({ text: text.slice(start, end), mention: canonical });
    last = end;
  }
  if (last < text.length) segments.push({ text: text.slice(last), mention: null });
  return segments;
}

/** Whether this account wrote the message — told by the author's name, whatever its case. */
export function isOwnMessage(message: ShareMessage, identity: string): boolean {
  return sameName(message.author, identity);
}

/**
 * Whether a message is the reader's business: addressed to everybody (no
 * names) or to them by name — never their own.
 */
export function isForReader(message: ShareMessage, identity: string): boolean {
  if (isOwnMessage(message, identity)) return false;
  return (
    message.mentions.length === 0 || message.mentions.some((name) => sameName(name, identity))
  );
}

/** The messages of the three tabs of the panel. */
export interface MessageTrays {
  /** What is for this account and not read yet. */
  unread: ShareMessage[];
  /** What was read. */
  read: ShareMessage[];
  /** What this account sent, to whoever — what they wrote is theirs to look over. */
  sent: ShareMessage[];
}

/** No message on any tab: what the panel has to show before its account is chosen. */
export const EMPTY_MESSAGE_TRAYS: MessageTrays = { unread: [], read: [], sent: [] };

/**
 * The messages of the panel under its tabs: unread and read hold what is
 * for this account, sent what this account wrote itself. Every message
 * lands in one of the three at most — own notes never count as mail, not
 * even where they name the sender.
 */
export function splitMessages(view: ShareMessagesView): MessageTrays {
  const identity = view.identity;
  if (identity === null) return EMPTY_MESSAGE_TRAYS;
  const read = new Set(view.readIds);
  const unread: ShareMessage[] = [];
  const done: ShareMessage[] = [];
  const sent: ShareMessage[] = [];
  for (const message of view.messages) {
    if (isOwnMessage(message, identity)) sent.push(message);
    else if (isForReader(message, identity)) {
      if (read.has(message.id)) done.push(message);
      else unread.push(message);
    }
  }
  return { unread, read: done, sent };
}

/**
 * The path of a file stored relative to a share — a plain join: the path is
 * whatever the message file says, so a caller that acts on it (navigates,
 * opens) checks it with `staysInsideShare` first.
 */
export function fileInShare(shareRoot: string, file: string): string {
  return shareRoot.endsWith('\\') ? `${shareRoot}${file}` : `${shareRoot}\\${file}`;
}

/**
 * Whether the joined path of a message's file may be acted on: it lies inside
 * the share's folder (the shared rule, whole path segments), climbs out of no
 * folder on the way (`..` is not a folder a message file gets to name) and
 * carries no second drive letter (a `file` stored as an absolute path).
 */
export function staysInsideShare(shareRoot: string, absolutePath: string): boolean {
  const segments = absolutePath.split(/[\\/]+/);
  return (
    !segments.includes('..') &&
    !segments.slice(1).some((segment) => segment.includes(':')) &&
    isSameOrInsidePath(shareRoot, absolutePath)
  );
}

/**
 * The path of a message's file when it may be acted on — it stays inside the
 * share — and null otherwise: a file stored with a path that leaves the share
 * is nobody's to look up, open or show.
 */
export function fileInsideShare(shareRoot: string, file: string): string | null {
  const absolute = fileInShare(shareRoot, file);
  return staysInsideShare(shareRoot, absolute) ? absolute : null;
}

/** The messages about one file, in the order the file first comes up; `file` is undefined for those about none. */
export interface FileMessageGroup {
  file: string | undefined;
  messages: ShareMessage[];
}

/**
 * The messages under their files: a file has as many messages as are about
 * it, and the board shows them on one card. A file is told by its stored
 * path; messages about no file share a card.
 */
export function groupMessagesByFile(messages: readonly ShareMessage[]): FileMessageGroup[] {
  const groups = new Map<string | undefined, ShareMessage[]>();
  for (const message of messages) {
    const group = groups.get(message.file);
    if (group === undefined) groups.set(message.file, [message]);
    else group.push(message);
  }
  return [...groups].map(([file, grouped]) => ({ file, messages: grouped }));
}

/** The tag a share user's chip drags: the account's `@name`. */
export function userChipOf(name: string): string {
  return `@${name}`;
}

/**
 * The account a dragged chip names, or null for any other dragged thing: a
 * plain tag, or a chip of somebody who is no longer in the share.
 */
export function userChipName(item: unknown, participants: readonly ShareParticipant[]): string | null {
  if (item === null || typeof item !== 'object' || !('mention' in item)) return null;
  const mention = (item as { mention?: unknown }).mention;
  return typeof mention === 'string' && participants.some((p) => p.name === mention) ? mention : null;
}
