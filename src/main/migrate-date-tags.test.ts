import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fsp } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import {
  migrateSidecarTags,
  runMigration,
  triggerStartupMigration,
  resetStartupMigrationForTests,
  pendingStartupMigrationForTests,
} from './migrate-date-tags';
import { atomicWriteJson } from './atomic-write';
import {
  getAllowedRoots,
  setAllowedRoots,
  setReadOnlyRoots,
} from './allowed-roots';
import {
  META_DIR,
  FOLDER_SIDECAR_FILE,
  FOLDER_META_FILE,
  MIGRATION_STATE_FILE,
} from '../shared/whale-meta';

describe('migrateSidecarTags — pure transform', () => {
  it('strips legacy 7 prefixes (one of each)', () => {
    const cases: Array<[string, string]> = [
      ['today-20260704', '20260704'],
      ['yesterday-20260703', '20260703'],
      ['tomorrow-20260705', '20260705'],
      ['now-20260704T1430', '20260704T1430'],
      ['week-20260706', '20260706'],
      ['month-202607', '202607'],
      ['year-2026', '2026'],
    ];
    for (const [input, expected] of cases) {
      const r = migrateSidecarTags([input]);
      assert.deepEqual(r.tags, [expected], `input=${input}`);
      assert.equal(r.changed, true);
    }
  });

  it('passes through non-date tags unchanged', () => {
    const tags = ['idea', '3star', 'in-progress', 'urgent-important', 'geo:36.1,117.8'];
    const r = migrateSidecarTags(tags);
    assert.deepEqual(r.tags, tags);
    assert.equal(r.changed, false);
  });

  it('collapses multiple bare date tags to the last (exclusion applies to new format too)', () => {
    // Once the exclusion family rule is in effect, it applies regardless of whether
    // the data is in old-prefix or new-bare form. The migration re-runs the
    // exclusion on already-migrated files, which is fine because the result is
    // idempotent (the LAST date tag stays as-is, everything else dropped).
    const r = migrateSidecarTags(['20260704', '202607', '2026', '20260704T1430']);
    assert.deepEqual(r.tags, ['20260704T1430']);
    assert.equal(r.changed, true);
  });

  it('single bare date tag is no-op (last wins is itself)', () => {
    const r = migrateSidecarTags(['20260704']);
    assert.deepEqual(r.tags, ['20260704']);
    assert.equal(r.changed, false);
  });

  it('collapses multiple period tags to the last (period family exclusion)', () => {
    // Period family exclusion is also enforced as part of the migration.
    const r = migrateSidecarTags(['20260701-20260703', '20260710-20260701']);
    assert.deepEqual(r.tags, ['20260710-20260701']);
    assert.equal(r.changed, true);
  });

  it('single period tag is no-op', () => {
    const r = migrateSidecarTags(['20260701-20260703']);
    assert.deepEqual(r.tags, ['20260701-20260703']);
    assert.equal(r.changed, false);
  });

  it('collapses multiple date-shaped tags to the last (user spec: 保留其中一个就行)', () => {
    // Two legacy date tags → after prefix-strip both are date-shaped → keep last
    const r = migrateSidecarTags(['today-20260701', 'month-202606']);
    assert.deepEqual(r.tags, ['202606']);
    assert.equal(r.changed, true);
  });

  it('collapses mixed prefix + bare date tags too', () => {
    // today-20251223 (stale) + bare 202607 (also stale on 2026-07-04):
    // both are date-shape; keep last
    const r = migrateSidecarTags(['today-20251223', '202607']);
    assert.deepEqual(r.tags, ['202607']);
  });

  it('cross-family isolation: date + period kept independent', () => {
    // Date and period exclusion families are independent — one of each is allowed.
    const r = migrateSidecarTags(['today-20260704', '20260701-20260703']);
    assert.deepEqual(r.tags, ['20260704', '20260701-20260703']);
  });

  it('period family exclusion within itself (last wins)', () => {
    const r = migrateSidecarTags(['20260701-20260703', '20260710-20260720']);
    assert.deepEqual(r.tags, ['20260710-20260720']);
  });

  it('rejects non-array input gracefully', () => {
    // TS doesn't strictly forbid passing `null` / `undefined` here — the
    // `Array.isArray` runtime guard handles both. Cast through `unknown`
    // so the test can exercise the defensive path without a type error.
    const r1 = migrateSidecarTags(null as unknown as string[]);
    assert.equal(r1.changed, false);
    const r2 = migrateSidecarTags(undefined as unknown as string[]);
    assert.equal(r2.changed, false);
  });

  it('regression: deeply equal input is reported as no-op', () => {
    const tags = ['idea', '3star'];
    const r = migrateSidecarTags(tags);
    assert.equal(r.changed, false);
  });
});

