import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { SidecarReadResult } from '../shared/ipc-types';
import { FOLDER_SIDECAR_FILE, META_DIR, SIDECAR_VERSION } from '../shared/whale-meta';
import { setAllowedRoots, setReadOnlyRoots } from './allowed-roots';
import { buildCollectionReport, buildIndexReport, buildTouchReport } from './indexer';
import {
  copySidecar,
  directorySidecars,
  editDirectoryTags,
  moveSidecar,
  mutateSidecar,
  readSidecar,
  readSidecardsForPathsDetailed,
  readSidecarsDetailed,
  writeSidecars,
  removeSidecar,
  resolveSidecarOwnership,
  updateFileTags,
  writeSidecar,
} from './sidecar';

const sourceName = '02.txt';
const targetName = '原件.txt';
const workflowValues = ['editing', 'signed-off'];
const metadata = { tags: ['approved'], description: 'original only' };

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(realpathSync.native(os.tmpdir()), 'whale-ownership-'));
  t.after(async () => {
    setReadOnlyRoots([]);
    setAllowedRoots([]);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  setAllowedRoots([realpathSync.native(dir)]);
  const source = path.join(dir, sourceName);
  const target = path.join(dir, targetName);
  const wsd = path.join(dir, META_DIR, FOLDER_SIDECAR_FILE);
  await fs.writeFile(source, 'original');
  const reuse = async () => {
    await fs.rename(source, target);
    await fs.writeFile(source, 'unreviewed', { flag: 'wx' });
  };
  const read = () => readSidecarsDetailed(dir, [sourceName, targetName]);
  return { dir, source, target, wsd, reuse, read };
}

function pending(result: SidecarReadResult, readOnly = false) {
  const [issue] = result.issues;
  assert.equal(result.issues.length, 1, 'the displaced entry must be flagged for review');
  assert.ok(issue?.kind === 'ownership');
  assert.equal(issue.readOnly, readOnly);
  assert.ok(issue.token);
  const { dirPath, sourceName, targetName, token } = issue;
  return { dirPath, sourceName, targetName, token, workflowValues };
}

describe('B1: sidecar ownership after an external rename', () => {
  it('withholds both sides of a pending rename and a namesake left after the original moves away', async (t) => {
    const { dir, source, target, wsd, reuse } = await fixture(t);
    await writeSidecar(source, metadata);
    const before = await fs.readFile(wsd);
    await reuse();
    const paths = [sourceName, targetName];
    const report = await buildCollectionReport(dir, paths);
    assert.deepEqual(report.conflicts.sort(), paths.sort());
    assert.deepEqual(report.entries, []);
    await fs.unlink(target);
    const replacement = await buildCollectionReport(dir, [sourceName]);
    assert.deepEqual(replacement.conflicts, [sourceName]);
    assert.deepEqual(replacement.entries, []);
    assert.deepEqual(await fs.readFile(wsd), before);
  });

  it('reads legacy tags and coordinates without migrating or reviving tombstoned metadata', async (t) => {
    const { dir, wsd } = await fixture(t);
    const legacy = path.join(dir, META_DIR, sourceName + '.json');
    await fs.mkdir(path.dirname(legacy));
    const data = JSON.stringify({ tags: ['legacy'], lat: 10, lng: 20 });
    await fs.writeFile(legacy, data);
    await fs.writeFile(path.join(dir, META_DIR, 'other.json'), '{');
    const snapshot = async () => (await buildCollectionReport(dir, [sourceName])).entries[0];
    const first = await snapshot();
    assert.ok(first.identity);
    assert.deepEqual(first.tags, ['legacy', 'geo:10.000000,20.000000']);
    assert.equal(await fs.readFile(legacy, 'utf8'), data);
    await assert.rejects(fs.stat(wsd), { code: 'ENOENT' });
    const tombstone = JSON.stringify({ version: SIDECAR_VERSION, files: {} });
    await fs.writeFile(wsd, tombstone);
    assert.deepEqual((await snapshot()).tags, []);
    assert.equal(await fs.readFile(wsd, 'utf8'), tombstone);
    assert.equal(await fs.readFile(legacy, 'utf8'), data);
  });

  it('E3: withholds approval both before and after the old name is reused, even after restart', async (t) => {
    const { dir, source, target, wsd, read } = await fixture(t);
    await writeSidecar(source, metadata);
    const before = await fs.readFile(wsd);
    await fs.rename(source, target);
    const moved = await readSidecarsDetailed(dir, [targetName]);
    assert.deepEqual(moved.sidecars, {});
    const review = pending(moved);
    assert.equal(review.sourceName, sourceName);
    assert.equal(review.targetName, targetName);
    await fs.writeFile(source, 'unreviewed', { flag: 'wx' });
    assert.equal(await readSidecar(source), null);
    assert.equal(await readSidecar(target), null);
    const reused = await read();
    assert.deepEqual(reused.sidecars, {});
    pending(reused);
    // A fresh Electron process has neither watcher history nor projection caches.
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    delete env.NODE_TEST_CONTEXT;
    const { stdout } = await promisify(execFile)(process.execPath, [
      '-r', require.resolve('ts-node/register/transpile-only'), '-e',
      'const [roots, store, dir, ...names] = process.argv.slice(1);' +
      'require(roots).setAllowedRoots([dir]);' +
      'require(store).readSidecarsDetailed(dir, names).then(x => console.log(JSON.stringify(x)));',
      require.resolve('./allowed-roots'), require.resolve('./sidecar'), dir, sourceName, targetName,
    ], { env, timeout: 60_000, windowsHide: true });
    const restarted = JSON.parse(stdout) as SidecarReadResult;
    assert.deepEqual(restarted.sidecars, {});
    assert.equal(pending(restarted).targetName, targetName);
    assert.deepEqual(await fs.readFile(wsd), before);
  });

  it('rechecks identity when both the compact name list and the aggregate bytes are unchanged', async (t) => {
    const { dir, source, target, reuse } = await fixture(t);
    // Separate creation times: NTFS can give a renamed file the birth time
    // of the recently deleted placeholder while retaining the same file ID.
    if (process.platform === 'win32') await delay(40);
    await fs.writeFile(target, 'placeholder');
    await writeSidecar(source, metadata);
    const names = JSON.stringify([sourceName, targetName]);
    const snapshot = async () => JSON.parse(await directorySidecars(dir, names)) as SidecarReadResult;
    assert.deepEqual((await snapshot()).sidecars[sourceName], metadata);
    await fs.unlink(target);
    await reuse();
    const after = await snapshot();
    assert.deepEqual(after.sidecars, {});
    pending(after);
  });

  it('keeps healthy siblings in recursive reads and drops stale approval in both index walks', async (t) => {
    const { dir, source, target, reuse } = await fixture(t);
    const sibling = path.join(dir, 'keep.txt');
    await fs.writeFile(sibling, 'untouched');
    await writeSidecar(sibling, { tags: ['keep'] });
    await writeSidecar(source, metadata);
    await reuse();
    const result = await readSidecardsForPathsDetailed([source, target, sibling]);
    assert.deepEqual(result.sidecars, { [sibling]: { tags: ['keep'] } });
    pending(result);
    for (const report of [await buildIndexReport(dir), await buildTouchReport(dir, [sourceName])]) {
      const reused = report.entries.find((entry) => entry.name === sourceName);
      assert.ok(reused);
      assert.deepEqual(reused.tags, []);
      assert.ok(!reused.tagsUnreadable, 'SQLite would retain the old approval on a read error');
    }
  });

  it('confirms a case-only rename even when the old spelling still resolves on Windows', async (t) => {
    const { dir, source } = await fixture(t);
    const target = path.join(dir, '02.TXT');
    await writeSidecar(source, metadata);
    await fs.rename(source, target);
    const read = () => readSidecarsDetailed(dir, ['02.TXT']);
    const result = await read();
    assert.deepEqual(result.sidecars, {});
    const request = pending(result);
    assert.equal(request.sourceName, sourceName);
    assert.equal(request.targetName, '02.TXT');
    assert.equal((await resolveSidecarOwnership(request)).status, 'resolved');
    assert.deepEqual(await read(), { sidecars: { '02.TXT': metadata }, issues: [] });
    const touched = await buildTouchReport(dir, [sourceName, '02.TXT']);
    assert.deepEqual(touched.removed, [sourceName]);
    assert.deepEqual(touched.entries.map((e) => [e.name, e.tags]), [['02.TXT', ['approved']]]);
  });

  it('reports parent sidecar ownership for a renamed directory without disturbing its children', async (t) => {
    const { dir } = await fixture(t);
    const folder = path.join(dir, '项目');
    const archive = path.join(dir, '归档');
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'child'), 'data');
    await writeSidecar(path.join(folder, 'child'), { tags: ['inside'] });
    await writeSidecar(folder, metadata);
    const checkIndex = async (approved: string | null) => {
      for (const report of [await buildIndexReport(dir), await buildTouchReport(dir, ['项目', '归档'])]) {
        const approvedPaths = report.entries.filter((e) => e.tags.includes('approved')).map((e) => e.path);
        assert.deepEqual(approvedPaths, approved ? [approved] : []);
        assert.ok(!report.entries.some((e) => e.tagsUnreadable));
      }
    };
    await checkIndex('项目');
    await fs.rename(folder, archive);
    await fs.mkdir(folder);
    await checkIndex(null);
    const result = await readSidecarsDetailed(dir, ['项目', '归档']);
    assert.deepEqual(result.sidecars, {});
    const request = pending(result);
    assert.equal(request.sourceName, '项目');
    assert.equal(request.targetName, '归档');
    assert.equal((await resolveSidecarOwnership(request)).status, 'resolved');
    assert.equal(await readSidecar(folder), null);
    assert.deepEqual(await readSidecar(archive), metadata);
    assert.deepEqual(await readSidecar(path.join(archive, 'child')), { tags: ['inside'] });
    await checkIndex('归档');
  });

  it('refuses to merge writes into a disputed entry, including batch and MCP edits', async (t) => {
    const { source, wsd, reuse } = await fixture(t);
    await writeSidecar(source, metadata);
    await reuse();
    const before = await fs.readFile(wsd);
    await assert.rejects(writeSidecar(source, { description: 'new' }));
    await assert.rejects(editDirectoryTags([{ filePath: source, add: ['new'], remove: [] }], new Set()));
    await assert.rejects(mutateSidecar(source, () => ({ color: '#abc' })));
    await assert.rejects(updateFileTags(source, () => ['new']));
    assert.deepEqual(await fs.readFile(wsd), before);
  });

  it('does not copy, move or erase disputed metadata when operating on the replacement', async (t) => {
    const { source, wsd, reuse, read } = await fixture(t);
    await writeSidecar(source, metadata);
    await reuse();
    const before = await fs.readFile(wsd);
    const copy = source + '.copy';
    await fs.copyFile(source, copy);
    await assert.rejects(copySidecar(source, copy), /ownership/);
    await fs.rename(source, source + '.moved');
    await assert.rejects(moveSidecar(source, source + '.moved'), /ownership/);
    await assert.rejects(removeSidecar(source), /ownership/);
    assert.deepEqual(await fs.readFile(wsd), before);
    assert.equal(pending(await read()).targetName, targetName);
  });

  it('blocks both sides of a name swap instead of folding two pending records together', async (t) => {
    const { source, target, wsd, read } = await fixture(t);
    await writeSidecar(source, metadata);
    await fs.writeFile(target, 'second file');
    await writeSidecar(target, { tags: ['second'] });
    const before = await fs.readFile(wsd);
    await fs.rename(source, source + '.tmp');
    await fs.rename(target, source);
    await fs.rename(source + '.tmp', target);
    const result = await read();
    assert.deepEqual(result.sidecars, {});
    assert.equal(result.issues.length, 2);
    for (const issue of result.issues) {
      assert.ok(issue.kind === 'ownership' && issue.blocked);
      assert.deepEqual(await resolveSidecarOwnership({ ...issue, workflowValues }), { status: 'conflict' });
    }
    assert.deepEqual(await fs.readFile(wsd), before);
  });

  it('reports conflicts on read-only roots and refuses resolution without writing a backup', async (t) => {
    const { source, wsd, dir, reuse, read } = await fixture(t);
    await writeSidecar(source, metadata);
    await reuse();
    const before = await fs.readFile(wsd);
    const entries = await fs.readdir(path.dirname(wsd));
    setReadOnlyRoots([dir]);
    const result = await read();
    assert.deepEqual(result.sidecars, {});
    const request = pending(result, true);
    await assert.rejects(resolveSidecarOwnership(request), /read-only/);
    assert.deepEqual(await fs.readdir(path.dirname(wsd)), entries);
    assert.deepEqual(await fs.readFile(wsd), before);
  });

  it('merges once after confirmation, preserving the exact backup and target fields and tag families', async (t) => {
    const { source, target, wsd, reuse, read } = await fixture(t);
    await writeSidecar(source, { ...metadata, tags: ['approved', 'both', '1star', 'editing'], color: '#abc' });
    await reuse();
    await writeSidecar(target, { tags: ['new', 'both', '5star', 'signed-off'], description: 'more recent' });
    const result = await read();
    const request = pending(result);
    assert.ok(result.issues[0].kind === 'ownership' && result.issues[0].tags.includes('approved'));
    const before = await fs.readFile(wsd);
    const resolved = await resolveSidecarOwnership(request);
    assert.equal(resolved.status, 'resolved');
    if (resolved.status !== 'resolved') return;
    assert.equal(path.dirname(resolved.backupPath), path.dirname(wsd));
    assert.deepEqual(await fs.readFile(resolved.backupPath), before);
    assert.equal(await readSidecar(source), null);
    const merged = await readSidecar(target);
    assert.deepEqual(merged?.tags?.slice().sort(), ['5star', 'approved', 'both', 'new', 'signed-off']);
    assert.equal(merged?.description, 'more recent');
    assert.equal(merged?.color, '#abc');
    assert.deepEqual((await read()).issues, []);
    assert.deepEqual(await resolveSidecarOwnership(request), { status: 'conflict' });
    const refreshed = await buildTouchReport(request.dirPath, [sourceName, targetName]);
    assert.deepEqual(refreshed.entries.find((e) => e.name === sourceName)?.tags, []);
    assert.ok(refreshed.entries.find((e) => e.name === targetName)?.tags.includes('approved'));
    assert.equal(await fs.readFile(source, 'utf8'), 'unreviewed');
    assert.equal(await fs.readFile(target, 'utf8'), 'original');
  });

  it('rejects a stale token after a target metadata change or a second rename without writing', async (t) => {
    const { source, target, wsd, reuse, read } = await fixture(t);
    await writeSidecar(source, metadata);
    await reuse();
    const stale = pending(await read());
    await writeSidecar(target, { tags: ['later'] });
    const before = await fs.readFile(wsd);
    const entries = await fs.readdir(path.dirname(wsd));
    assert.deepEqual(await resolveSidecarOwnership(stale), { status: 'conflict' });
    const fresh = pending(await read());
    await fs.rename(target, target + '.moved');
    await fs.writeFile(target, 'another replacement');
    assert.deepEqual(await resolveSidecarOwnership(fresh), { status: 'conflict' });
    assert.deepEqual(await fs.readFile(wsd), before);
    assert.deepEqual(await fs.readdir(path.dirname(wsd)), entries);
  });

  it('limits identity reads to the delta, including a notification for just the new name', async (t) => {
    const { dir, source, target } = await fixture(t);
    const others = ['other-1', 'other-2', 'other-3', 'other-4'].map((name) => path.join(dir, name));
    for (const file of others) await fs.writeFile(file, 'other');
    await writeSidecars([source, ...others].map((filePath) => ({ filePath, meta: metadata })));
    const stats = t.mock.method(fs, 'lstat');
    const stable = await readSidecarsDetailed(dir, [sourceName]);
    assert.deepEqual(stable.sidecars[sourceName], metadata);
    assert.ok(!stats.mock.calls.some((call) => others.includes(String(call.arguments[0]))));
    await fs.rename(source, target);
    assert.equal(pending(await readSidecarsDetailed(dir, [targetName])).sourceName, sourceName);
  });

  it('does not choose a hard link when the original name is absent', async (t) => {
    const { dir, source, target } = await fixture(t);
    await writeSidecar(source, metadata);
    await fs.rename(source, target);
    await fs.link(target, path.join(dir, 'alias.txt'));
    const result = await readSidecarsDetailed(dir, [targetName, 'alias.txt']);
    assert.deepEqual(result.sidecars, {});
    assert.ok(result.issues[0]?.kind === 'ownership' && result.issues[0].blocked);
  });

  it('does not invent a rename for historical entries without evidence', async (t) => {
    const { source, wsd, reuse, read } = await fixture(t);
    await fs.mkdir(path.dirname(wsd));
    const legacy = JSON.stringify({ version: SIDECAR_VERSION, files: { [sourceName]: metadata } });
    await fs.writeFile(wsd, legacy);
    await reuse();
    assert.deepEqual((await read()).issues, []);
    assert.deepEqual(await readSidecar(source), metadata);
    assert.equal(await fs.readFile(wsd, 'utf8'), legacy);
  });

  it('preserves metadata on an editor replacement and keeps copies independent', async (t) => {
    const { source, target, read } = await fixture(t);
    await writeSidecar(source, metadata);
    await fs.writeFile(source + '.tmp', 'updated');
    await fs.rename(source + '.tmp', source);
    assert.deepEqual(await readSidecar(source), metadata);
    await fs.copyFile(source, target);
    assert.deepEqual((await read()).issues, []);
    assert.equal(await readSidecar(target), null);
    await copySidecar(source, target);
    assert.deepEqual(await readSidecar(target), metadata);
    await writeSidecar(target, { tags: ['copy'] });
    assert.deepEqual(await readSidecar(source), metadata);
    assert.deepEqual((await read()).issues, []);
  });
});
