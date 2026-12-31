/**
 * Release notes for Settings › About ("What's new in {{version}}").
 *
 * `CHANGELOG.md` is bundled as text at build time (webpack `asset/source`,
 * see .erb/configs/webpack.config.base.ts) and parsed here into the section
 * that matches the running version. Pure functions — no IO, no React — so
 * the parser is tested against the real changelog.
 *
 * Format expected (Keep a Changelog, as this project writes it — see
 * CHANGELOG.md):
 *
 *   ## [0.9.0] - 2026-12-30
 *   ### Added
 *   - **中文标题**：中文段落……
 *     **English title**: English paragraph…
 *
 * Every entry is a bullet whose Chinese and English paragraphs sit on the two
 * lines following it; `language` picks which paragraph to show. Within an
 * entry, an indented line that opens with a bold lead (`**Title**: …`) starts
 * the next paragraph and any other line continues the current one. Anything
 * else (link references at the bottom, prose between sections) is ignored.
 * The release convention behind this lives in AGENTS.md "文档维护约定".
 */

export interface ReleaseNoteItem {
  title: string;
  body: string;
}

export interface ReleaseNotesGroup {
  /** Raw `###` heading of the changelog: Added / Changed / Fixed / … */
  heading: string;
  items: ReleaseNoteItem[];
}

export interface ReleaseNotes {
  /** Version as written in the heading (no leading `v`). */
  version: string;
  /** Release date as written, or null for `[Unreleased]`-style headings. */
  date: string | null;
  groups: ReleaseNotesGroup[];
  /** Total number of items across groups. */
  itemCount: number;
}

const SECTION_HEADING = /^## \[([^\]]+)\](?:\s*-\s*(\d{4}-\d{2}-\d{2}))?\s*$/;
const GROUP_HEADING = /^###\s+(.+?)\s*$/;
const ITEM_START = /^-\s+(.*)$/;
/** `**Title**：body` (full-width colon, Chinese) or `**Title**: body`. */
const TITLE_BODY = /^\*\*(.+?)\*\*\s*[：:]\s*([\s\S]*)$/;

interface Section {
  /** Lines of the section, without the heading itself. */
  lines: string[];
  /** Release date as written under the heading, or null. */
  date: string | null;
}

/** One `## [version]` section of the document, or null when there is no such section. */
function findSection(markdown: string, version: string): Section | null {
  const wanted = version.trim().replace(/^v/, '');
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let inside = false;
  let date: string | null = null;
  const out: string[] = [];
  for (const line of lines) {
    const match = SECTION_HEADING.exec(line);
    if (match) {
      if (inside) break;
      inside = match[1] === wanted;
      date = inside ? (match[2] ?? null) : null;
      continue;
    }
    if (inside) out.push(line);
  }
  return inside ? { lines: out, date } : null;
}

/** Splits a paragraph into bold title and body; a paragraph without a bold lead keeps its text as the body. */
function parseParagraph(text: string): ReleaseNoteItem {
  const match = TITLE_BODY.exec(text.trim());
  if (!match) return { title: '', body: text.trim() };
  return { title: match[1].trim(), body: match[2].trim() };
}

/**
 * Picks the paragraph for `language` out of an entry's paragraphs: the
 * first for Chinese UIs, the second for everything else. Falls back to
 * whichever paragraph exists.
 */
function paragraphFor(paragraphs: string[], language: string): string {
  const chinese = language.toLowerCase().startsWith('zh');
  if (paragraphs.length === 1) return paragraphs[0];
  return chinese ? paragraphs[0] : paragraphs[1] ?? paragraphs[0];
}

/**
 * Parse the `## [version]` section of a Keep-a-Changelog document.
 * Returns null when that version has no section (the UI then shows nothing).
 */
export function parseReleaseNotes(
  markdown: string,
  version: string,
  language: string
): ReleaseNotes | null {
  const section = findSection(markdown, version);
  if (!section) return null;
  const lines = section.lines;

  const groups: ReleaseNotesGroup[] = [];
  let group: ReleaseNotesGroup | null = null;
  let entry: string[] | null = null;
  let paragraphs: string[] = [];

  const flushParagraph = (): void => {
    if (entry) paragraphs.push(entry.join(' '));
    entry = null;
  };
  const flushEntry = (): void => {
    flushParagraph();
    if (!group || paragraphs.length === 0) return;
    const item = parseParagraph(paragraphFor(paragraphs, language));
    if (item.body || item.title) group.items.push(item);
    paragraphs = [];
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const groupMatch = GROUP_HEADING.exec(line);
    if (groupMatch) {
      flushEntry();
      group = { heading: groupMatch[1], items: [] };
      groups.push(group);
      continue;
    }
    const itemMatch = ITEM_START.exec(line);
    if (itemMatch) {
      flushEntry();
      entry = [itemMatch[1].trim()];
      continue;
    }
    if (line.trim() === '') {
      flushEntry();
      continue;
    }
    if (entry) {
      // An indented line that opens with a bold lead starts the next paragraph
      // (the English half of an entry); any other line continues this one.
      if (/^\s/.test(raw) && line.trimStart().startsWith('**')) {
        flushParagraph();
        entry = [line.trim()];
      } else {
        entry.push(line.trim());
      }
      continue;
    }
    // Prose outside any bullet (e.g. intro sentences) is not an entry.
  }
  flushEntry();

  // A heading without entries (a release with nothing removed) is not shown.
  const visible = groups.filter((g) => g.items.length > 0);
  const itemCount = visible.reduce((sum, g) => sum + g.items.length, 0);
  return {
    version: version.trim().replace(/^v/, ''),
    date: section.date,
    groups: visible,
    itemCount,
  };
}

/** i18n key for a changelog group heading; unknown headings keep their text. */
const GROUP_KEYS: Record<string, string> = {
  Added: 'releaseNotesAdded',
  Changed: 'releaseNotesChanged',
  Fixed: 'releaseNotesFixed',
  Removed: 'releaseNotesRemoved',
  Deprecated: 'releaseNotesDeprecated',
  Security: 'releaseNotesSecurity',
};

export function releaseNotesGroupKey(heading: string): string | null {
  return GROUP_KEYS[heading] ?? null;
}