describe('migrateSidecarTags — end-to-end over the existing fixture data', () => {
  it('rewrites Test/大文件测试/.whale/wsd.json if any legacy prefix is present', async () => {
    // Sanity check using the real fixture shipped in the repo.
    const fixturePath = path.resolve(
      __dirname,
      '..',
      '..',
      'Test',
      '大文件测试',
      META_DIR,
      FOLDER_SIDECAR_FILE
    );
    try {
      await fsp.access(fixturePath);
    } catch {
      // Fixture not present (running on a different checkout); skip.
      return;
    }
    const raw = await fsp.readFile(fixturePath, 'utf-8');
    const original = JSON.parse(raw);
    // Read tags per entry, then run the pure function per entry; verify
    // output is either the original (no legacy prefix anywhere) or a
    // stripped form. Per-entry (not flattened): the exclusion collapse is a
    // per-file rule, so flattening every file's tags into one array would
    // falsely collapse unrelated period/date tags across files.
    const entries = Object.values(original.files ?? {}) as Array<{
      tags?: string[];
    }>;
    const perEntry = entries
      .filter((f) => Array.isArray(f?.tags))
      .map((f) => migrateSidecarTags(f.tags as string[]));
    const sampleTags: string[] = entries.flatMap((f) =>
      Array.isArray(f?.tags) ? (f.tags as string[]) : []
    );
    const r = {
      changed: perEntry.some((x) => x.changed),
      tags: perEntry.flatMap((x) => x.tags),
    };
    if (sampleTags.length === 0) {
      assert.equal(r.changed, false);
      return;
    }
    // No-op when there are no legacy prefixes
    if (
      !sampleTags.some((t) =>
        /^(?:today|yesterday|tomorrow|now|week|month|year)-/.test(t)
      )
    ) {
      assert.equal(r.changed, false);
      assert.deepEqual(r.tags, sampleTags);
    }
    // Sanity: file content unchanged after the pure call (no I/O).
    // Note: the on-disk JSON is pretty-printed by atomicWriteJson, so we
    // compare objects (parse-parse-equal), not raw strings.
    const after = JSON.parse(await fsp.readFile(fixturePath, 'utf-8'));
    assert.deepEqual(after, original);
  });
});

