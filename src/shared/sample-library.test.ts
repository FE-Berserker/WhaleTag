/**
 * Built-in sample pack (docs/10 §18): every language pack must be valid and
 * exercise the same feature set, and the language fallback must never miss.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isQuadrantTag, isRatingTag, isWorkflowTag } from './smart-tags';
import {
  LEGACY_SAMPLE_FILES,
  SAMPLE_LABELS,
  SAMPLE_LOCALES,
  isSampleLocale,
  planSampleUpgrade,
  sampleLabelsFor,
  samplePackFor,
  validateSamplePack,
} from './sample-library';

describe('sample packs', () => {
  for (const locale of SAMPLE_LOCALES) {
    it(`${locale}: valid pack with 12 files and the same tags in every pack`, () => {
      const pack = samplePackFor(locale);
      assert.deepEqual(validateSamplePack(pack), []);
      assert.equal(pack.files.length, 12);
      assert.ok(pack.locationName.length > 0);
      assert.equal(pack.folderTags?.length, 1);
      // The two guide files sit at the root, so the folder the user lands in
      // already lists tagged files (list, grid, gallery, knowledge graph).
      const rootFiles = pack.files.filter((file) => !file.path.includes('/'));
      assert.equal(rootFiles.length, 2, 'two guide files at the sample root');
      assert.ok(rootFiles.every((file) => file.tags?.includes('getting-started')));

      // Every file carries `sample`, so the tutorial's "type sample" step works.
      for (const file of pack.files) {
        assert.ok(file.tags?.includes('sample'), `${file.path} is tagged sample`);
      }
      // Smart tags on the files are real ones: every default workflow stage,
      // a rating and a priority quadrant (recognised by `src/shared/smart-tags`).
      const tags = pack.files.flatMap((file) => file.tags ?? []);
      const stages = tags.filter(isWorkflowTag);
      assert.equal(new Set(stages).size, 5, 'all five workflow stages appear');
      assert.ok(tags.some(isRatingTag), 'a star rating appears');
      assert.ok(tags.some(isQuadrantTag), 'a priority quadrant appears');
      // Illustrations are real SVG documents, markdown files start with a heading.
      for (const file of pack.files) {
        if (file.path.endsWith('.svg')) assert.match(file.content, /^<svg xmlns=.*<\/svg>\n$/s);
        else assert.match(file.content, /^# /);
      }
    });
  }

  it('packs agree on relative structure, tags and colours so the tour reads the same', () => {
    const shape = (locale: (typeof SAMPLE_LOCALES)[number]) =>
      samplePackFor(locale).files.map((file) => ({
        ext: file.path.slice(file.path.lastIndexOf('.')),
        tags: file.tags,
        color: file.color,
        hasDescription: file.description !== undefined,
      }));
    const reference = shape('en');
    for (const locale of SAMPLE_LOCALES) {
      assert.deepEqual(shape(locale), reference, `${locale} mirrors the English pack`);
    }
  });

  it('resolves UI languages to a pack with en as the last resort', () => {
    assert.equal(samplePackFor('zh-TW'), samplePackFor('zh-TW'));
    assert.equal(samplePackFor('zh-CN').folderName, samplePackFor('zh').folderName);
    assert.equal(samplePackFor('zh-HK').folderName, samplePackFor('zh-TW').folderName);
    assert.equal(samplePackFor('zh-Hant').folderName, samplePackFor('zh-TW').folderName);
    assert.equal(samplePackFor('zh-SG').folderName, samplePackFor('zh').folderName);
    assert.equal(samplePackFor('zh-Hans').folderName, samplePackFor('zh').folderName);
    assert.equal(samplePackFor('zh_MO').folderName, samplePackFor('zh-TW').folderName);
    assert.equal(samplePackFor('ja-JP').folderName, samplePackFor('ja').folderName);
    assert.equal(samplePackFor('fr'), samplePackFor('en'));
    assert.equal(samplePackFor(undefined), samplePackFor('en'));
    assert.equal(sampleLabelsFor('ko').projects, SAMPLE_LABELS.ko.projects);
    assert.equal(sampleLabelsFor('de'), SAMPLE_LABELS.en);
  });

  it('recognises only the built-in locales', () => {
    assert.equal(isSampleLocale('zh-TW'), true);
    assert.equal(isSampleLocale('zh-CN'), false);
    assert.equal(isSampleLocale('../etc'), false);
    assert.equal(isSampleLocale(42), false);
  });

  it('reports unsafe packs instead of letting them reach the disk', () => {
    const good = samplePackFor('en');
    assert.deepEqual(
      validateSamplePack({
        ...good,
        folderName: '..',
        files: [
          { path: '/abs/file.md', content: '' },
          { path: '../escape.md', content: '' },
          { path: 'a\\b.md', content: '' },
          { path: '.whale/wsm.json', content: '' },
          { path: 'x/file.wsd.json', content: '' },
          { path: 'dup.md', content: '' },
          { path: 'dup.md', content: '' },
          { path: 'Projects/Apollo/Notes.md', content: '' },
        ],
        folderTags: [
          { path: 'not-a-folder', tags: ['x'] },
          { path: 'Projects/Apollo', tags: [] },
        ],
      }),
      [
        'invalid folderName: ..',
        'bad path shape: /abs/file.md',
        'bad path segment: ../escape.md',
        'bad path shape: a\\b.md',
        'file inside .whale: .whale/wsm.json',
        'reserved sidecar name: x/file.wsd.json',
        'duplicate path: dup.md',
        'folderTags path is not a folder of the sample: not-a-folder',
        'folderTags needs non-empty tags: Projects/Apollo',
      ]
    );
  });

  it('legacy tables name, for every locale, the two root guides under their earlier sub-folder', () => {
    const reference = LEGACY_SAMPLE_FILES.en.map((entry) => entry.to);
    assert.deepEqual(
      reference,
      ['Welcome.md', 'How tags work.md'],
      'en: the two root guides'
    );
    for (const locale of SAMPLE_LOCALES) {
      const pack = samplePackFor(locale);
      const legacy = LEGACY_SAMPLE_FILES[locale];
      // The targets are this locale's own root guides (localized file names)…
      const rootGuides = pack.files.filter((file) => !file.path.includes('/'));
      assert.equal(legacy.length, rootGuides.length, `${locale}: one entry per root guide`);
      assert.deepEqual(
        legacy.map((entry) => entry.to).sort(),
        rootGuides.map((file) => file.path).sort(),
        `${locale}: the targets are the root guides of this locale's pack`
      );
      for (const entry of legacy) {
        assert.ok(
          pack.files.some((file) => file.path === entry.to),
          `${locale}: ${entry.to} is a pack file`
        );
        assert.ok(
          !pack.files.some((file) => file.path === entry.from),
          `${locale}: ${entry.from} is no longer written by the pack`
        );
        assert.ok(entry.from.includes('/'), `${locale}: ${entry.from} sits in a sub-folder`);
        assert.ok(!entry.to.includes('/'), `${locale}: ${entry.to} sits at the root`);
        // The old copy, once moved, is what the pack expects: same file name.
        assert.equal(entry.from.slice(entry.from.lastIndexOf('/') + 1), entry.to);
      }
    }
  });

  it('plans an update: move untouched old-layout guides, write everything else that is missing', () => {
    const pack = samplePackFor('en');
    const rootGuides = pack.files.filter((file) => !file.path.includes('/'));
    const legacyPaths = LEGACY_SAMPLE_FILES.en.map((entry) => entry.from);

    // Complete library → nothing to do.
    assert.deepEqual(
      planSampleUpgrade(pack, 'en', (path) => pack.files.some((file) => file.path === path)),
      { moves: [], writes: [] }
    );

    // Old layout: root guides missing, their sub-folder copies present → moves.
    const has = (path: string) =>
      legacyPaths.includes(path) || pack.files.some((file) => file.path === path && file.path.includes('/'));
    const plan = planSampleUpgrade(pack, 'en', has);
    assert.deepEqual(
      plan.moves.map((move) => ({ from: move.from, to: move.file.path })),
      LEGACY_SAMPLE_FILES.en.map((entry) => ({ from: entry.from, to: entry.to }))
    );
    assert.deepEqual(plan.writes, []);

    // Guides deleted by the user (no old copy either) → written fresh.
    const deleted = planSampleUpgrade(pack, 'en', (path) =>
      pack.files.some((file) => file.path === path && file.path.includes('/'))
    );
    assert.deepEqual(deleted.moves, []);
    assert.deepEqual(
      deleted.writes.map((file) => file.path),
      rootGuides.map((file) => file.path)
    );

    // An empty folder (or a pack in another language) → the whole pack is written.
    const empty = planSampleUpgrade(pack, 'en', () => false);
    assert.deepEqual(empty.moves, []);
    assert.deepEqual(empty.writes, pack.files);
  });
});
