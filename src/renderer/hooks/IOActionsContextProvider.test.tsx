/**
 * Tests for `importExternalCore` and `createTaggedEntryCore` — the pure
 * helpers behind IOActionsContextProvider.importExternalFiles and
 * .createTaggedEntry. They are extracted from the React provider so the
 * algorithm can be unit-tested without standing up the React tree (which
 * has act()/cleanup() inter-test quirks in jsdom).
 *
 * This is the regression coverage for the Kanban / Matrix / Gantt native
 * drop bug: previously, native drops on those columns bubbled up to
 * FileList's outer drop ref, which lost the column context and stamped
 * every imported file with a today-period tag. Now each column owns its
 * tag decision via this helper, and FileList's fallback passes a
 * pre-built today-period tag for drops on empty view areas.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TFunction } from 'i18next';

import {
  createTaggedEntryCore,
  importExternalCore,
  stampImportedTags,
  importOutcomeNotices,
  runImportWithNotices,
} from './IOActionsContextProvider';

interface Recorder {
  importer: (
    sources: string[],
    destDir: string
  ) => Promise<{ copied: number; errors: string[]; importedPaths: string[] }>;
  importerCalls: Array<{ sources: string[]; destDir: string }>;
  sidecarWriter: (filePaths: string[], tags: string[]) => Promise<void>;
  sidecarCalls: Array<{ filePath: string; tags: string[] }>;
  sidecarImpl?: (filePath: string) => Promise<void>;
  importerResponse: { copied: number; errors: string[]; importedPaths: string[] };
  onSuccessCalls: number;
}

function makeRecorder(): Recorder {
  const r: Recorder = {
    importerCalls: [],
    sidecarCalls: [],
    sidecarWriter: (filePaths, tags) => {
      for (const filePath of filePaths) r.sidecarCalls.push({ filePath, tags });
      return r.sidecarImpl
        ? Promise.all(filePaths.map((filePath) => r.sidecarImpl!(filePath))).then(
            () => undefined
          )
        : Promise.resolve();
    },
    importerResponse: { copied: 0, errors: [], importedPaths: [] },
    onSuccessCalls: 0,
    // Closure-based (not `this`-bound) so the importer doesn't lose its
    // recorder reference when called by importExternalCore as a plain
    // function value.
    importer: ((sources: string[], destDir: string) => {
      r.importerCalls.push({ sources, destDir });
      return Promise.resolve(r.importerResponse);
    }) as Recorder['importer'],
  };
  return r;
}

describe('importExternalCore', () => {
  it('stamps the destination with a delta and the active workflow', async () => {
    await stampImportedTags(['/copy'], ['review'], ['review', 'pending'], async (edits, stages, origin) => {
      assert.equal(origin, 'file-operation');
      assert.deepEqual(edits, [{ filePath: '/copy', add: ['review'], remove: [] }]);
      assert.deepEqual(stages, ['review', 'pending']);
      return [{ tags: ['project', 'review'] }];
    });
  });

  it('reports individual tag failures without replaying successful edits', async () => {
    let calls = 0;
    const paths = ['/good', '/failed'];
    const result = await importExternalCore({
      sources: paths, destDir: '/', tagToApply: 'review',
      importer: async () => ({ copied: 2, importedPaths: paths, errors: [], metadataFailures: ['/good'] }),
      sidecarWriter: (items, tags) => stampImportedTags(items, tags, [], async () => {
        calls++;
        return [{ tags }, { error: 'disk full' }];
      }),
    });
    assert.equal(calls, 1);
    assert.deepEqual(result.tagWriteFailures, ['/failed']);
    assert.deepEqual(result.metadataFailures, ['/good']);
  });

  it('calls the importer with sources + destDir', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 1,
      errors: [],
      importedPaths: ['/work/foo.txt'],
    };

    const result = await importExternalCore({
      sources: ['/os/foo.txt'],
      destDir: '/work',
      tagToApply: null,
      importer: r.importer,
      sidecarWriter: r.sidecarWriter,
      onSuccess: () => undefined,
    });

    assert.deepEqual(r.importerCalls, [{ sources: ['/os/foo.txt'], destDir: '/work' }]);
    assert.deepEqual(result, {
      ...r.importerResponse,
      tagWriteFailures: [],
    });
  });

  it('does NOT call sidecarWriter when tagToApply is null (Triage)', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 1,
      errors: [],
      importedPaths: ['/work/x.md'],
    };

    await importExternalCore({
      sources: ['/os/x.md'],
      destDir: '/work',
      tagToApply: null,
      importer: r.importer,
      sidecarWriter: r.sidecarWriter,
    });

    assert.equal(r.sidecarCalls.length, 0);
  });

  it('does NOT call sidecarWriter when tagToApply is omitted', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 1,
      errors: [],
      importedPaths: ['/work/y.md'],
    };

    await importExternalCore({
      sources: ['/os/y.md'],
      destDir: '/work',
      // tagToApply intentionally omitted
      importer: r.importer,
      sidecarWriter: r.sidecarWriter,
    });

    assert.equal(r.sidecarCalls.length, 0);
  });

  it('stamps the column tag on every imported path (Kanban / Matrix column drop)', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 3,
      errors: [],
      importedPaths: ['/work/a.md', '/work/b.md', '/work/c.md'],
    };

    await importExternalCore({
      sources: ['/os/a.md', '/os/b.md', '/os/c.md'],
      destDir: '/work',
      tagToApply: 'in-progress',
      importer: r.importer,
      sidecarWriter: r.sidecarWriter,
    });

    assert.equal(r.sidecarCalls.length, 3);
    assert.deepEqual(r.sidecarCalls[0], {
      filePath: '/work/a.md',
      tags: ['in-progress'],
    });
    assert.deepEqual(r.sidecarCalls[1], {
      filePath: '/work/b.md',
      tags: ['in-progress'],
    });
    assert.deepEqual(r.sidecarCalls[2], {
      filePath: '/work/c.md',
      tags: ['in-progress'],
    });
  });

  it('stamps a today-period tag verbatim when caller asks (FileList fallback)', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 1,
      errors: [],
      importedPaths: ['/work/new.md'],
    };

    await importExternalCore({
      sources: ['/os/new.md'],
      destDir: '/work',
      tagToApply: 'period:2026-07-06',
      importer: r.importer,
      sidecarWriter: r.sidecarWriter,
    });

    assert.deepEqual(r.sidecarCalls[0], {
      filePath: '/work/new.md',
      tags: ['period:2026-07-06'],
    });
  });

  it('shows a small first batch quickly, then grows batches to limit directory rescans', async () => {
    const sources = Array.from({ length: 100 }, (_, i) => `/os/${i}.md`);
    const copySizes: number[] = [];
    const progress: Array<{ processed: number; total: number }> = [];
    const events: string[] = [];
    const result = await importExternalCore({
      sources,
      destDir: '/work',
      tagToApply: 'todo',
      importer: async (batch) => {
        copySizes.push(batch.length);
        const importedPaths = batch.map((source) => source.replace('/os/', '/work/'));
        events.push(`copy:${batch.length}`);
        return { copied: batch.length, errors: [], importedPaths };
      },
      sidecarWriter: async (paths) => {
        events.push(`tags:${paths[0]}`);
      },
      onBatchImported: (batch) => events.push(`visible:${batch.importedPaths[0]}`),
      onProgress: (value) => progress.push(value),
    });

    assert.deepEqual(copySizes, [8, 16, 48, 28]);
    assert.deepEqual(progress, [
      { processed: 8, total: 100 },
      { processed: 24, total: 100 },
      { processed: 72, total: 100 },
      { processed: 100, total: 100 },
    ]);
    assert.deepEqual(events.slice(0, 3), [
      'copy:8',
      'tags:/work/0.md',
      'visible:/work/0.md',
    ]);
    assert.equal(result.copied, 100);
    assert.equal(result.importedPaths.length, 100);
    assert.deepEqual(result.tagWriteFailures, []);
  });

  it('handles a Matrix quadrant tag verbatim (Eisenhower axis)', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 1,
      errors: [],
      importedPaths: ['/work/q.md'],
    };

    await importExternalCore({
      sources: ['/os/q.md'],
      destDir: '/work',
      tagToApply: 'urgent-important',
      importer: r.importer,
      sidecarWriter: r.sidecarWriter,
    });

    assert.deepEqual(r.sidecarCalls[0], {
      filePath: '/work/q.md',
      tags: ['urgent-important'],
    });
  });

  it('keeps the import but reports which tag writes failed (never silent)', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 2,
      errors: [],
      importedPaths: ['/work/good.md', '/work/bad.md'],
    };
    r.sidecarImpl = (filePath) =>
      filePath === '/work/bad.md'
        ? Promise.reject(new Error('sidecar EIO'))
        : Promise.resolve();
    const warnings: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };

    try {
      // Must not throw — a sidecar failure on one file mustn't break the
      // whole import. The user sees the imported files, just without the
      // tag on the broken one.
      const result = await importExternalCore({
        sources: ['/os/good.md', '/os/bad.md'],
        destDir: '/work',
        tagToApply: 'todo',
        importer: r.importer,
        sidecarWriter: r.sidecarWriter,
      });

      // First the two-path batch, then the failure-only per-file fallback.
      assert.equal(r.sidecarCalls.length, 4);
      assert.deepEqual(result, {
        ...r.importerResponse,
        tagWriteFailures: ['/work/bad.md'],
      });
      assert.ok(
        warnings.some(
          (args) =>
            String(args[0]).includes('failed to write tags') &&
            String(args[1]) === '/work/bad.md'
        ),
        'a failed tag write must be logged, not swallowed'
      );
    } finally {
      console.warn = originalWarn;
    }
  });

  it('handles importedPaths being undefined (older main-process build compat)', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 0,
      errors: [],
      // importedPaths missing — simulates a pre-2026-07 main-process build
      // that hasn't returned the field yet. Should not crash.
    } as unknown as { copied: number; errors: string[]; importedPaths: string[] };

    await importExternalCore({
      sources: ['/os/old.md'],
      destDir: '/work',
      tagToApply: 'todo',
      importer: r.importer,
      sidecarWriter: r.sidecarWriter,
    });

    assert.equal(r.sidecarCalls.length, 0);
  });

  it('invokes onSuccess exactly once after the import + tag loop', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 1,
      errors: [],
      importedPaths: ['/work/a.md'],
    };
    let onSuccessCalls = 0;
    await importExternalCore({
      sources: ['/os/a.md'],
      destDir: '/work',
      tagToApply: 'todo',
      importer: r.importer,
      sidecarWriter: r.sidecarWriter,
      onSuccess: () => {
        onSuccessCalls += 1;
      },
    });
    assert.equal(onSuccessCalls, 1);
  });

  it('passes the tag string into normalizeSmartTags so smart-date tokens are recognized', async () => {
    const r = makeRecorder();
    r.importerResponse = {
      copied: 1,
      errors: [],
      importedPaths: ['/work/p.md'],
    };

    // `period:2026-07-06` is a smart date token — normalizeSmartTags
    // should pass it through unchanged. The exact contract lives in
    // shared/smart-tags; here we just assert the tag string survives
    // normalization without being dropped or rewritten.
    await importExternalCore({
      sources: ['/os/p.md'],
      destDir: '/work',
      tagToApply: 'period:2026-07-06',
      importer: r.importer,
      sidecarWriter: r.sidecarWriter,
    });

    const tags = r.sidecarCalls[0].tags;
    assert.equal(tags.length, 1);
    assert.equal(tags[0], 'period:2026-07-06');
  });
});

describe('importOutcomeNotices (docs/19 P3-37: a drop is never silent)', () => {
  // Echoes `key:options`, so an assertion sees both the plural base (the
  // locale guard resolves `_one` / `_other` from it) and the values it gets.
  const t = ((key: string, opts?: Record<string, unknown>) =>
    `${key}:${JSON.stringify(opts ?? {})}`) as unknown as TFunction;
  /** A failed copy as `fs:importExternal` reports it: a Node fs error. */
  const copyFailure = (name: string, code = 'EPERM') =>
    `${code}: operation not permitted, copyfile 'C:\\os\\${name}' -> 'C:\\work\\${name}'`;
  /** What the echoed `t` makes of a humanized reason (docs/19 P3-38). */
  const reason = (key: string, name: string) =>
    `${key}:${JSON.stringify({ name })}`;

  it('reports nothing for a clean import - the entries are the feedback', () => {
    assert.deepEqual(
      importOutcomeNotices({ dropped: 3, copied: 3, errors: [] }, t),
      []
    );
  });

  it('an import where every file failed is an error that carries the reason', () => {
    assert.deepEqual(
      importOutcomeNotices(
        {
          dropped: 2,
          copied: 0,
          errors: [copyFailure('a.txt'), copyFailure('b.txt', 'ENOSPC')],
        },
        t
      ),
      [
        {
          // The first failure stands for the batch.
          message: `importFailed:${JSON.stringify({
            count: 2,
            reason: reason('importReasonPermission', 'a.txt'),
          })}`,
          severity: 'error',
        },
      ]
    );
  });

  it('says the cause in words instead of the errno and the two paths', () => {
    const [notice] = importOutcomeNotices(
      {
        dropped: 1,
        copied: 0,
        errors: [
          "EBUSY: resource busy or locked, copyfile 'C:\\Users\\me\\Desktop\\report.docx' -> 'C:\\Library\\report.docx'",
        ],
      },
      t
    );
    assert.equal(
      notice.message,
      `importFailed:${JSON.stringify({
        count: 1,
        reason: reason('importReasonBusy', 'report.docx'),
      })}`
    );
  });

  it('a partial import is a warning, so the copied files are not doubted', () => {
    assert.deepEqual(
      importOutcomeNotices(
        { dropped: 2, copied: 1, errors: [copyFailure('b.txt')] },
        t
      ),
      [
        {
          message: `importPartial:${JSON.stringify({
            count: 1,
            reason: reason('importReasonPermission', 'b.txt'),
          })}`,
          severity: 'warning',
        },
      ]
    );
  });

  it('dropped items with no file behind them are reported, not dropped', () => {
    // The preload forwards only `File`s that resolve to a path: an image
    // dragged in from a browser used to make the whole drop a silent no-op.
    assert.deepEqual(
      importOutcomeNotices({ dropped: 2, copied: 0, errors: [] }, t),
      [{ message: 'importSkippedNoPath:{"count":2}', severity: 'error' }]
    );
    assert.deepEqual(
      importOutcomeNotices({ dropped: 3, copied: 1, errors: [] }, t),
      [{ message: 'importSkippedNoPath:{"count":2}', severity: 'warning' }]
    );
  });

  it('does not count a failed metadata copy as a failed file copy', () => {
    assert.deepEqual(
      importOutcomeNotices({ dropped: 2, copied: 1, errors: [], metadataFailures: ['/copy'] }, t),
      [
        { message: 'importMetadataFailed:{"failed":1}', severity: 'warning' },
        { message: 'importSkippedNoPath:{"count":1}', severity: 'warning' },
      ]
    );
  });

  it('lists the failed files before the skipped ones, both as warnings', () => {
    assert.deepEqual(
      importOutcomeNotices(
        {
          dropped: 5,
          copied: 1,
          errors: [copyFailure('b.txt'), 'EIO: i/o error, read'],
        },
        t
      ),
      [
        {
          message: `importPartial:${JSON.stringify({
            count: 2,
            reason: reason('importReasonPermission', 'b.txt'),
          })}`,
          severity: 'warning',
        },
        { message: 'importSkippedNoPath:{"count":2}', severity: 'warning' },
      ]
    );
  });

  it('never invents a skipped notice when more outcomes come back than files', () => {
    // A main-process build that counts differently must not surface as a
    // bogus warning.
    assert.deepEqual(
      importOutcomeNotices({ dropped: 1, copied: 2, errors: [] }, t),
      []
    );
  });
});

