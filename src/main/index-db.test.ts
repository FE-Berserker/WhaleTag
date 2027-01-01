import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'path';
import os from 'os';
import { promises as fsp } from 'fs';
import Database from 'better-sqlite3';
import { META_DIR } from '../shared/whale-meta';
import { buildIndex, buildTouchReport } from './indexer';
import {
  ingestFiles,
  ingestTouchedPaths,
  collectionCandidates,
  ingestCollectionPaths,
  filesPrior,
  filesPriorForPaths,
  queryFiles,
  advancedQuery,
  advancedQueryPage,
  distinctTags,
  insertFulltext,
  deleteFulltextPaths,
  fulltextPrior,
  queryFulltext,
  hasFulltext,
  markFulltextInitialized,
  indexStatus,
  closeDb,
  loadExifProcessed,
  markExifProcessed,
  markExifProcessedMany,
  clearExifProcessed,
  _lastTagDriveForTest,
} from './index-db';
import type { AdvancedSearchCursor, AdvancedSearchSort, IndexEntry } from '../shared/ipc-types';
import type { SearchQuery } from '../shared/search-query';

async function tmpRoot(): Promise<string> {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'whale-idx-'));
}

/** Creates `.whale/` so getDb can open `<root>/.whale/index.db` there. */
async function setup(root: string): Promise<void> {
  await fsp.mkdir(path.join(root, '.whale'), { recursive: true });
}

function entry(over: Partial<IndexEntry> & { path: string }): IndexEntry {
  return {
    name: over.name ?? path.basename(over.path),
    isDir: false,
    size: 0,
    mtime: 0,
    ext: '',
    tags: [],
    ...over,
  };
}

function emptyQ(): SearchQuery {
  return {
    text: '',
    tags: [],
    tagMatch: 'all',
    excludeTags: [],
    type: 'any',
    extensions: [],
    sizeMinBytes: null,
    sizeMaxBytes: null,
    modifiedAfter: null,
    modifiedBefore: null,
  };
}

function firstCursor(root: string, q = emptyQ(), scope = ''): AdvancedSearchCursor {
  const { nextCursor } = advancedQueryPage(root, q, scope);
  assert.ok(nextCursor, 'fixture should have more than one page');
  return nextCursor;
}

const stalePage = { entries: [], hasMore: false, nextCursor: null, indexChanged: true };

