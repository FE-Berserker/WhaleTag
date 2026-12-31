/**
 * CHANGELOG.md → "What's new" parser. The first test runs against the real
 * changelog and the version in package.json, so a release that forgets to add
 * its `## [x.y.z]` section (docs convention: bump + section in one commit)
 * fails here; the rest pin the parsing rules on synthetic text.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  parseReleaseNotes,
  releaseNotesGroupKey,
} from './release-notes';

const changelog = readFileSync(join(__dirname, '../../../../CHANGELOG.md'), 'utf8');
const pkg = JSON.parse(readFileSync(join(__dirname, '../../../../package.json'), 'utf8')) as {
  version: string;
};

const SAMPLE = `# Changelog

## [Unreleased]

## [1.2.0] - 2026-11-05

### Added
- **设置教程**：设置里新增教程页面，介绍位置、标签和视图。
  **Settings tutorial**: A new tutorial page in Settings covers locations, tags and views.
- Plain bullet without a bold title
  continued on an indented line.

### Fixed
- **修复崩溃**：打开空文件夹时不再崩溃。
  **Fix crash**: Opening an empty folder no longer crashes.
  Second English paragraph.

### Removed

## [1.1.0] - 2026-10-01

### Changed
- **旧条目**：旧版本的内容。
  **Old entry**: Content from the previous version.

[Unreleased]: https://example.invalid/compare/v1.2.0...HEAD
[1.2.0]: https://example.invalid/compare/v1.1.0...v1.2.0
`;

describe('parseReleaseNotes', () => {
  it('finds the running version in the real changelog with zh/en paragraphs', () => {
    const en = parseReleaseNotes(changelog, pkg.version, 'en');
    assert.ok(en, `CHANGELOG.md has a [${pkg.version}] section`);
    assert.ok(en.itemCount > 0, 'section has at least one item');
    assert.ok(
      en.groups.every((group) => releaseNotesGroupKey(group.heading) !== null),
      'every heading is one of Added/Changed/Fixed/…'
    );
    // The English reader gets the second paragraph of each entry.
    for (const group of en.groups) {
      for (const item of group.items) {
        assert.ok(item.body.length > 0);
        assert.ok(
          !/^[\u4e00-\u9fff]/.test(item.body),
          `English paragraph first for: ${item.title}`
        );
      }
    }
    const zh = parseReleaseNotes(changelog, pkg.version, 'zh-TW');
    assert.ok(zh);
    assert.equal(zh.itemCount, en.itemCount);
    // zh-TW is routed to the Chinese paragraph (first) of each entry.
    const zhBodies = zh.groups.flatMap((group) => group.items.map((item) => item.body));
    const enBodies = en.groups.flatMap((group) => group.items.map((item) => item.body));
    assert.notDeepEqual(zhBodies, enBodies);
  });

  it('parses groups, titles, dates and both paragraphs of a section', () => {
    const en = parseReleaseNotes(SAMPLE, '1.2.0', 'en');
    assert.ok(en);
    assert.equal(en.version, '1.2.0');
    assert.equal(en.date, '2026-11-05');
    assert.equal(en.itemCount, 3);
    assert.deepEqual(
      en.groups.map((group) => group.heading),
      ['Added', 'Fixed']
    );

    const [tutorial, plain] = en.groups[0].items;
    assert.equal(tutorial.title, 'Settings tutorial');
    assert.match(tutorial.body, /^A new tutorial page in Settings covers locations, tags and views\.$/);
    // A bullet without a bold lead keeps its text as the body, continuation joined.
    assert.equal(plain.title, '');
    assert.equal(plain.body, 'Plain bullet without a bold title continued on an indented line.');

    const [crash] = en.groups[1].items;
    assert.equal(crash.title, 'Fix crash');
    // A further indented line without a bold lead continues the same paragraph.
    assert.equal(crash.body, 'Opening an empty folder no longer crashes. Second English paragraph.');

    const zh = parseReleaseNotes(SAMPLE, '1.2.0', 'zh');
    assert.ok(zh);
    assert.equal(zh.groups[0].items[0].title, '设置教程');
    assert.match(zh.groups[0].items[0].body, /^设置里新增教程页面/);
  });

  it('only reads the requested section and tolerates a leading "v"', () => {
    const previous = parseReleaseNotes(SAMPLE, 'v1.1.0', 'en');
    assert.ok(previous);
    assert.equal(previous.version, '1.1.0');
    assert.deepEqual(
      previous.groups.map((group) => group.heading),
      ['Changed']
    );
    assert.equal(previous.itemCount, 1);
    assert.equal(previous.groups[0].items[0].title, 'Old entry');
  });

  it('returns null for a version without a section', () => {
    assert.equal(parseReleaseNotes(SAMPLE, '0.0.1', 'en'), null);
    assert.equal(parseReleaseNotes(SAMPLE, '1.2', 'en'), null);
  });

  it('maps headings to i18n keys and keeps unknown headings as text', () => {
    assert.equal(releaseNotesGroupKey('Added'), 'releaseNotesAdded');
    assert.equal(releaseNotesGroupKey('Fixed'), 'releaseNotesFixed');
    assert.equal(releaseNotesGroupKey('Migration notes'), null);
  });
});