describe('runImportWithNotices', () => {
  const t = ((key: string, opts?: Record<string, unknown>) =>
    `${key}:${JSON.stringify(opts ?? {})}`) as unknown as TFunction;
  const copyFailure = (name: string) =>
    `EPERM: operation not permitted, copyfile 'C:\\os\\${name}' -> 'C:\\work\\${name}'`;

  it('returns the result untouched and stays quiet for a clean import', async () => {
    const notices: Array<[string, string]> = [];
    const result = { copied: 2, errors: [], tagWriteFailures: [] };
    const returned = await runImportWithNotices({
      dropped: 2,
      run: async () => result,
      notify: (message, severity) => notices.push([message, severity]),
      t,
    });
    assert.equal(returned, result);
    assert.deepEqual(notices, []);
  });

  it('sends the outcome notices to the notice host in order', async () => {
    const notices: Array<[string, string]> = [];
    await runImportWithNotices({
      dropped: 3,
      run: async () => ({ copied: 1, errors: [copyFailure('b.txt')] }),
      notify: (message, severity) => notices.push([message, severity]),
      t,
    });
    assert.deepEqual(notices, [
      ['importPartial:{"count":1,"reason":"importReasonPermission:{\\"name\\":\\"b.txt\\"}"}', 'warning'],
      ['importSkippedNoPath:{"count":1}', 'warning'],
    ]);
  });

  it('reports a rejection as an error AND rethrows the same error', async () => {
    // Reporting must not turn into swallowing: callers that await still see
    // the failure (red line: errors propagate).
    const notices: Array<[string, string]> = [];
    const boom = new Error('This location is read-only.');
    await assert.rejects(
      runImportWithNotices({
        dropped: 1,
        run: async () => {
          throw boom;
        },
        notify: (message, severity) => notices.push([message, severity]),
        t,
      }),
      (error: unknown) => error === boom
    );
    assert.deepEqual(notices, [['This location is read-only.', 'error']]);
  });

  it('reports a non-Error rejection through String()', async () => {
    const notices: Array<[string, string]> = [];
    await assert.rejects(
      runImportWithNotices({
        dropped: 1,
        run: async () => {
          throw 'EIO';
        },
        notify: (message, severity) => notices.push([message, severity]),
        t,
      }),
      (error: unknown) => error === 'EIO'
    );
    assert.deepEqual(notices, [['EIO', 'error']]);
  });
});