describe('runMigration — integration over a tmp directory', () => {
  let root: string;
  before(async () => {
    root = await fsp.mkdtemp(path.join(tmpdir(), 'migrate-test-'));
  });
  after(async () => {
    if (root) {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('rewrites wsd.json + creates .bak-dateprefix on first run', async () => {
    const dir = path.join(root, 'docs');
    await fsp.mkdir(path.join(dir, META_DIR), { recursive: true });
    const wsdPath = path.join(dir, META_DIR, FOLDER_SIDECAR_FILE);
    const data = {
      version: 1,
      files: {
        'a.txt': { tags: ['today-20260704', 'idea'] },
        'b.txt': { tags: ['month-202606', 'work', 'today-20251223'] },
        'c.txt': { tags: ['plain', '3star'] },
      },
    };
    await atomicWriteJson(wsdPath, data);

    const r = await runMigration([root]);
    assert.equal(r.totalErrors, 0, JSON.stringify(r.errors));
    // a.txt: 1 entry scanned, 1 entry migrated (stripped today-)
    // b.txt: 1 entry scanned, 1 entry migrated (multiple → keep last)
    // c.txt: 1 entry scanned, 0 migrated (no date tags)
    assert.equal(r.totalScanned, 3);
    assert.ok(r.totalMigrated >= 1);

    // Verify on-disk result
    const after = JSON.parse(await fsp.readFile(wsdPath, 'utf-8'));
    assert.deepEqual(after.files['a.txt'].tags, ['20260704', 'idea']);
    // b.txt: had [month-202606, work, today-20251223] → after strip
    //   [202606, work, 20251223] → date exclusion: keep last date tag
    //   (`20251223`), drop `202606`
    assert.deepEqual(after.files['b.txt'].tags, ['work', '20251223']);
    // c.txt unchanged
    assert.deepEqual(after.files['c.txt'].tags, ['plain', '3star']);

    // Backup created
    const backupPath = `${wsdPath}.bak-dateprefix`;
    const backupExists = await fsp
      .access(backupPath)
      .then(() => true)
      .catch(() => false);
    assert.equal(backupExists, true, 'first run should create .bak-dateprefix');
    const backupContent = JSON.parse(await fsp.readFile(backupPath, 'utf-8'));
    assert.deepEqual(backupContent, data);

    // Migration state flag set
    const statePath = path.join(root, META_DIR, '_migration-state.json');
    const state = JSON.parse(await fsp.readFile(statePath, 'utf-8'));
    assert.equal(state['date-prefix-v1'], true);
  });

  it('is idempotent on second run (no rewrite, no second backup)', async () => {
    // Re-run on the same root; nothing should change.
    const before = await fsp.readdir(path.join(root, 'docs', META_DIR));
    const r = await runMigration([root]);
    assert.equal(r.totalErrors, 0, JSON.stringify(r.errors));
    assert.equal(r.totalMigrated, 0, 'no tags need migration on second pass');
    // No new backup file (still only the original one).
    const after = await fsp.readdir(path.join(root, 'docs', META_DIR));
    assert.deepEqual(after, before);
  });

  it('migrates wsm.json (folder metadata) the same way', async () => {
    const subRoot = path.join(root, 'folder-meta');
    await fsp.mkdir(path.join(subRoot, META_DIR), { recursive: true });
    const wsmPath = path.join(subRoot, META_DIR, FOLDER_META_FILE);
    await atomicWriteJson(wsmPath, {
      title: 'My Folder',
      tags: ['today-20260704', 'idea', 'in-progress'],
    });
    const r = await runMigration([root]);
    assert.equal(r.totalErrors, 0, JSON.stringify(r.errors));
    const after = JSON.parse(await fsp.readFile(wsmPath, 'utf-8'));
    assert.deepEqual(after.tags, ['20260704', 'idea', 'in-progress']);
  });

  it('handles missing / corrupt JSON gracefully (no overwrite)', async () => {
    const subRoot = path.join(root, 'corrupt');
    await fsp.mkdir(path.join(subRoot, META_DIR), { recursive: true });
    const wsdPath = path.join(subRoot, META_DIR, FOLDER_SIDECAR_FILE);
    await fsp.writeFile(wsdPath, '{ this is not json', 'utf-8');
    const r = await runMigration([root]);
    // No fatal throw; reported in errors
    assert.ok(r.totalErrors >= 1, 'corrupt JSON should be reported as an error');
    // File untouched
    const content = await fsp.readFile(wsdPath, 'utf-8');
    assert.equal(content, '{ this is not json');
  });

  it('reports non-ENOENT access failures instead of silently skipping them', async (t) => {
    const subRoot = path.join(root, 'access-error');
    await fsp.mkdir(path.join(subRoot, META_DIR), { recursive: true });
    const originalAccess = fsp.access.bind(fsp);
    t.mock.method(fsp, 'access', async (target: Parameters<typeof fsp.access>[0]) => {
      if (typeof target === 'string' && target.includes('access-error')) {
        const err = new Error('simulated access denial') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      return originalAccess(target);
    });

    const r = await runMigration([root]);
    const reported = r.errors.filter((entry) => entry.path.includes('access-error'));
    assert.equal(reported.length, 2);
    assert.ok(r.totalErrors >= 2);
    assert.ok(reported.every((entry) => entry.message.includes('simulated access denial')));
  });

  it('handles empty allowedRoots', async () => {
    const r = await runMigration([]);
    assert.equal(r.totalScanned, 0);
    assert.equal(r.totalMigrated, 0);
  });

  it('A3 — still backs up the original on retry after a busy first migration', async (t) => {
    const location = await fsp.mkdtemp(path.join(root, 'busy-'));
    t.after(() => fsp.rm(location, { recursive: true, force: true }));
    const meta = path.join(location, META_DIR);
    const lock = path.join(meta, 'wsd.lock');
    const marker = path.join(lock, 'unknown-owner');
    await fsp.mkdir(marker, { recursive: true });
    const target = path.join(meta, FOLDER_SIDECAR_FILE);
    const original = JSON.stringify({ version: 1, files: { a: { tags: ['today-20260704'] } } });
    await fsp.writeFile(target, original);
    const busy = await runMigration([location]);
    assert.equal(busy.totalErrors, 1);
    assert.match(busy.errors[0].message, /busy.*retry/i);
    assert.deepEqual((await fsp.readdir(meta)).sort(), [FOLDER_SIDECAR_FILE, 'wsd.lock']);
    assert.equal(await fsp.readFile(target, 'utf8'), original);

    await fsp.rmdir(marker);
    await fsp.rmdir(lock);
    const retry = await runMigration([location]);
    assert.equal(retry.totalErrors, 0);
    assert.equal(retry.totalBackups, 1);
    assert.equal(await fsp.readFile(target + '.bak-dateprefix', 'utf8'), original);
    assert.deepEqual(JSON.parse(await fsp.readFile(target, 'utf8')).files.a.tags, ['20260704']);
  });

  it('refuses to read, back up or rewrite wsd.json when its write lock is redirected', async (t) => {
    const fixture = await fsp.mkdtemp(path.join(root, 'lock-'));
    t.after(() => fsp.rm(fixture, { recursive: true, force: true }));
    const location = path.join(fixture, 'location');
    const meta = path.join(location, 'docs', META_DIR);
    const foreign = path.join(fixture, 'foreign');
    await fsp.mkdir(meta, { recursive: true });
    await fsp.mkdir(foreign);
    const wsdPath = path.join(meta, FOLDER_SIDECAR_FILE);
    const original = JSON.stringify({
      version: 1,
      files: { 'a.txt': { tags: ['today-20260704', 'idea'] } },
    });
    await fsp.writeFile(wsdPath, original);
    // Only the lock is redirected. The aggregate itself is a writable file.
    await fsp.symlink(
      foreign,
      path.join(meta, 'wsd.lock'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );

    const result = await runMigration([location]);
    assert.equal(result.totalErrors, 1, JSON.stringify(result.errors));
    assert.equal(result.errors[0].path, wsdPath);
    assert.match(result.errors[0].message, /symbolic link or junction/);
    assert.equal(result.totalScanned, 0);
    assert.equal(result.totalMigrated, 0);
    assert.equal(result.totalBackups, 0);
    assert.equal(await fsp.readFile(wsdPath, 'utf8'), original);
    assert.deepEqual((await fsp.readdir(meta)).sort(), [FOLDER_SIDECAR_FILE, 'wsd.lock']);
    assert.deepEqual(await fsp.readdir(foreign), []);
  });

  it('never writes to a read-only location, not even the migration flag', async () => {
    const roRoot = await fsp.mkdtemp(path.join(tmpdir(), 'migrate-readonly-'));
    try {
      const wsdPath = path.join(roRoot, 'docs', META_DIR, FOLDER_SIDECAR_FILE);
      await fsp.mkdir(path.dirname(wsdPath), { recursive: true });
      const data = {
        version: 1,
        files: { 'a.txt': { tags: ['today-20260704', 'idea'] } },
      };
      await atomicWriteJson(wsdPath, data);

      // Same arguments as the `fs:setAllowedRoots` trigger.
      setAllowedRoots([roRoot]);
      setReadOnlyRoots([roRoot]);
      const r = await runMigration(getAllowedRoots());
      assert.equal(r.totalScanned, 0, 'a read-only root is skipped whole');
      assert.equal(r.totalErrors, 0, JSON.stringify(r.errors));
      assert.deepEqual(JSON.parse(await fsp.readFile(wsdPath, 'utf-8')), data);
      const flag = path.join(roRoot, META_DIR, MIGRATION_STATE_FILE);
      assert.equal(await fsp.access(flag).then(() => true, () => false), false);

      // Making the location writable again lets the migration run.
      setReadOnlyRoots([]);
      const r2 = await runMigration(getAllowedRoots());
      assert.ok(r2.totalMigrated >= 1);
      assert.deepEqual(JSON.parse(await fsp.readFile(wsdPath, 'utf-8')).files['a.txt'].tags, [
        '20260704',
        'idea',
      ]);
    } finally {
      setReadOnlyRoots([]);
      setAllowedRoots([]);
      await fsp.rm(roRoot, { recursive: true, force: true });
    }
  });

  it('does not re-create an unreachable root (offline drive, removed folder)', async () => {
    const ghost = path.join(root, 'offline-location');
    const r = await runMigration([ghost]);
    assert.equal(r.totalErrors, 0, JSON.stringify(r.errors));
    assert.equal(r.totalScanned, 0);
    assert.equal(
      await fsp.access(ghost).then(() => true, () => false),
      false,
      'the migration must not resurrect the folder'
    );
  });
});

describe('triggerStartupMigration — startup trigger once-guard', () => {
  let root: string;
  before(async () => {
    root = await fsp.mkdtemp(path.join(tmpdir(), 'migrate-trigger-'));
  });
  after(async () => {
    if (root) {
      await fsp.rm(root, { recursive: true, force: true });
    }
  });

  it('returns null on empty roots without consuming the once-guard', async () => {
    resetStartupMigrationForTests();
    assert.equal(triggerStartupMigration([]), null);
    // A later non-empty push must still run (the renderer can push [] before
    // rehydration and the real locations right after).
    const dir = path.join(root, 'late');
    await fsp.mkdir(path.join(dir, META_DIR), { recursive: true });
    const wsdPath = path.join(dir, META_DIR, FOLDER_SIDECAR_FILE);
    await atomicWriteJson(wsdPath, {
      version: 1,
      files: { 'x.txt': { tags: ['today-20260704'] } },
    });
    const p = triggerStartupMigration([root]);
    assert.ok(p, 'non-empty roots should start the migration');
    await p;
    const migrated = JSON.parse(await fsp.readFile(wsdPath, 'utf-8'));
    assert.deepEqual(migrated.files['x.txt'].tags, ['20260704']);
  });

  it('runs at most once per process', async () => {
    resetStartupMigrationForTests();
    const first = triggerStartupMigration([root]);
    assert.ok(first, 'first trigger starts the migration');
    assert.equal(
      pendingStartupMigrationForTests(),
      first,
      'tests that delete the scanned roots await this handle'
    );
    await first;
    assert.equal(
      triggerStartupMigration([root]),
      null,
      'second trigger is a no-op (once-guard)'
    );
    resetStartupMigrationForTests();
    assert.equal(pendingStartupMigrationForTests(), null);
  });
});

describe('runMigration — a `.whale` that is a link', () => {
  it('rewrites nothing through the link and reports why', async () => {
    const root = await fsp.mkdtemp(path.join(tmpdir(), 'migrate-link-'));
    const elsewhere = await fsp.mkdtemp(path.join(tmpdir(), 'migrate-link-target-'));
    const link = path.join(root, 'docs', META_DIR);
    try {
      await fsp.mkdir(path.dirname(link));
      // Somebody else's sidecar store, reachable as `docs/.whale`.
      const foreign = path.join(elsewhere, META_DIR);
      await fsp.mkdir(foreign, { recursive: true });
      const wsdPath = path.join(foreign, FOLDER_SIDECAR_FILE);
      const data = {
        version: 1,
        files: { 'a.txt': { tags: ['today-20260704', 'idea'] } },
      };
      await atomicWriteJson(wsdPath, data);
      await fsp.symlink(
        foreign,
        link,
        process.platform === 'win32' ? 'junction' : 'dir'
      );

      const r = await runMigration([root]);
      assert.equal(r.totalScanned, 0, 'the write lock rejects the link before reading tags');
      assert.equal(r.totalMigrated, 0);
      assert.equal(r.totalErrors, 1, JSON.stringify(r.errors));
      assert.equal(r.errors[0].path, path.join(root, 'docs', META_DIR, FOLDER_SIDECAR_FILE));
      assert.match(r.errors[0].message, /symbolic link or junction/);
      assert.deepEqual(JSON.parse(await fsp.readFile(wsdPath, 'utf-8')), data);
      assert.deepEqual(await fsp.readdir(foreign), [FOLDER_SIDECAR_FILE]);
      // The location's own `.whale` is real: its migration flag is still written.
      assert.equal(
        await fsp.access(path.join(root, META_DIR, MIGRATION_STATE_FILE)).then(
          () => true,
          () => false
        ),
        true
      );
    } finally {
      await fsp.rm(link, { force: true }); // the link itself, never its target
      await fsp.rm(root, { recursive: true, force: true });
      await fsp.rm(elsewhere, { recursive: true, force: true });
    }
  });
});