describe('index-db (SQLite + FTS5 trigram)', () => {
  it('keeps the indexed identity until a fresh walk, including a same-size, same-mtime replacement', async () => {
    const root = await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()), 'whale-index-identity-'));
    const file = path.join(root, 'review.txt');
    const stamp = new Date(1_700_000_000_000);
    const page = () => advancedQueryPage(root, { ...emptyQ(), text: 'review' }).entries[0];
    async function replace(content: string) {
      const temporary = path.join(root, 'next.txt');
      await fsp.writeFile(temporary, content);
      await fsp.utimes(temporary, stamp, stamp);
      await fsp.rename(temporary, file);
    }
    try {
      await replace('one');
      await ingestFiles(root, await buildIndex(root));
      const original = page();
      assert.match(original.identity ?? '', /^[a-f0-9]{64}$/);
      assert.ok(!('identity' in queryFiles(root, 'review')[0]));
      assert.ok(!('identity' in advancedQuery(root, emptyQ())[0]));

      await replace('two');
      closeDb(root);
      assert.deepEqual(page(), original, 'a query must not attach the replacement file ID to an old row');
      await ingestTouchedPaths(root, await buildTouchReport(root, ['review.txt']));
      const touched = page();
      assert.notEqual(touched.identity, original.identity);
      assert.deepEqual(touched, { ...original, identity: touched.identity });

      await replace('new');
      await ingestFiles(root, await buildIndex(root));
      const rebuilt = page();
      assert.ok(rebuilt.identity && rebuilt.identity !== touched.identity);
      assert.deepEqual(rebuilt, { ...original, identity: rebuilt.identity });
      const writes: number[] = [];
      await ingestFiles(root, await buildIndex(root), (count) => writes.push(count));
      assert.deepEqual(writes, [], 'same object, size, mtime and tags still skip the upsert');
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('upgrades an old index on ingest only, preserving untouched rows without invented identities', async () => {
    const root = await tmpRoot();
    const database = path.join(root, META_DIR, 'index.db');
    const q = { ...emptyQ(), tags: ['review'] };
    const files = ['a.txt', 'b.txt'].map((name) => entry({ path: name, tags: ['review'] }));
    try {
      await ingestFiles(root, files);
      assert.equal(advancedQueryPage(root, q).entries.length, 2);
      closeDb(root);
      const old = new Database(database);
      try {
        old.exec('ALTER TABLE files DROP COLUMN identity');
      } finally {
        old.close();
      }
      assert.deepEqual(advancedQueryPage(root, q).entries, files);
      assert.equal(filesPrior(root).size, 2);
      const inspect = new Database(database, { readonly: true });
      try {
        const columns = inspect.pragma('table_info(files)') as { name: string }[];
        assert.ok(!columns.some((column) => column.name === 'identity'));
      } finally {
        inspect.close();
      }
      const fresh = { ...files[0], identity: 'e'.repeat(64) };
      const changes = { entries: [fresh], replaced: [], removed: [], unreadable: [] };
      await ingestTouchedPaths(root, changes);
      assert.deepEqual(advancedQueryPage(root, q).entries, [fresh, files[1]]);
      assert.deepEqual(queryFiles(root, 'review').map((row) => row.path).sort(), ['a.txt', 'b.txt']);
      await ingestTouchedPaths(root, { ...changes, entries: [{ ...fresh, tags: [], tagsUnreadable: true }] });
      assert.deepEqual(advancedQueryPage(root, q).entries, files, 'retained tags cannot authorize a write');
      await ingestFiles(root, [fresh, { ...files[1], identity: 'f'.repeat(64) }]);
      assert.deepEqual(advancedQueryPage(root, q).entries.map((row) => row.identity), [fresh.identity, 'f'.repeat(64)]);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('requires a new tag snapshot for ambiguous older rows even with an identity', async () => {
    const root = await tmpRoot();
    const file = entry({ path: 'city.txt', tags: ['New York'], identity: 'c'.repeat(64) });
    try {
      await ingestFiles(root, [file]);
      closeDb(root);
      const old = new Database(path.join(root, META_DIR, 'index.db'));
      try {
        old.exec('ALTER TABLE files DROP COLUMN tag_list');
      } finally {
        old.close();
      }
      const page = () => advancedQueryPage(root, emptyQ()).entries[0];
      assert.equal(page().identity, undefined);
      assert.deepEqual(collectionCandidates(root, [file.path]), [file.path]);
      const report = { entries: [file], removed: [], unreadable: [], conflicts: [] };
      assert.equal(ingestCollectionPaths(root, report).count, 1);
      assert.deepEqual(page(), file);
      assert.deepEqual(collectionCandidates(root, [file.path]), []);
      assert.equal(ingestCollectionPaths(root, report).count, 0);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('builds a first index without relying on thumbnails and never recreates a missing location', async () => {
    const root = await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()), 'whale-fresh-index-'));
    const missing = path.join(root, 'offline');
    try {
      assert.equal(indexStatus(root).exists, false);
      assert.deepEqual(await fsp.readdir(root), []);
      await ingestFiles(root, [entry({ path: 'alpha.png' })]);
      assert.equal(indexStatus(root).count, 1);
      assert.equal(advancedQueryPage(root, { ...emptyQ(), text: 'alpha' }).entries[0].path, 'alpha.png');
      await assert.rejects(ingestFiles(missing, []), /ENOENT/);
      await assert.rejects(fsp.stat(missing), /ENOENT/);
    } finally {
      closeDb(root);
      closeDb(missing);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('ingests and fuzzy-queries by filename substring', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a/report-final.pdf', name: 'report-final.pdf', ext: 'pdf' }),
        entry({ path: 'b/photo.jpg', name: 'photo.jpg', ext: 'jpg' }),
      ]);
      const hits = queryFiles(root, 'report');
      assert.equal(hits.length, 1);
      assert.equal(hits[0].name, 'report-final.pdf');
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('matches the words of a multi-word query in any order, across separators and columns', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a/quarterly-report-2024.pdf', name: 'quarterly-report-2024.pdf', ext: 'pdf' }),
        entry({ path: 'b/2024 quarterly report.docx', name: '2024 quarterly report.docx', ext: 'docx' }),
        entry({ path: 'c/report.docx', name: 'report.docx', ext: 'docx' }),
        entry({ path: 'd/summary.txt', name: 'summary.txt', ext: 'txt', tags: ['finance'] }),
      ]);
      const names = (q: string) => queryFiles(root, q).map((hit) => hit.name).sort();

      // As one trigram phrase these found only the name holding the exact run
      // of characters: the first query missed the hyphenated file, the second
      // found nothing.
      assert.deepEqual(names('quarterly report'), [
        '2024 quarterly report.docx',
        'quarterly-report-2024.pdf',
      ]);
      assert.deepEqual(names('report 2024'), [
        '2024 quarterly report.docx',
        'quarterly-report-2024.pdf',
      ]);
      // Every word must appear; a name with one of them is not a hit.
      assert.deepEqual(names('report summary'), []);
      // One word in the name, the other in the tags.
      assert.deepEqual(names('summary finance'), ['summary.txt']);
      //   and the advanced search takes the same path for its text field.
      const advanced = advancedQuery(root, { ...emptyQ(), text: 'report 2024' });
      assert.equal(advanced.length, 2);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('keeps a single phrase for multi-word queries a trigram cannot split into words', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a/my photo.jpg', name: 'my photo.jpg', ext: 'jpg' }),
        entry({ path: 'b/photo-of-my-dog.jpg', name: 'photo-of-my-dog.jpg', ext: 'jpg' }),
        entry({ path: 'c/季度 报告.docx', name: '季度 报告.docx', ext: 'docx' }),
        entry({ path: 'd/报告.docx', name: '报告.docx', ext: 'docx' }),
      ]);
      const names = (q: string) => queryFiles(root, q).map((hit) => hit.name).sort();
      // `my` is two characters: it has no trigram, so the words are not split.
      assert.deepEqual(names('my photo'), ['my photo.jpg']);
      assert.deepEqual(names('photo my'), []);
      // A 2-character CJK word likewise; the contiguous run still matches.
      assert.deepEqual(names('季度 报告'), ['季度 报告.docx']);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('indexes (is_dir DESC, name) so the ordered searches never re-sort', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'dir', name: 'dir', isDir: true }),
        entry({ path: 'a.txt', name: 'a.txt', ext: 'txt' }),
      ]);
      const db = new Database(path.join(root, META_DIR, 'index.db'), {
        readonly: true,
        fileMustExist: true,
      });
      try {
        const indexes = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'files'")
          .all() as { name: string }[];
        assert.ok(
          indexes.some((row) => row.name === 'files_dir_name'),
          'the ordering index must exist, or every search re-sorts the whole table'
        );
        const plan = db
          .prepare('EXPLAIN QUERY PLAN SELECT * FROM files ORDER BY is_dir DESC, name LIMIT 300')
          .all() as { detail: string }[];
        const details = plan.map((row) => row.detail).join(' | ');
        assert.ok(plan.length > 0, 'EXPLAIN QUERY PLAN must return a plan');
        assert.ok(
          details.includes('files_dir_name'),
          `the ordered search must walk files_dir_name: ${details}`
        );
        assert.ok(!details.includes('TEMP B-TREE'), `the ordered search must not sort: ${details}`);
      } finally {
        db.close();
      }
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('scopes filename, advanced and both fulltext matchers to a directory subtree', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const rows = [
        entry({ path: 'project', name: 'project', isDir: true, tags: ['needle', 'xy'] }),
        entry({ path: 'project/inside.md', tags: ['needle', 'xy'] }),
        entry({ path: 'project/nested/deep.md', tags: ['needle', 'xy'] }),
        entry({ path: 'project-old/outside.md', tags: ['needle', 'xy'] }),
        entry({ path: 'other/inside.md', tags: ['needle', 'xy'] }),
      ];
      await ingestFiles(root, rows);
      await insertFulltext(
        root,
        rows.filter((row) => !row.isDir).map((row, index) => ({
          path: row.path,
          name: row.name,
          mtime: index,
          size: index,
          content: 'shared needle 目标关键词',
        }))
      );

      assert.deepEqual(
        queryFiles(root, 'needle', 'project').map((hit) => hit.path).sort(),
        ['project', 'project/inside.md', 'project/nested/deep.md']
      );
      // The short-query LIKE branch and Windows-style separators use the same scope.
      assert.deepEqual(
        queryFiles(root, 'x', 'project\\nested\\').map((hit) => hit.path),
        ['project/nested/deep.md']
      );
      assert.deepEqual(
        advancedQuery(root, emptyQ(), 'project').map((hit) => hit.path).sort(),
        ['project', 'project/inside.md', 'project/nested/deep.md'],
        'the directory row itself is included, but project-old and other are not'
      );
      assert.deepEqual(
        advancedQuery(root, { ...emptyQ(), text: 'needle' }, 'project/nested').map((hit) => hit.path),
        ['project/nested/deep.md']
      );
      assert.deepEqual(
        queryFulltext(root, 'needle', 'project').map((hit) => hit.name).sort(),
        ['deep.md', 'inside.md']
      );
      assert.deepEqual(
        queryFulltext(root, '目标关键词', 'project/nested').map((hit) => hit.name),
        ['deep.md'],
        'the CJK substring fallback is scoped too'
      );
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('rejects absolute paths and traversal in pathPrefix even for short-circuit queries', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      for (const prefix of ['/absolute', 'C:\\absolute', '../outside', 'a/./b', 'a/../b', 'a\0b']) {
        assert.throws(() => queryFiles(root, 'needle', prefix), /pathPrefix/);
        assert.throws(() => queryFiles(root, ' ', prefix), /pathPrefix/);
        assert.throws(() => queryFulltext(root, 'x', prefix), /pathPrefix/);
        assert.throws(() => advancedQuery(root, emptyQ(), prefix), /pathPrefix/);
        assert.throws(() => advancedQueryPage(root, emptyQ(), prefix), /pathPrefix/);
      }
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('applies pathPrefix before filename, advanced and fulltext result limits', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const outside = Array.from({ length: 301 }, (_, index) =>
        entry({
          path: `outside/${String(index).padStart(3, '0')}-needle.md`,
          tags: ['needle'],
        })
      );
      await ingestFiles(root, [
        ...outside,
        entry({ path: 'target/zz-needle-target-with-a-deliberately-much-longer-name.md', tags: ['needle'] }),
      ]);
      assert.equal(
        queryFiles(root, 'needle').some((hit) => hit.path === 'target/zz-needle-target-with-a-deliberately-much-longer-name.md'),
        false,
        'the unscoped fixture must exhaust the filename limit before reaching the target'
      );
      assert.equal(
        advancedQuery(root, { ...emptyQ(), text: 'needle' }).some(
          (hit) => hit.path === 'target/zz-needle-target-with-a-deliberately-much-longer-name.md'
        ),
        false,
        'the unscoped fixture must exhaust the advanced limit before reaching the target'
      );
      assert.deepEqual(
        queryFiles(root, 'needle', 'target').map((hit) => hit.path),
        ['target/zz-needle-target-with-a-deliberately-much-longer-name.md']
      );
      assert.deepEqual(
        advancedQuery(root, { ...emptyQ(), text: 'needle' }, 'target').map((hit) => hit.path),
        ['target/zz-needle-target-with-a-deliberately-much-longer-name.md']
      );

      const textRows = (prefix: string, count: number, content: string) =>
        Array.from({ length: count }, (_, index) => ({
          path: `${prefix}/${String(index).padStart(3, '0')}.md`,
          name: `${index}.md`,
          mtime: index,
          size: index,
          content,
        }));
      await insertFulltext(root, [
        ...textRows('ranked-outside', 101, 'shared needle'),
        { path: 'target/ranked-target-with-a-deliberately-much-longer-name.md', name: 'ranked-target-with-a-deliberately-much-longer-name.md', mtime: 1, size: 1, content: 'shared needle' },
        ...textRows('cjk-outside', 101, '包含目标关键词'),
        { path: 'target/cjk.md', name: 'cjk.md', mtime: 1, size: 1, content: '包含目标关键词' },
      ]);
      assert.equal(
        queryFulltext(root, 'needle').some((hit) => hit.name === 'ranked-target-with-a-deliberately-much-longer-name.md'),
        false,
        'the unscoped fixture must exhaust the ranked fulltext limit before reaching the target'
      );
      assert.equal(
        queryFulltext(root, '目标关键词').some((hit) => hit.name === 'cjk.md'),
        false,
        'the unscoped fixture must exhaust the CJK fulltext limit before reaching the target'
      );
      assert.deepEqual(
        queryFulltext(root, 'needle', 'target').map((hit) => hit.name),
        ['ranked-target-with-a-deliberately-much-longer-name.md']
      );
      assert.deepEqual(
        queryFulltext(root, '目标关键词', 'target').map((hit) => hit.name),
        ['cjk.md']
      );
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
  it('drops entries for deleted files on re-ingest', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'keep.txt', name: 'keep.txt' }),
        entry({ path: 'gone.txt', name: 'gone.txt' }),
      ]);
      await ingestFiles(root, [entry({ path: 'keep.txt', name: 'keep.txt' })]);
      assert.equal(queryFiles(root, 'gone').length, 0);
      assert.equal(queryFiles(root, 'keep').length, 1);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('keeps the stored tags when the walk could not read the sidecar (docs/04 §2)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a/note.txt', name: 'note.txt', tags: ['keep-me', 'other'] }),
      ]);
      assert.equal(queryFiles(root, 'keep-me').length, 1);

      // The next walk hit a sidecar read failure: only filename-derived tags.
      await ingestFiles(root, [
        entry({ path: 'a/note.txt', name: 'note.txt', tags: [], tagsUnreadable: true }),
      ]);
      assert.equal(queryFiles(root, 'keep-me').length, 1, 'stored tags survive');
      assert.match(filesPrior(root).get('a/note.txt') ?? '', /keep-me/);

      // A successful read is authoritative again: clearing tags clears them.
      await ingestFiles(root, [entry({ path: 'a/note.txt', name: 'note.txt', tags: [] })]);
      assert.equal(queryFiles(root, 'keep-me').length, 0);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('closeDb drops the cached handle; double-close is a no-op and the next query reopens (docs/04 §10)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [entry({ path: 'x.txt', name: 'x.txt' })]);
      assert.equal(queryFiles(root, 'x.txt').length, 1);
      closeDb(root);
      closeDb(root); // already closed — no-op, must not throw
      // The handle cache is cold again, but the on-disk db persists: the
      // next query lazily reopens and still sees the ingested rows.
      assert.equal(queryFiles(root, 'x.txt').length, 1);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('ingestFiles reports monotonic progress across delete + upsert batches (docs/04 §10)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      // Seed a row that the second run deletes (not walked anymore).
      await ingestFiles(root, [entry({ path: 'gone.txt', name: 'gone.txt' })]);
      const calls: Array<[number, number]> = [];
      await ingestFiles(
        root,
        [entry({ path: 'keep.txt', name: 'keep.txt' })],
        (done, total) => calls.push([done, total])
      );
      // total = removed(1: gone.txt) + changed(1: keep.txt) = 2.
      assert.ok(calls.length >= 1);
      assert.deepEqual(calls[calls.length - 1], [2, 2]);
      for (const [, total] of calls) assert.equal(total, 2);
      for (let i = 1; i < calls.length; i++) {
        assert.ok(calls[i][0] >= calls[i - 1][0], 'monotonic');
      }
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('keeps stored rows for a subtree the walk could not read (incomplete ingest)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'seen.txt', name: 'seen.txt' }),
        entry({ path: 'locked/inside.txt', name: 'inside.txt' }),
      ]);
      assert.equal(indexStatus(root).count, 2);

      // The second walk hit EACCES on `locked/`, so that subtree is missing
      // from `entries` — the ingester must not treat it as a deletion.
      await ingestFiles(
        root,
        [entry({ path: 'seen.txt', name: 'seen.txt' })],
        undefined,
        { complete: false }
      );

      assert.equal(
        queryFiles(root, 'inside').length,
        1,
        'rows under an unreadable subtree survive'
      );
      assert.equal(indexStatus(root).count, 2, 'cached count matches the table');
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('deletes rows outside the unreadable subtree while keeping that subtree (partial ingest)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'keep.txt', name: 'keep.txt' }),
        entry({ path: 'locked/inside.txt', name: 'inside.txt' }),
        entry({ path: 'gone.txt', name: 'gone.txt' }),
      ]);

      // Walk hit EACCES on `locked/` only: the walker reports it as an
      // ABSOLUTE path while the index stores root-relative ones.
      await ingestFiles(
        root,
        [entry({ path: 'keep.txt', name: 'keep.txt' })],
        undefined,
        { complete: false, unreadable: [path.join(root, 'locked')] }
      );

      assert.equal(
        queryFiles(root, 'inside').length,
        1,
        'rows under the unreadable subtree survive'
      );
      assert.equal(
        queryFiles(root, 'gone').length,
        0,
        'an unreadable sibling directory no longer freezes the delete pass'
      );
      assert.equal(indexStatus(root).count, 2, 'cached count matches the table');
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('filesPriorForPaths reads only touched rows and chunks large bursts', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const entries = Array.from({ length: 920 }, (_, i) =>
        entry({
          path: `docs/${String(i).padStart(4, '0')}.txt`,
          mtime: i,
          size: i + 1,
          tags: [`tag-${i}`],
        })
      );
      await ingestFiles(root, entries);
      const touched = entries.slice(0, 901).map((e) => e.path);
      const prior = filesPriorForPaths(root, [touched[0], ...touched, 'missing.txt']);

      assert.equal(prior.size, 901, 'duplicates and missing paths add no rows');
      assert.equal(prior.get(touched[0]), '0|1|tag-0');
      assert.equal(prior.get(touched[900]), '900|901|tag-900');
      assert.equal(prior.has(entries[901].path), false, 'untouched rows are not materialised');
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('preserves unreadable tags and removes only stale rows in the exact refreshed subtree', async () => {
    const root = await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()), 'whale-subtree-'));
    try {
      const original = entry({ path: 'Red/a', tags: ['approved'], identity: 'a'.repeat(64) });
      await ingestFiles(root, [original, entry({ path: 'Red/old' }), entry({ path: 'red/kept' })]);
      await ingestTouchedPaths(root, {
        entries: [{ ...original, tags: [], tagsUnreadable: true }],
        replaced: ['Red', 'Red/old'], removed: [], unreadable: [],
      });
      const rows = advancedQueryPage(root, emptyQ()).entries;
      assert.deepEqual(rows.map((row) => row.path), ['Red/a', 'red/kept']);
      assert.deepEqual(rows[0].tags, ['approved']);
      assert.equal(rows[0].identity, undefined);
      await ingestTouchedPaths(root, { entries: [], replaced: [], removed: ['Red'], unreadable: [] });
      assert.deepEqual(advancedQuery(root, emptyQ()).map((e) => e.path), ['red/kept']);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('round-trips exact multi-word tags across search, updates and tag-only signature changes', async () => {
    const root = await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()), 'whale-tags-'));
    try {
      const a = entry({ path: 'a.txt', tags: ['New York'], identity: '1'.repeat(64) });
      const b = entry({ path: 'b.txt', tags: ['New', 'York'] });
      await ingestFiles(root, [a, b]);
      const match = (tag: string) => advancedQuery(root, { ...emptyQ(), tags: [tag] }).map((e) => e.path);
      assert.deepEqual(match('new'), ['b.txt']);
      assert.deepEqual(match('New York'), ['a.txt']);
      assert.deepEqual(advancedQuery(root, { ...emptyQ(), excludeTags: ['New'] }).map((e) => e.path), ['a.txt']);
      assert.deepEqual(advancedQueryPage(root, emptyQ()).entries[0].tags, ['New York']);
      assert.deepEqual(queryFiles(root, 'a.txt')[0].tags, ['New York']);
      assert.ok(distinctTags(root).includes('New York'));
      await ingestFiles(root, [{ ...a, tags: b.tags }, b]);
      assert.deepEqual(match('New York'), []);
      assert.deepEqual(match('New'), ['a.txt', 'b.txt']);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('ingestTouchedPaths applies one change burst without a full walk', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'docs', name: 'docs', isDir: true }),
        entry({ path: 'docs/old.txt', name: 'old.txt', tags: ['stale'] }),
        entry({ path: 'docs/report-final.md', name: 'report-final.md' }),
        entry({ path: 'keep.txt', name: 'keep.txt' }),
      ]);

      // One watcher burst: `report-final.md` was edited (size + tags),
      // `old.txt` was deleted, and a new directory `src` appeared with a file.
      await ingestTouchedPaths(root, {
        entries: [
          entry({ path: 'src', name: 'src', isDir: true }),
          entry({ path: 'src/main.ts', name: 'main.ts', ext: 'ts' }),
          entry({ path: 'docs/report-final.md', name: 'report-final.md', size: 42, tags: ['fresh'] }),
        ],
        replaced: ['src'],
        removed: ['docs/old.txt'],
        unreadable: [],
      });

      assert.deepEqual(advancedQuery(root, emptyQ()).map((hit) => hit.path).sort(), [
        'docs',
        'docs/report-final.md',
        'keep.txt',
        'src',
        'src/main.ts',
      ]);
      assert.deepEqual(queryFiles(root, 'report-final')[0].tags, ['fresh']);
      assert.equal(queryFiles(root, 'old').length, 0, 'the deleted row is gone from FTS too');
      assert.equal(queryFiles(root, 'main').length, 1, 'the new row is searchable');
      assert.equal(indexStatus(root).count, 5, 'the cached count is recounted after a touch');
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('a removed directory takes its whole subtree, and only that subtree', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'docs', name: 'docs', isDir: true }),
        entry({ path: 'docs/a/b.txt', name: 'b.txt' }),
        entry({ path: 'docs-old/keep.txt', name: 'keep.txt' }),
        entry({ path: 'keep.txt', name: 'keep.txt' }),
      ]);

      await ingestTouchedPaths(root, { entries: [], replaced: [], removed: ['docs'], unreadable: [] });

      assert.deepEqual(advancedQuery(root, emptyQ()).map((hit) => hit.path).sort(), [
        'docs-old/keep.txt',
        'keep.txt',
      ]);
      assert.equal(indexStatus(root).count, 2);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('ingestTouchedPaths keeps the rows under a path the burst could not read', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'keep.txt', name: 'keep.txt' }),
        entry({ path: 'locked/inside.txt', name: 'inside.txt', tags: ['old'] }),
        entry({ path: 'gone.txt', name: 'gone.txt' }),
      ]);

      // `locked/` itself failed with EACCES (reported unreadable), and a
      // sibling vanished — the same partial picture an incomplete walk gives.
      await ingestTouchedPaths(root, {
        entries: [],
        replaced: [],
        removed: ['gone.txt'],
        unreadable: [path.join(root, 'locked')],
      });

      assert.equal(queryFiles(root, 'inside').length, 1, 'rows under an unreadable path survive');
      assert.equal(queryFiles(root, 'gone').length, 0, 'an unreadable sibling no longer freezes deletes');
      assert.equal(indexStatus(root).count, 2, 'the cached count matches the table');
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('a touched directory that was only partly readable keeps the part it could not read', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'pkg', name: 'pkg', isDir: true }),
        entry({ path: 'pkg/a.txt', name: 'a.txt', tags: ['before'] }),
        entry({ path: 'pkg/locked/b.txt', name: 'b.txt', tags: ['old'] }),
      ]);

      // `pkg` was listed again (so its prefix is "replaced") but `pkg/locked`
      // was not readable: its stored row must not be treated as deleted.
      await ingestTouchedPaths(root, {
        entries: [
          entry({ path: 'pkg', name: 'pkg', isDir: true }),
          entry({ path: 'pkg/a.txt', name: 'a.txt', tags: ['after'] }),
        ],
        replaced: ['pkg'],
        removed: [],
        unreadable: [path.join(root, 'pkg', 'locked')],
      });

      assert.deepEqual(advancedQuery(root, emptyQ()).map((hit) => hit.path).sort(), [
        'pkg',
        'pkg/a.txt',
        'pkg/locked/b.txt',
      ]);
      assert.deepEqual(queryFiles(root, 'a.txt')[0].tags, ['after']);
      assert.equal(indexStatus(root).count, 3);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('escapes LIKE wildcards on the short-term (<3 chars) query path', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'plain.txt', name: 'plain.txt' }),
        entry({ path: 'a%b.txt', name: 'a%b.txt' }),
        entry({ path: 'a_b.txt', name: 'a_b.txt' }),
      ]);
      // Without escapeLike, `%`/`_` were wildcards and matched every row.
      assert.deepEqual(
        queryFiles(root, '%').map((e) => e.name),
        ['a%b.txt']
      );
      assert.deepEqual(
        queryFiles(root, '_').map((e) => e.name),
        ['a_b.txt']
      );
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('ingestFiles is incremental: unchanged rows skipped, tag-only changes re-indexed (P0-1)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a.txt', name: 'a.txt', mtime: 100, size: 10, tags: ['x'] }),
        entry({ path: 'b.txt', name: 'b.txt', mtime: 200, size: 20, tags: ['y'] }),
      ]);

      // filesPrior exposes the signature used to decide skips: `${mtime}|${size}|${tags}`.
      const prior = filesPrior(root);
      assert.equal(prior.size, 2);
      assert.equal(prior.get('a.txt'), '100|10|x');
      assert.equal(prior.get('b.txt'), '200|20|y');

      // Re-ingest IDENTICAL entries — a no-op re-index. Rows must stay queryable
      // (FTS intact); this is the regression guard for the incremental skip.
      await ingestFiles(root, [
        entry({ path: 'a.txt', name: 'a.txt', mtime: 100, size: 10, tags: ['x'] }),
        entry({ path: 'b.txt', name: 'b.txt', mtime: 200, size: 20, tags: ['y'] }),
      ]);
      assert.equal(queryFiles(root, 'a.txt').length, 1);
      assert.equal(queryFiles(root, 'b.txt').length, 1);
      assert.equal(distinctTags(root).length, 2);

      // b's TAGS change with NO mtime bump (a sidecar edit). tags is in the
      // signature, so b must be re-upserted and the new tag become searchable —
      // the key correctness reason tags can't be left out of the signature.
      await ingestFiles(root, [
        entry({ path: 'a.txt', name: 'a.txt', mtime: 100, size: 10, tags: ['x'] }),
        entry({ path: 'b.txt', name: 'b.txt', mtime: 200, size: 20, tags: ['y', 'z'] }),
      ]);
      assert.equal(
        advancedQuery(root, { ...emptyQ(), tags: ['z'] }).length,
        1
      );
      assert.deepEqual(distinctTags(root).sort(), ['x', 'y', 'z']);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('advancedQueryPage reports overflow only beyond 300 filtered matches', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const files = Array.from({ length: 315 }, (_, i) =>
        entry({ path: `review-${String(i + 1).padStart(3, '0')}.txt`, size: i + 1 })
      );
      await ingestFiles(root, [...files].reverse());
      for (const count of [0, 299, 300, 301, 315]) {
        const q = { ...emptyQ(), text: 'review', sizeMaxBytes: count };
        const page = advancedQueryPage(root, q);
        assert.equal(page.indexChanged, false);
        assert.equal(page.hasMore, count > 300, `${count} matching files`);
        assert.equal(page.nextCursor !== null, count > 300);
        assert.deepEqual(
          page.entries.map((file) => file.path),
          files.slice(0, Math.min(count, 300)).map((file) => file.path)
        );
        assert.deepEqual(page.entries, advancedQuery(root, q));
        if (page.nextCursor) {
          const last = advancedQueryPage(root, q, '', page.nextCursor);
          assert.equal(last.indexChanged, false);
          assert.equal(last.hasMore, false);
          assert.equal(last.nextCursor, null);
          assert.deepEqual(last.entries.map((file) => file.path), files.slice(300, count).map((file) => file.path));
        }
      }
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('advancedQueryPage applies scope and tag filters before the directory/name/rowid cutoff', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const files = Array.from({ length: 300 }, (_, i) =>
        entry({ path: `project/${300 - i}/same.txt`, tags: ['review'] })
      );
      const folder = entry({ path: 'project/z', isDir: true, tags: ['review'] });
      await ingestFiles(root, [
        entry({ path: 'project-old/a.txt', tags: ['review'] }),
        entry({ path: 'project/b.txt', tags: ['review', 'blocked'] }),
        ...files,
        folder,
      ]);
      const q = { ...emptyQ(), tags: ['review'], excludeTags: ['blocked'] };
      const page = advancedQueryPage(root, q, 'project');
      assert.deepEqual(_lastTagDriveForTest(), ['review']);
      assert.equal(page.hasMore, true);
      assert.deepEqual(
        page.entries.map((file) => file.path),
        [folder, ...files.slice(0, 299)].map((file) => file.path)
      );
      const filesOnly = advancedQueryPage(root, { ...q, type: 'files' }, 'project');
      assert.equal(filesOnly.hasMore, false);
      assert.deepEqual(filesOnly.entries.map((file) => file.path), files.map((file) => file.path));
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('advancedQueryPage walks same-name ties across folder and file pages without gaps or duplicates', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const group = (name: string, isDir: boolean) => Array.from({ length: 301 }, (_, i) =>
        entry({ path: `project/${301 - i}/${name}`, isDir, tags: ['review'] })
      );
      const folders = group('z', true);
      const files = group('a.txt', false);
      const last = entry({ path: 'project/zzz.txt', tags: ['review'] });
      const expected = [...folders, ...files, last];
      for (const file of expected.slice(600)) file.tags.push('extra');
      await ingestFiles(root, [
        last, ...files, ...folders,
        entry({ path: 'project-old/a.txt', tags: ['review'] }),
        entry({ path: 'project/b.txt', tags: ['review', 'blocked'] }),
      ]);
      for (const count of [600, 603]) {
        const excludeTags = count === 600 ? ['blocked', 'extra'] : ['blocked'];
        const query = { ...emptyQ(), tags: ['review'], excludeTags };
        let cursor: AdvancedSearchCursor | undefined;
        const paths: string[] = [];
        for (let offset = 0; offset < count; offset += 300) {
          const page = advancedQueryPage(root, query, 'project', cursor);
          assert.equal(page.indexChanged, false);
          assert.equal(page.entries.length, Math.min(300, count - offset));
          assert.equal(page.hasMore, offset + 300 < count);
          assert.equal(page.nextCursor !== null, page.hasMore);
          assert.deepEqual(_lastTagDriveForTest(), ['review']);
          paths.push(...page.entries.map((file) => file.path));
          cursor = page.nextCursor ?? undefined;
        }
        assert.deepEqual(paths, expected.slice(0, count).map((file) => file.path));
      }
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('orders all matches before paging for every collection sort, including ties across pages', async () => {
    const root = await tmpRoot();
    try {
      const files = Array.from({ length: 940 }, (_, i) => {
        const isDir = i >= 637;
        const n = isDir || i < 320 ? 0 : i;
        const ext = isDir ? '' : ['png', 'jpg', 'txt', ''][n % 4];
        const name = ['same', 'alpha', 'écho', '图片', 'Ωmega'][n % 5] + (ext ? '.' + ext : '');
        return entry({
          path: `project/${940 - i}/${name}`, isDir, ext, size: (n % 9) * 2 ** 32,
          mtime: 1700000000000 + (n % 11), tags: ['review'],
        });
      });
      await ingestFiles(root, [
        entry({ path: 'project-old/first', tags: ['review'] }),
        entry({ path: 'project/blocked', tags: ['review', 'hidden'] }),
        ...files,
      ]);

      // JS stable sort retains the original insert order for equal keys,
      // even though the tag index visits these paths in a different order.
      const cmp = (a: string | number, b: string | number) => a < b ? -1 : a > b ? 1 : 0;
      const columns = { name: 'name', extension: 'ext', size: 'size', modified: 'mtime' } as const;
      for (const key of ['name', 'extension', 'size', 'modified'] as const) {
        for (const dir of ['asc', 'desc'] as const) {
          const col = columns[key];
          const expected = [...files].sort((a, b) =>
            Number(b.isDir) - Number(a.isDir) ||
            cmp(a[col], b[col]) * (dir === 'asc' ? 1 : -1) ||
            cmp(a.name, b.name)
          );
          for (const tags of [[], ['review']]) {
            const q = { ...emptyQ(), tags, excludeTags: ['hidden'] };
            let cursor: AdvancedSearchCursor | undefined;
            for (let offset = 0; offset < expected.length; offset += 300) {
              const page = advancedQueryPage(root, q, 'project', cursor, { key, dir });
              assert.equal(page.indexChanged, false);
              assert.equal(page.hasMore, offset + 300 < expected.length);
              assert.equal(page.nextCursor !== null, page.hasMore);
              assert.deepEqual(_lastTagDriveForTest(), tags.length ? tags : null);
              assert.deepEqual(
                page.entries.map((file) => file.path),
                expected.slice(offset, offset + 300).map((file) => file.path),
                `${key} ${dir}, offset ${offset}, tags ${tags.join(',')}`
              );
              cursor = page.nextCursor ?? undefined;
            }
          }
        }
      }
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('invalidates cursors when the sort changes or an updated value moves to another page', async () => {
    const root = await tmpRoot();
    try {
      const files = Array.from({ length: 315 }, (_, i) =>
        entry({ path: `project/${i}/match.txt`, size: i, mtime: i })
      );
      await ingestFiles(root, files);
      const q = { ...emptyQ(), text: 'match' };
      const sort = { key: 'size', dir: 'desc' } as const;
      const start = () => advancedQueryPage(root, q, '', undefined, sort);
      const { entries, nextCursor } = start();
      assert.equal(entries[0].path, files[314].path);
      assert.ok(nextCursor);
      assert.deepEqual(advancedQueryPage(root, q, '', nextCursor), stalePage);
      assert.deepEqual(advancedQueryPage(root, q, '', nextCursor, { ...sort, dir: 'asc' }), stalePage);
      assert.deepEqual(advancedQueryPage(root, q, '', nextCursor, { ...sort, key: 'modified' }), stalePage);
      const last = advancedQueryPage(root, q, '', nextCursor, { dir: 'desc', key: 'size' });
      assert.deepEqual(last.entries.map((e) => e.size), Array.from({ length: 15 }, (_, i) => 14 - i));
      const original = firstCursor(root, q);
      assert.equal(advancedQueryPage(root, q, '', original, { key: 'name', dir: 'asc' }).entries.length, 15);
      await ingestTouchedPaths(root, {
        entries: [{ ...files[0], size: 999 }], removed: [], replaced: [], unreadable: [],
      });
      assert.deepEqual(advancedQueryPage(root, q, '', nextCursor, sort), stalePage);
      assert.equal(start().entries[0].path, files[0].path);
      for (const invalid of [null, { key: 'path', dir: 'asc' }, { key: 'size', dir: 'DESC' }]) {
        assert.throws(() => advancedQueryPage(root, q, '', undefined, invalid as AdvancedSearchSort), /invalid advanced search sort/);
      }
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('advancedQueryPage binds cursors to the query, scope, anchor and open location', async () => {
    const root = await tmpRoot();
    const other = await tmpRoot();
    try {
      const files = Array.from({ length: 301 }, (_, i) => entry({ path: `project/${i}.txt` }));
      for (const dir of [root, other]) {
        await setup(dir);
        await ingestFiles(dir, files);
      }
      const q = emptyQ();
      const cursor = firstCursor(root, q, 'project');
      assert.match(cursor.version, /^[a-f0-9]{64}$/);
      const { type, ...rest } = q;
      const resumed = advancedQueryPage(root, { type, ...rest }, 'project\\', cursor);
      assert.equal(resumed.entries.length, 1);
      assert.deepEqual(advancedQueryPage(root, { ...q, type: 'files' }, 'project', cursor), stalePage);
      assert.deepEqual(advancedQueryPage(root, q, '', cursor), stalePage);
      for (const rowid of [cursor.rowid - 1, 9999]) {
        assert.deepEqual(advancedQueryPage(root, q, 'project', { ...cursor, rowid }), stalePage);
      }
      assert.deepEqual(advancedQueryPage(other, q, 'project', cursor), stalePage);
      closeDb(root);
      assert.deepEqual(advancedQueryPage(root, q, 'project', cursor), stalePage);
    } finally {
      for (const dir of [root, other]) {
        closeDb(dir);
        await fsp.rm(dir, { recursive: true, force: true });
      }
    }
  });

  it('advancedQueryPage expires a cursor on each committed upsert and deletion batch', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const files = Array.from({ length: 2301 }, (_, i) => entry({ path: `${i}.txt` }));
      let cursor: AdvancedSearchCursor | undefined;
      let batches = 0;
      const afterCommit = () => {
        if (cursor) assert.deepEqual(advancedQueryPage(root, emptyQ(), '', cursor), stalePage);
        cursor = firstCursor(root);
        batches++;
      };
      await ingestFiles(root, files, afterCommit);
      assert.ok(batches > 1, 'multiple insertion batches');
      batches = 0;
      await ingestFiles(root, files.slice(0, 301), afterCommit);
      assert.ok(batches > 1, 'multiple deletion batches');
      assert.equal(advancedQueryPage(root, emptyQ(), '', cursor).entries.length, 1);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('advancedQueryPage detects watcher and external writes, ignoring unchanged walks and local metadata', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const files = Array.from({ length: 315 }, (_, i) => entry({ path: `${i}.txt` }));
      await ingestFiles(root, files);
      let cursor = firstCursor(root);
      const touch = { entries: [], removed: [], replaced: [], unreadable: [] };
      await ingestFiles(root, files);
      await ingestTouchedPaths(root, { ...touch, entries: [files[0]], removed: ['missing'] });
      markExifProcessed(root, { path: '0.txt', status: 'none', lat: null, lng: null, triedAt: 1 });
      markFulltextInitialized(root);
      assert.equal(advancedQueryPage(root, emptyQ(), '', cursor).entries.length, 15);

      await ingestTouchedPaths(root, { ...touch, entries: [{ ...files[0], tags: ['added'] }] });
      assert.deepEqual(advancedQueryPage(root, emptyQ(), '', cursor), stalePage);
      cursor = firstCursor(root);
      await ingestTouchedPaths(root, { ...touch, removed: ['0.txt'] });
      assert.deepEqual(advancedQueryPage(root, emptyQ(), '', cursor), stalePage);

      cursor = firstCursor(root);
      const writer = new Database(path.join(root, META_DIR, 'index.db'));
      try {
        writer.prepare('UPDATE files SET size = size + 1 WHERE path = ?').run('1.txt');
      } finally {
        writer.close();
      }
      assert.deepEqual(advancedQueryPage(root, emptyQ(), '', cursor), stalePage);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('advancedQuery filters by extension / size / tags', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a.pdf', name: 'a.pdf', ext: 'pdf', size: 500, tags: ['work'] }),
        entry({ path: 'b.jpg', name: 'b.jpg', ext: 'jpg', size: 5000, tags: ['photo'] }),
        entry({ path: 'c.pdf', name: 'c.pdf', ext: 'pdf', size: 50, tags: ['draft'] }),
      ]);
      assert.equal(advancedQuery(root, { ...emptyQ(), extensions: ['pdf'] }).length, 2);
      const big = advancedQuery(root, { ...emptyQ(), sizeMinBytes: 1000 });
      assert.equal(big.length, 1);
      assert.equal(big[0].name, 'b.jpg');
      const work = advancedQuery(root, { ...emptyQ(), tags: ['work'] });
      assert.equal(work.length, 1);
      assert.deepEqual(work[0].tags, ['work']);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('advancedQuery accepts 1–2 char text (LIKE fallback with ESCAPE)', async () => {
    // Regression: the <3-char branch used the SQL text `ESCAPE "\"`; better-sqlite3
    // is built with SQLITE_DQS=0, so the double-quoted token is an identifier and
    // EVERY short advanced search threw "no such column".
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a.pdf', name: 'a.pdf', ext: 'pdf', size: 500 }),
        entry({ path: 'ab.jpg', name: 'ab.jpg', ext: 'jpg', size: 5000 }),
        entry({ path: 'ba.txt', name: 'ba.txt', ext: 'txt', size: 5 }),
        entry({ path: '10_percent.md', name: '10_percent.md', ext: 'md', size: 5 }),
      ]);

      const one = advancedQuery(root, { ...emptyQ(), text: 'b' }).map((e) => e.name).sort();
      assert.deepEqual(one, ['ab.jpg', 'ba.txt']);
      assert.deepEqual(
        advancedQuery(root, { ...emptyQ(), text: ' 1 ' }).map((e) => e.name),
        ['10_percent.md'],
        'text is trimmed before the length check'
      );

      const two = advancedQuery(root, { ...emptyQ(), text: 'ab' }).map((e) => e.name);
      assert.deepEqual(two, ['ab.jpg']);

      // LIKE wildcards inside the text are literal (escapeLike), and so is the
      // ESCAPE character itself.
      assert.deepEqual(
        advancedQuery(root, { ...emptyQ(), text: '_' }).map((e) => e.name),
        ['10_percent.md']
      );

      // The short branch composes with the structured filters.
      assert.deepEqual(
        advancedQuery(root, { ...emptyQ(), text: 'b', extensions: ['jpg'] }).map((e) => e.name),
        ['ab.jpg']
      );
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('distinctTags returns the unique tag set, sorted', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a', name: 'a', tags: ['y', 'x'] }),
        entry({ path: 'b', name: 'b', tags: ['y', 'z'] }),
      ]);
      assert.deepEqual(distinctTags(root), ['x', 'y', 'z']);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('ingests and queries fulltext with a snippet', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await insertFulltext(root, [
        { path: 'notes.md', name: 'notes.md', mtime: 1, size: 1, content: 'the quick brown fox jumps' },
      ]);
      markFulltextInitialized(root);
      assert.ok(hasFulltext(root));
      const hits = queryFulltext(root, 'quick brown');
      assert.equal(hits.length, 1);
      assert.equal(hits[0].name, 'notes.md');
      assert.ok(hits[0].snippet.includes('quick'));
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('fulltext: CJK queries match inside a run (unicode61 cannot split CJK)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      // unicode61 treats each contiguous CJK run as ONE token, so a phrase
      // query for a part of a run could never match. The substring fallback
      // answers it and builds the same <mark> snippet markup as snippet().
      await insertFulltext(root, [
        {
          path: 'cn.md',
          name: 'cn.md',
          mtime: 1,
          size: 1,
          content: '你好，世界。这是一个 GBK 编码的测试文件，用于验证全文检索。',
        },
        { path: 'en.md', name: 'en.md', mtime: 2, size: 1, content: 'nothing to see here' },
      ]);
      const q = (text: string) => queryFulltext(root, text);
      const hit = q('全文检索');
      assert.equal(hit.length, 1);
      assert.equal(hit[0].name, 'cn.md');
      assert.ok(hit[0].snippet.includes('<mark>全文检索</mark>'), hit[0].snippet);
      assert.equal(q('测试文件').length, 1);
      // A whole run: found by the MATCH branch, still reported exactly once
      // even though the substring scan finds it too.
      assert.equal(q('用于验证全文检索').length, 1);
      assert.equal(q('GBK').length, 1);
      // Mixed script (spaces break unicode61 tokens, CJK runs do not).
      assert.equal(q('GBK 编码的测试').length, 1);
      assert.equal(q('看不见').length, 0);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('fulltext: a 2-character CJK query is a whole word, 1 character is refused', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await insertFulltext(root, [
        { path: 'a.md', name: 'a.md', mtime: 1, size: 1, content: '设计模式与代码重构' },
      ]);
      assert.equal(queryFulltext(root, '设计').length, 1);
      assert.equal(queryFulltext(root, '代码重构').length, 1);
      assert.equal(queryFulltext(root, '模').length, 0);
      // Latin queries keep the 3-character minimum.
      assert.equal(queryFulltext(root, 'de').length, 0);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('fulltext: the CJK fallback is case-insensitive for ASCII and escapes LIKE wildcards', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await insertFulltext(root, [
        { path: 'a.md', name: 'a.md', mtime: 1, size: 1, content: '设计 Design 模式 Patterns 中文版' },
        { path: 'b.md', name: 'b.md', mtime: 2, size: 1, content: 'axb 中文' },
      ]);
      const hit = queryFulltext(root, 'design 模式');
      assert.equal(hit.length, 1);
      assert.ok(hit[0].snippet.includes('<mark>Design 模式</mark>'), hit[0].snippet);
      // `_` and `%` are literal characters of the query, never wildcards.
      assert.equal(queryFulltext(root, 'a_b 中文').length, 0);
      assert.equal(queryFulltext(root, 'axb 中文').length, 1);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('fulltext: the fallback snippet is a window around the match, not the whole document', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const filler = '填充'.repeat(100); // 200 chars before the match
      await insertFulltext(root, [
        {
          path: 'long.md',
          name: 'long.md',
          mtime: 1,
          size: 1,
          content: `${filler}目标关键词\n\n${'尾巴'.repeat(100)}`,
        },
      ]);
      const [hit] = queryFulltext(root, '目标关键词');
      assert.ok(hit, 'expected a hit');
      assert.ok(hit.snippet.startsWith('…'), hit.snippet);
      assert.ok(hit.snippet.endsWith('…'), hit.snippet);
      assert.ok(hit.snippet.includes('<mark>目标关键词</mark>'), hit.snippet);
      assert.ok(!hit.snippet.includes('\n'), 'whitespace is collapsed');
      assert.ok(hit.snippet.length < 200, hit.snippet);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('markFulltextInitialized marks an empty index as built', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      // Built, but there is nothing textual in it — this used to look exactly
      // like "never built", so the watcher stopped rebuilding it for good.
      markFulltextInitialized(root);
      assert.equal(hasFulltext(root), true);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('hasFulltext reports false for a root with no index', async () => {
    const root = await tmpRoot();
    try {
      assert.equal(hasFulltext(root), false);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('incremental fulltext: insert / delete-by-path / prior-signature-only (unchanged rows survive)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      // Seed three rows through the production incremental path.
      await insertFulltext(root, [
        { path: 'a.md', name: 'a.md', mtime: 10, size: 11, content: 'alpha bravo' },
        { path: 'b.md', name: 'b.md', mtime: 20, size: 13, content: 'bravo charlie' },
        { path: 'c.md', name: 'c.md', mtime: 30, size: 12, content: 'charlie delta' },
      ]);

      // fulltextPrior returns the signature ONLY (no document bodies in memory).
      const prior = fulltextPrior(root);
      assert.equal(prior.size, 3);
      assert.deepEqual(prior.get('b.md'), { mtime: 20, size: 13 });
      assert.equal(prior.get('a.md')?.mtime, 10);
      assert.equal('content' in (prior.get('a.md') ?? {}), false);

      // insertFulltext adds WITHOUT wiping existing rows.
      await insertFulltext(root, [
        { path: 'd.md', name: 'd.md', mtime: 40, size: 10, content: 'delta echo' },
      ]);
      assert.equal(queryFulltext(root, 'bravo').length, 2); // a.md + b.md still there

      // deleteFulltextPaths removes only the named paths (missing is a no-op).
      await deleteFulltextPaths(root, ['b.md', 'missing.md']);
      assert.equal(queryFulltext(root, 'bravo').length, 1); // only a.md
      assert.equal(queryFulltext(root, 'charlie').length, 1); // c.md survived
      assert.equal(fulltextPrior(root).get('b.md'), undefined);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('insertFulltext replaces rather than duplicates a path (FTS5 has no unique constraint)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const rec = { path: 'dup.md', name: 'dup.md', mtime: 1, size: 7, content: 'one two' };
      await insertFulltext(root, [rec]);
      // The same path arriving again (a re-run that skipped its delete step)
      // must not leave two rows behind; both would match queries.
      await insertFulltext(root, [{ ...rec, mtime: 2, content: 'three four' }]);
      assert.equal(queryFulltext(root, 'three').length, 1);
      assert.equal(queryFulltext(root, 'one').length, 0);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('skips the delete only once when a fresh path occurs twice', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const rec = { path: 'dup.md', name: 'dup.md', mtime: 1, size: 7, content: 'earlier' };
      await insertFulltext(root, [
        rec, { ...rec, mtime: 2, size: 9, content: 'successor' },
      ], new Set([rec.path]));
      assert.equal(queryFulltext(root, 'earlier').length, 0);
      assert.equal(queryFulltext(root, 'successor').length, 1);
      assert.deepEqual(fulltextPrior(root).get(rec.path), { mtime: 2, size: 9 });
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('the size signature travels with its fulltext row and is absent for rows that predate it', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const rec = { path: 'sig.md', name: 'sig.md', mtime: 5, size: 100, content: 'one' };
      await insertFulltext(root, [rec]);
      assert.deepEqual(fulltextPrior(root).get('sig.md'), { mtime: 5, size: 100 });

      // Rewritten in place at the very same mtime: the signature follows.
      await insertFulltext(root, [{ ...rec, size: 120, content: 'one two' }]);
      assert.deepEqual(fulltextPrior(root).get('sig.md'), { mtime: 5, size: 120 });

      // Removed with its row — a leftover signature would vouch for the next
      // file that happens to get this path.
      await deleteFulltextPaths(root, ['sig.md']);
      assert.equal(fulltextPrior(root).get('sig.md'), undefined);

      // A row indexed before the signature table existed (no signature row):
      // still listed, with no size, so the rebuild trusts it on mtime alone.
      closeDb(root);
      const raw = new Database(path.join(root, '.whale', 'index.db'));
      try {
        raw
          .prepare(
            "INSERT INTO fulltext_fts(path, name, mtime, content) VALUES ('old.md', 'old.md', 1, 'legacy body')"
          )
          .run();
      } finally {
        raw.close();
      }
      assert.deepEqual(fulltextPrior(root).get('old.md'), { mtime: 1, size: null });
      assert.equal(queryFulltext(root, 'legacy').length, 1);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('indexStatus reports count and readiness', async () => {
    const root = await tmpRoot();
    try {
      assert.deepEqual(indexStatus(root), { count: 0, ready: false, exists: false });
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a', name: 'a' }),
        entry({ path: 'b', name: 'b' }),
      ]);
      assert.deepEqual(indexStatus(root), { count: 2, ready: true, exists: true });
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('indexStatus.exists survives an emptied index (incremental watcher gate)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [entry({ path: 'a', name: 'a' })]);
      assert.equal(indexStatus(root).ready, true);
      // Every file deleted: the index still EXISTS for this root. Gating the
      // watcher on `ready` used to read as "never built", so files added after
      // this point were never indexed again.
      await ingestFiles(root, []);
      assert.deepEqual(indexStatus(root), { count: 0, ready: false, exists: true });
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('refuses a `.whale` that is a link: nothing is written or read through it', async () => {
    const root = await tmpRoot();
    const outside = await tmpRoot();
    const linkKind = process.platform === 'win32' ? 'junction' : 'dir';
    try {
      await fsp.symlink(path.join(outside, '.whale'), path.join(root, '.whale'), linkKind);

      // No index on the far side: the status reads as "never indexed" and says
      // why, so the watcher stays quiet and the UI can explain it.
      const status = indexStatus(root);
      assert.equal(status.exists, false);
      assert.match(status.error ?? '', /symbolic link or junction/);
      assert.equal(hasFulltext(root), false);

      // Writes are refused before anything reaches the far side.
      await assert.rejects(
        ingestFiles(root, [entry({ path: 'a', name: 'a' })]),
        /symbolic link or junction/
      );
      assert.throws(() => markFulltextInitialized(root), /symbolic link or junction/);
      assert.deepEqual(await fsp.readdir(outside), []);

      // Somebody else's index behind the link is not this location's.
      await fsp.rm(path.join(root, '.whale'), { force: true });
      await setup(outside);
      await ingestFiles(outside, [entry({ path: 'secret.txt', name: 'secret.txt' })]);
      closeDb(outside);
      await fsp.symlink(path.join(outside, '.whale'), path.join(root, '.whale'), linkKind);

      assert.equal(indexStatus(root).exists, false);
      assert.match(indexStatus(root).error ?? '', /symbolic link or junction/);
      assert.throws(() => queryFiles(root, 'secret'), /symbolic link or junction/);
      // The foreign index was never opened: not even WAL side files appeared.
      assert.deepEqual((await fsp.readdir(path.join(outside, '.whale'))).sort(), ['index.db']);
      assert.equal(indexStatus(outside).count, 1);
    } finally {
      closeDb(root);
      closeDb(outside);
      await fsp.rm(path.join(root, '.whale'), { force: true }).catch(() => undefined);
      await fsp.rm(root, { recursive: true, force: true });
      await fsp.rm(outside, { recursive: true, force: true });
    }
  });

  it('indexStatus count tracks adds + deletes across re-ingests (P2-2 meta counter)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'a', name: 'a' }),
        entry({ path: 'b', name: 'b' }),
        entry({ path: 'c', name: 'c' }),
      ]);
      assert.equal(indexStatus(root).count, 3);

      // Re-ingest with one removed and one added (net unchanged). The meta
      // counter is rewritten to seen.size every ingest, so it must stay exact
      // — a naive delta or a stale count would drift here.
      await ingestFiles(root, [
        entry({ path: 'a', name: 'a' }),
        entry({ path: 'c', name: 'c' }),
        entry({ path: 'd', name: 'd' }),
      ]);
      assert.equal(indexStatus(root).count, 3);

      // Shrink to a single entry.
      await ingestFiles(root, [entry({ path: 'a', name: 'a' })]);
      assert.equal(indexStatus(root).count, 1);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  // --- P3-4: EXIF extraction cache ------------------------------------

  it('loadExifProcessed returns [] when the db does not exist yet', async () => {
    const root = await tmpRoot();
    try {
      assert.deepEqual(loadExifProcessed(root), []);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('markExifProcessed upserts and loadExifProcessed reads back', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      markExifProcessed(root, {
        path: '/abs/img1.jpg',
        status: 'ok',
        lat: 39.9,
        lng: 116.4,
        triedAt: 1,
      });
      markExifProcessed(root, {
        path: '/abs/img2.jpg',
        status: 'none',
        lat: null,
        lng: null,
        triedAt: 2,
      });
      const got = loadExifProcessed(root);
      assert.equal(got.length, 2);
      const byPath = Object.fromEntries(got.map((r) => [r.path, r]));
      assert.equal(byPath['/abs/img1.jpg'].status, 'ok');
      assert.equal(byPath['/abs/img1.jpg'].lat, 39.9);
      assert.equal(byPath['/abs/img1.jpg'].lng, 116.4);
      assert.equal(byPath['/abs/img1.jpg'].triedAt, 1);
      assert.equal(byPath['/abs/img2.jpg'].status, 'none');
      assert.equal(byPath['/abs/img2.jpg'].lat, null);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('markExifProcessedMany upserts many rows in one batch (and is a no-op when empty)', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      markExifProcessedMany(root, [
        { path: '/abs/a.jpg', status: 'ok', lat: 1, lng: 2, triedAt: 100 },
        { path: '/abs/b.jpg', status: 'none', lat: null, lng: null, triedAt: 101 },
        { path: '/abs/c.jpg', status: 'ok', lat: 3, lng: 4, triedAt: 102 },
      ]);
      let got = loadExifProcessed(root);
      assert.equal(got.length, 3);

      // Upsert within a batch overwrites in place (same ON CONFLICT path).
      markExifProcessedMany(root, [
        { path: '/abs/a.jpg', status: 'none', lat: null, lng: null, triedAt: 200 },
      ]);
      got = loadExifProcessed(root);
      assert.equal(got.length, 3);
      const a = got.find((r) => r.path === '/abs/a.jpg');
      assert.equal(a?.status, 'none');
      assert.equal(a?.triedAt, 200);

      // Empty input is a no-op.
      markExifProcessedMany(root, []);
      assert.equal(loadExifProcessed(root).length, 3);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('markExifProcessed overwrites prior record on conflict', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      markExifProcessed(root, {
        path: '/abs/p.jpg',
        status: 'none',
        lat: null,
        lng: null,
        triedAt: 100,
      });
      // Re-mark the same path with a real result (e.g. sidecar was deleted
      // and the user re-ran extraction — cache should pick up the new GPS).
      markExifProcessed(root, {
        path: '/abs/p.jpg',
        status: 'ok',
        lat: 1.23,
        lng: 4.56,
        triedAt: 200,
      });
      const got = loadExifProcessed(root);
      assert.equal(got.length, 1);
      assert.equal(got[0].status, 'ok');
      assert.equal(got[0].lat, 1.23);
      assert.equal(got[0].triedAt, 200);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('clearExifProcessed wipes the table and is a no-op when empty', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      clearExifProcessed(root);
      assert.deepEqual(loadExifProcessed(root), []);
      markExifProcessed(root, {
        path: '/abs/x.jpg',
        status: 'ok',
        lat: 0,
        lng: 0,
        triedAt: 1,
      });
      clearExifProcessed(root);
      assert.deepEqual(loadExifProcessed(root), []);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('EXIF cache is independent across roots', async () => {
    const rootA = await tmpRoot();
    const rootB = await tmpRoot();
    try {
      await setup(rootA);
      await setup(rootB);
      markExifProcessed(rootA, {
        path: '/abs/shared.jpg',
        status: 'ok',
        lat: 1,
        lng: 2,
        triedAt: 1,
      });
      markExifProcessed(rootB, {
        path: '/abs/shared.jpg',
        status: 'none',
        lat: null,
        lng: null,
        triedAt: 1,
      });
      const a = loadExifProcessed(rootA);
      const b = loadExifProcessed(rootB);
      assert.equal(a[0].status, 'ok');
      assert.equal(b[0].status, 'none');
    } finally {
      closeDb(rootA);
      closeDb(rootB);
      await fsp.rm(rootA, { recursive: true, force: true });
      await fsp.rm(rootB, { recursive: true, force: true });
    }
  });
});

describe('index-db tag index (advanced search)', () => {
  /** The `(tag, path)` rows the tag index must hold for these entries. */
  function tokenRows(entries: readonly { path: string; tags: readonly string[] }[]) {
    return entries
      .flatMap((e) =>
        e.tags
          .flatMap((t) => t.split(' ').filter(Boolean))
          .map((tag) => ({ tag, path: e.path }))
      )
      .sort((a, b) => `${a.tag}|${a.path}`.localeCompare(`${b.tag}|${b.path}`));
  }

  function readTagIndex(root: string): {
    exists: boolean;
    rows: { tag: string; path: string }[];
    version: number | undefined;
    triggers: string[];
  } {
    const db = new Database(path.join(root, META_DIR, 'index.db'), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      const exists = (
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'file_tags'").get()
      );
      if (!exists) return { exists: false, rows: [], version: undefined, triggers: [] };
      const byKey = (a: { tag: string; path: string }, b: { tag: string; path: string }) =>
        `${a.tag}|${a.path}`.localeCompare(`${b.tag}|${b.path}`);
      return {
        exists: true,
        // `*`: on a blocked root the table of that name is not ours (and is empty).
        rows: (
          db.prepare('SELECT * FROM file_tags').all() as { tag: string; path: string }[]
        ).map((row) => ({ tag: String(row.tag), path: String(row.path) })).sort(byKey),
        version: (
          db.prepare("SELECT value FROM meta WHERE key = 'tag_index_built'").get() as
            | { value: number }
            | undefined
        )?.value,
        triggers: (
          db
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'file_tags_%'"
            )
            .all() as { name: string }[]
        )
          .map((row) => row.name)
          .sort(),
      };
    } finally {
      db.close();
    }
  }

  /** Leaves an unrelated table under the tag index's name. `CREATE TABLE IF
   *  NOT EXISTS` keeps it, so the tag index cannot be built on this root. */
  function blockTagIndex(root: string): void {
    closeDb(root);
    const db = new Database(path.join(root, META_DIR, 'index.db'), { fileMustExist: true });
    try {
      db.exec('CREATE TABLE file_tags (unrelated TEXT)');
    } finally {
      db.close();
    }
  }

  /** Two roots that receive the same writes: `indexed` builds the tag index,
   *  `scanned` cannot, so one query can run through both plans and the results
   *  be compared row for row, in order. */
  async function mirror() {
    const indexed = await tmpRoot();
    const scanned = await tmpRoot();
    await setup(indexed);
    await setup(scanned);
    const both = async (write: (root: string) => Promise<void>): Promise<void> => {
      await write(indexed);
      await write(scanned);
    };
    const warnings: unknown[][] = [];
    const viaScan = (q: SearchQuery, prefix: string) => {
      const warn = console.warn;
      console.warn = (...args: unknown[]) => {
        warnings.push(args);
      };
      try {
        const rows = advancedQuery(scanned, q, prefix);
        assert.equal(_lastTagDriveForTest(), null, 'a blocked root must answer with the scan');
        return rows;
      } finally {
        console.warn = warn;
      }
    };
    /** Runs the query through both plans: same rows in the same order, and
     *  `drive` is what the indexed root was driven from (null: it scanned). */
    const expectSame = (q: SearchQuery, drive: string[] | null, prefix = ''): IndexEntry[] => {
      const viaScanned = viaScan(q, prefix);
      const viaIndexed = advancedQuery(indexed, q, prefix);
      assert.deepEqual(
        _lastTagDriveForTest(),
        drive,
        `driving tags for ${q.tagMatch} ${JSON.stringify(q.tags)}${prefix ? ` in ${prefix}` : ''}`
      );
      assert.deepEqual(viaIndexed, viaScanned, `the plans disagree for ${JSON.stringify(q)}`);
      return viaIndexed;
    };
    return {
      indexed,
      scanned,
      both,
      warnings,
      expectSame,
      close: async () => {
        closeDb(indexed);
        closeDb(scanned);
        await fsp.rm(indexed, { recursive: true, force: true });
        await fsp.rm(scanned, { recursive: true, force: true });
      },
    };
  }

  const q = (over: Partial<SearchQuery>): SearchQuery => ({ ...emptyQ(), ...over });
  const paths = (rows: IndexEntry[]) => rows.map((e) => e.path);

  it('advancedQuery with tags is driven from a tag index that the triggers keep in step with files', async () => {
    const m = await mirror();
    try {
      // 320 files with one name in 320 folders: the ADV_LIMIT cut falls inside
      // a tie group. Inserted backwards, so rowid order is not path order.
      const tie = Array.from({ length: 320 }, (_, k) => {
        const i = 319 - k;
        return entry({ path: `tie-${i}/same.txt`, name: 'same.txt', tags: ['tie'] });
      });
      const readme = entry({
        path: 'docs/readme.md',
        name: 'readme.md',
        ext: 'md',
        size: 10,
        mtime: 1000,
        tags: ['work', 'draft'],
      });
      const notes = entry({
        path: 'docs/notes.txt',
        name: 'notes.txt',
        ext: 'txt',
        size: 30,
        mtime: 3000,
        tags: ['multi word', 'x'],
      });
      const srcReadme = entry({
        path: 'src/readme.md',
        name: 'readme.md',
        ext: 'md',
        size: 20,
        mtime: 2000,
        tags: ['Work'],
      });
      const photoA = entry({
        path: 'photos/a.jpg',
        name: 'a.jpg',
        ext: 'jpg',
        size: 4000,
        mtime: 4000,
        tags: ['photo', 'work'],
      });
      const photoB = entry({
        path: 'photos/b.jpg',
        name: 'b.jpg',
        ext: 'jpg',
        size: 50,
        mtime: 5000,
        tags: ['photo'],
      });
      const projects = entry({ path: 'projects', name: 'projects', isDir: true, tags: ['work'] });
      const plan = entry({
        path: 'projects/plan.pdf',
        name: 'plan.pdf',
        ext: 'pdf',
        size: 500,
        mtime: 6000,
        tags: ['urgent'],
      });
      const retagged = entry({
        path: 'edit/retag.txt',
        name: 'retag.txt',
        size: 1,
        mtime: 8000,
        tags: ['after'],
      });
      const unreadable = entry({
        path: 'edit/keep.txt',
        name: 'keep.txt',
        size: 70,
        mtime: 7001,
        tags: ['ignored'],
        tagsUnreadable: true,
      });
      const plain = entry({ path: 'plain/c.txt', name: 'c.txt' });
      const v1 = [
        readme,
        srcReadme,
        notes,
        photoA,
        photoB,
        projects,
        plan,
        entry({ path: 'old/tagged.txt', name: 'tagged.txt', tags: ['gone'] }),
        { ...retagged, tags: ['before'], mtime: 8000 },
        { ...unreadable, mtime: 7000, tags: ['kept'], tagsUnreadable: undefined },
        plain,
        ...tie,
      ];
      await m.both((root) => ingestFiles(root, v1));

      // Nothing is built until the first search by tag.
      assert.equal(readTagIndex(m.indexed).exists, false);
      assert.deepEqual(
        paths(advancedQuery(m.indexed, q({ tags: ['work'] }))),
        ['projects', 'photos/a.jpg', 'docs/readme.md', 'src/readme.md']
      );
      const built = readTagIndex(m.indexed);
      assert.deepEqual(built.triggers, ['file_tags_ad', 'file_tags_ai', 'file_tags_au']);
      assert.equal(built.version, 1);
      assert.deepEqual(
        built.rows,
        tokenRows(v1),
        'filled from every row written before the tag index existed'
      );

      // Every way a row's tags can change: a sidecar edit, a removal, an
      // unreadable sidecar (stored tags kept) and a renamed folder.
      const v2 = v1
        .filter((e) => e.path !== 'old/tagged.txt')
        .map((e) => (e.path === retagged.path ? retagged : e.path === unreadable.path ? unreadable : e));
      await m.both((root) => ingestFiles(root, v2));
      const renamed = { entries: [{ ...readme, path: 'docs2/readme.md' }, { ...notes, path: 'docs2/notes.txt' }], replaced: ['docs'], removed: [], unreadable: [] };
      await m.both((root) => ingestTouchedPaths(root, renamed));

      blockTagIndex(m.scanned);
      // Written while one root maintains the tag index and the other cannot build it.
      const late = entry({ path: 'late/new.txt', name: 'new.txt', tags: ['late'] });
      await m.both((root) =>
        ingestFiles(root, [...v2.filter((e) => !e.path.startsWith('docs/')), ...renamed.entries, late])
      );

      assert.deepEqual(
        readTagIndex(m.indexed).rows,
        tokenRows([
          srcReadme,
          photoA,
          photoB,
          projects,
          plan,
          retagged,
          { path: unreadable.path, tags: ['kept'] },
          ...renamed.entries,
          ...tie,
          late,
        ]),
        'the triggers followed every write'
      );

      const work = ['projects', 'photos/a.jpg', 'src/readme.md', 'docs2/readme.md'];
      assert.deepEqual(paths(m.expectSame(q({ tags: ['work'] }), ['work'])), work);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['WORK'] }), ['WORK'])), work);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['work', 'photo'] }), ['photo'])), ['photos/a.jpg']);
      // A tag with a space is two adjacent tokens to the LIKE: never driven.
      assert.deepEqual(paths(m.expectSame(q({ tags: ['multi word'] }), null)), ['docs2/notes.txt']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['multi word', 'x'] }), ['x'])), ['docs2/notes.txt']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['multi word', 'x'], tagMatch: 'any' }), null)), ['docs2/notes.txt']);
      assert.deepEqual(
        paths(m.expectSame(q({ tags: ['urgent', 'photo'], tagMatch: 'any' }), ['urgent', 'photo'])),
        ['photos/a.jpg', 'photos/b.jpg', 'projects/plan.pdf']
      );
      assert.deepEqual(
        paths(m.expectSame(q({ tags: ['work'], excludeTags: ['photo'] }), ['work'])),
        ['projects', 'src/readme.md', 'docs2/readme.md']
      );
      assert.deepEqual(paths(m.expectSame(q({ tags: ['work'] }), ['work'], 'docs2')), ['docs2/readme.md']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['work'], type: 'files' }), ['work'])), work.slice(1));
      assert.deepEqual(paths(m.expectSame(q({ tags: ['work'], extensions: ['jpg'] }), ['work'])), ['photos/a.jpg']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['work'], sizeMinBytes: 15 }), ['work'])), ['photos/a.jpg', 'src/readme.md']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['work'], modifiedAfter: 1500 }), ['work'])), ['photos/a.jpg', 'src/readme.md']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['work'], text: 'read' }), ['work'])), ['src/readme.md', 'docs2/readme.md']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['work'], text: 're' }), ['work'])), ['src/readme.md', 'docs2/readme.md']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['late'] }), ['late'])), ['late/new.txt']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['after'] }), ['after'])), ['edit/retag.txt']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['kept'] }), ['kept'])), ['edit/keep.txt']);
      for (const stale of ['before', 'gone']) assert.deepEqual(m.expectSame(q({ tags: [stale] }), [stale]), []);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['draft'] }), ['draft'], 'docs')), []);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['draft'] }), ['draft'], 'docs2')), ['docs2/readme.md']);
      // Same-named entries come in insertion (rowid) order on both plans, so the
      // 300-row cut keeps the same files.
      assert.deepEqual(paths(m.expectSame(q({ tags: ['tie'] }), ['tie'])), tie.slice(0, 300).map((e) => e.path));
      assert.deepEqual(m.expectSame(q({ tags: ['nosuch'] }), ['nosuch']), []);
      assert.deepEqual(m.expectSame(q({ tags: ['work', 'nosuch'] }), ['nosuch']), []);
      assert.equal(m.expectSame(q({}), null).length, 300);

      // The root that cannot build the index: one warning per connection, the
      // scan answers, and the leftover table is left alone.
      assert.equal(m.warnings.length, 1);
      assert.ok(String(m.warnings[0][0]).includes('tag index unavailable'));
      assert.deepEqual(readTagIndex(m.scanned).rows, []);
      assert.equal(readTagIndex(m.scanned).version, undefined);
    } finally {
      await m.close();
    }
  });

  it('advancedQuery scans again when a tag has more candidates than the index can drive', async () => {
    const m = await mirror();
    try {
      const big = Array.from({ length: 4001 }, (_, i) =>
        entry({
          path: `big/${i}.txt`,
          name: `${i}.txt`,
          tags: i < 4000 ? ['big', 'exact'] : ['big'],
        })
      );
      await m.both((root) =>
        ingestFiles(root, [...big, entry({ path: 'small.txt', name: 'small.txt', tags: ['small', 'big'] })])
      );
      blockTagIndex(m.scanned);

      // 4000 is still driven, 4002 (`big`) is not; `all` only needs the rarest
      // tag, `any` needs every tag's set to fit together.
      assert.equal(m.expectSame(q({ tags: ['exact'] }), ['exact']).length, 300);
      assert.equal(m.expectSame(q({ tags: ['big'] }), null).length, 300);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['small'] }), ['small'])), ['small.txt']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['big', 'small'] }), ['small'])), ['small.txt']);
      assert.equal(m.expectSame(q({ tags: ['big', 'small'], tagMatch: 'any' }), null).length, 300);
      // A tag given twice is one set: looked up and counted once.
      assert.deepEqual(
        paths(m.expectSame(q({ tags: ['small', 'small'], tagMatch: 'any' }), ['small'])),
        ['small.txt']
      );
      assert.deepEqual(paths(m.expectSame(q({ tags: ['small', 'small'] }), ['small'])), ['small.txt']);
    } finally {
      await m.close();
    }
  });

  it('the tag index is rebuilt when a database stores another layout version', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      const entries = [
        entry({ path: 'a.txt', name: 'a.txt', tags: ['x'] }),
        entry({ path: 'b.txt', name: 'b.txt', tags: ['y', 'x'] }),
      ];
      await ingestFiles(root, entries);
      assert.deepEqual(paths(advancedQuery(root, q({ tags: ['x'] }))), ['a.txt', 'b.txt']);

      // Reopened with the current layout: reused, not rebuilt. Shown with a
      // row no build leaves behind: it survives the reopen, because a rebuild
      // starts from an empty table (and the scan's WHERE keeps it out of the
      // results).
      closeDb(root);
      const tampered = new Database(path.join(root, META_DIR, 'index.db'), { fileMustExist: true });
      try {
        tampered.exec("INSERT INTO file_tags (tag, path) VALUES ('stale', 'gone/file.txt')");
      } finally {
        tampered.close();
      }
      assert.deepEqual(paths(advancedQuery(root, q({ tags: ['x'] }))), ['a.txt', 'b.txt']);
      assert.deepEqual(_lastTagDriveForTest(), ['x']);
      assert.ok(readTagIndex(root).rows.some((row) => row.tag === 'stale'));

      // As if left by another layout version and reopened since (a connection
      // decides once, on its first search by tag): emptied and flagged stale.
      closeDb(root);
      const raw = new Database(path.join(root, META_DIR, 'index.db'), { fileMustExist: true });
      try {
        raw.exec("DELETE FROM file_tags; UPDATE meta SET value = 0 WHERE key = 'tag_index_built'");
      } finally {
        raw.close();
      }
      assert.deepEqual(readTagIndex(root).rows, []);
      assert.deepEqual(paths(advancedQuery(root, q({ tags: ['x'] }))), ['a.txt', 'b.txt']);
      assert.deepEqual(_lastTagDriveForTest(), ['x']);
      const rebuilt = readTagIndex(root);
      assert.equal(rebuilt.version, 1);
      assert.deepEqual(rebuilt.rows, tokenRows(entries));
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('a tag holding LIKE wildcards means itself on both plans', async () => {
    const m = await mirror();
    try {
      // `_`, `%` and `\` are literals to the scan's ESCAPE'd LIKE, so they have
      // to be literals to the index lookup (`=`) as well and not match the
      // lookalikes next to them.
      await m.both((root) =>
        ingestFiles(root, [
          entry({ path: 'literal.txt', name: 'literal.txt', tags: ['to_do', '50%', 'c:\\path'] }),
          entry({ path: 'lookalike.txt', name: 'lookalike.txt', tags: ['to-do', 'toXdo', '50x'] }),
        ])
      );
      blockTagIndex(m.scanned);
      for (const tag of ['to_do', '50%', 'c:\\path']) {
        assert.deepEqual(paths(m.expectSame(q({ tags: [tag] }), [tag])), ['literal.txt'], tag);
      }
      assert.deepEqual(paths(m.expectSame(q({ tags: ['to-do'] }), ['to-do'])), ['lookalike.txt']);
    } finally {
      await m.close();
    }
  });

  it('tags outside ASCII, and empty tokens in the stored string, agree on both plans', async () => {
    const m = await mirror();
    try {
      // An empty tag in the array puts two spaces in the stored string.
      const files = [
        entry({ path: 'cjk.txt', name: 'cjk.txt', tags: ['标签', 'café'] }),
        entry({ path: 'cafe.txt', name: 'cafe.txt', tags: ['cafe'] }),
        entry({ path: 'gapped.txt', name: 'gapped.txt', tags: ['gap', '', 'ped'] }),
      ];
      await m.both((root) => ingestFiles(root, files));
      blockTagIndex(m.scanned);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['标签'] }), ['标签'])), ['cjk.txt']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['café'] }), ['café'])), ['cjk.txt']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['cafe'] }), ['cafe'])), ['cafe.txt']);
      // NOCASE folds the 26 ASCII letters and so does LIKE: É and é stay apart.
      assert.deepEqual(m.expectSame(q({ tags: ['CAFÉ'] }), ['CAFÉ']), []);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['gap'] }), ['gap'])), ['gapped.txt']);
      assert.deepEqual(paths(m.expectSame(q({ tags: ['ped'] }), ['ped'])), ['gapped.txt']);
      assert.deepEqual(
        paths(m.expectSame(q({ tags: ['gap', 'ped'], tagMatch: 'any' }), ['gap', 'ped'])),
        ['gapped.txt']
      );
      // Built by the first query above: one row per token, and the empty token
      // makes none.
      assert.deepEqual(readTagIndex(m.indexed).rows, tokenRows(files));
    } finally {
      await m.close();
    }
  });

  it('the rows of a file follow an in-place rename of its files row', async () => {
    const root = await tmpRoot();
    try {
      await setup(root);
      await ingestFiles(root, [
        entry({ path: 'old/name.txt', name: 'name.txt', tags: ['x'] }),
        entry({ path: 'old/other.txt', name: 'other.txt', tags: ['x'] }),
      ]);
      assert.deepEqual(paths(advancedQuery(root, q({ tags: ['x'] }))), ['old/name.txt', 'old/other.txt']);

      // No statement of the module renames in place today (a renamed folder is
      // deleted and inserted again). Should one ever, the rows are keyed by
      // path: left behind, the file would stop being found by its tags.
      closeDb(root);
      const raw = new Database(path.join(root, META_DIR, 'index.db'), { fileMustExist: true });
      try {
        raw.exec("UPDATE files SET path = 'new/name.txt' WHERE path = 'old/name.txt'");
      } finally {
        raw.close();
      }
      assert.deepEqual(
        readTagIndex(root).rows,
        tokenRows([
          { path: 'new/name.txt', tags: ['x'] },
          { path: 'old/other.txt', tags: ['x'] },
        ])
      );
      assert.deepEqual(paths(advancedQuery(root, q({ tags: ['x'] }))), ['new/name.txt', 'old/other.txt']);
      assert.deepEqual(_lastTagDriveForTest(), ['x']);
    } finally {
      closeDb(root);
      await fsp.rm(root, { recursive: true, force: true });
    }
  });
});