describe('createTaggedEntryCore', () => {
  interface CreateRecorder {
    createCalls: Array<{ kind: 'file' | 'folder'; targetPath: string }>;
    createImpl?: (kind: 'file' | 'folder', targetPath: string) => Promise<void>;
    sidecarCalls: Array<{ filePath: string; tags: string[] }>;
    sidecarImpl?: (filePath: string) => Promise<void>;
    creator: (kind: 'file' | 'folder', targetPath: string) => Promise<void>;
    sidecarWriter: (filePath: string, tags: string[]) => Promise<void>;
  }

  function makeCreateRecorder(): CreateRecorder {
    const r: CreateRecorder = {
      createCalls: [],
      sidecarCalls: [],
      creator: (kind, targetPath) => {
        r.createCalls.push({ kind, targetPath });
        return r.createImpl ? r.createImpl(kind, targetPath) : Promise.resolve();
      },
      sidecarWriter: (filePath, tags) => {
        r.sidecarCalls.push({ filePath, tags });
        return r.sidecarImpl ? r.sidecarImpl(filePath) : Promise.resolve();
      },
    };
    return r;
  }

  it('creates the entry first, then stamps the normalized tag', async () => {
    const order: string[] = [];
    const r = makeCreateRecorder();
    r.createImpl = () => {
      order.push('create');
      return Promise.resolve();
    };
    r.sidecarImpl = () => {
      order.push('sidecar');
      return Promise.resolve();
    };

    const stamped = await createTaggedEntryCore({
      kind: 'folder',
      targetPath: '/work/Today',
      tag: 'period:2026-07-06',
      creator: r.creator,
      sidecarWriter: r.sidecarWriter,
    });

    assert.equal(stamped, true);
    assert.deepEqual(order, ['create', 'sidecar']);
    assert.deepEqual(r.createCalls, [{ kind: 'folder', targetPath: '/work/Today' }]);
    assert.deepEqual(r.sidecarCalls, [
      { filePath: '/work/Today', tags: ['period:2026-07-06'] },
    ]);
  });

  it('keeps the entry and resolves false when the tag write fails', async () => {
    // Regression: a sidecar failure used to reject after the entry was
    // already on disk — the listing was never refreshed and a retry hit
    // "already exists".
    const r = makeCreateRecorder();
    r.sidecarImpl = () => Promise.reject(new Error('EACCES'));
    const originalWarn = console.warn;
    const warnings: unknown[][] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };

    try {
      const stamped = await createTaggedEntryCore({
        kind: 'file',
        targetPath: '/work/a.md',
        tag: 'todo',
        creator: r.creator,
        sidecarWriter: r.sidecarWriter,
      });
      assert.equal(stamped, false);
      assert.equal(r.createCalls.length, 1);
      assert.equal(
        warnings.length,
        1,
        'a failed tag write must be logged, not swallowed'
      );
    } finally {
      console.warn = originalWarn;
    }
  });

  it('rejects without touching the sidecar when the creation itself fails', async () => {
    const r = makeCreateRecorder();
    r.createImpl = () => Promise.reject(new Error('EEXIST'));

    await assert.rejects(
      createTaggedEntryCore({
        kind: 'file',
        targetPath: '/work/a.md',
        tag: 'todo',
        creator: r.creator,
        sidecarWriter: r.sidecarWriter,
      }),
      /EEXIST/
    );
    assert.equal(r.sidecarCalls.length, 0);
  });
});
