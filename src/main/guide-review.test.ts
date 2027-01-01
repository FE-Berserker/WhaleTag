import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEGACY_SAMPLE_FILES, samplePackFor } from '../shared/sample-library';
import { setAllowedRoots, setReadOnlyRoots } from './allowed-roots';
import { __resetKnownRootsForTest, flushKnownRootsWrites, initKnownRoots, rememberPickedRoot } from './known-roots';
import { initGuideRecovery, recoverRegisteredSampleGuides } from './sample-guide-migration';
import { GuideReviewSession, guidePrompt } from './guide-review';
import { readSidecar, writeSidecar } from './sidecar';

const pack = samplePackFor('en');
const { from, to } = LEGACY_SAMPLE_FILES.en[0];
const content = pack.files.find((f) => f.path === to)!.content;
const meta = { tags: ['personal', 'New York'], description: 'my note', color: '#244461' };
const jsonFile = (name: string) => path.join(path.dirname(name), '.whale', 'wsd.json');
const yes = async () => true;

describe('manual review of legacy guide links without a migration record', () => {
  let base: string, root: string, source: string, target: string, profile: string;
  let session: GuideReviewSession;
  const records = () => fs.readdirSync(profile).filter((file) => file.startsWith('guide-'));
  const ticket = async () => {
    const items = await session.list();
    assert.equal(items.length, 1);
    const [row] = items;
    assert.equal(row.source, source);
    assert.equal(row.target, target);
    assert.equal(row.reason, undefined);
    assert.ok(row.token);
    return row.token;
  };
  beforeEach(async () => {
    base = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'whale-manual-'));
    root = path.join(base, pack.folderName);
    profile = path.join(base, 'profile');
    source = path.join(root, from);
    target = path.join(root, to);
    fs.mkdirSync(profile);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.mkdirSync(path.join(root, '.whale'));
    fs.writeFileSync(source, content);
    fs.linkSync(source, target);
    initGuideRecovery(profile);
    initKnownRoots(profile);
    rememberPickedRoot(root);
    await flushKnownRootsWrites();
    setAllowedRoots([root]);
    session = new GuideReviewSession();
  });
  afterEach(() => {
    setReadOnlyRoots([]);
    setAllowedRoots([]);
    __resetKnownRootsForTest();
    fs.rmSync(base, { force: true, recursive: true });
  });

  it('review and native cancellation are read-only, including the absent old .whale folder', async () => {
    await recoverRegisteredSampleGuides([root]);
    assert.equal(fs.statSync(target).nlink, 2);
    const token = await ticket();
    assert.equal(await session.confirm(token, async (row) => {
      const options = guidePrompt('zh-CN', row);
      assert.equal(options.cancelId, 0);
      assert.equal(options.defaultId, 0);
      assert.equal(options.buttons?.[0], '取消');
      assert.ok(options.detail?.includes(source) && options.detail.includes(target));
      return false;
    }), 'cancelled');
    assert.equal(await session.confirm(token, yes), 'changed');
    assert.equal(fs.statSync(source).nlink, 2);
    assert.ok(!fs.existsSync(path.dirname(jsonFile(source))));
    assert.deepEqual(fs.readdirSync(path.dirname(jsonFile(target))), []);
    assert.deepEqual(records(), []);
  });

  it('never accepts a path, another window’s token, an earlier list or a second confirmation', async () => {
    const previous = await ticket();
    const token = await ticket();
    const refuse = async () => assert.fail('must not even prompt');
    assert.equal(await session.confirm(source, refuse), 'changed');
    assert.equal(await new GuideReviewSession().confirm(token, refuse), 'changed');
    assert.equal(await session.confirm(previous, refuse), 'changed');
    assert.equal(await session.confirm(token, async () => {
      assert.equal(await session.confirm(token, refuse), 'changed');
      return true;
    }), 'cleaned');
    assert.equal(await session.confirm(token, refuse), 'changed');
    assert.ok(!fs.existsSync(source));
    assert.equal(fs.readFileSync(target, 'utf8'), content);
  });

  for (const variant of ['old only', 'new only', 'both', 'neither']) {
    it('keeps the file and metadata for ' + variant, async () => {
      const old = variant === 'old only' || variant === 'both';
      const retained = variant === 'new only' || variant === 'both';
      if (old) await writeSidecar(source, meta);
      if (retained) await writeSidecar(target, meta);
      const before = retained && fs.readFileSync(jsonFile(target));
      const identity = fs.statSync(target, { bigint: true }).ino;
      const other = path.join(path.dirname(source), 'user file.md');
      fs.writeFileSync(other, 'private');
      await writeSidecar(other, { tags: ['keep me'] });
      const result = await session.confirm(await ticket(), async (row) => {
        assert.deepEqual(row.sourceMeta, old ? meta : undefined);
        assert.deepEqual(row.targetMeta, retained ? meta : undefined);
        return true;
      });
      assert.equal(result, 'cleaned');
      assert.ok(!fs.existsSync(source));
      assert.equal(fs.statSync(target, { bigint: true }).ino, identity);
      assert.equal(fs.statSync(target).nlink, 1);
      assert.equal(fs.readFileSync(target, 'utf8'), content);
      assert.deepEqual(await readSidecar(target), variant === 'neither' ? null : meta);
      if (before) assert.deepEqual(fs.readFileSync(jsonFile(target)), before);
      assert.equal(await readSidecar(source), null);
      assert.deepEqual(await readSidecar(other), { tags: ['keep me'] });
      assert.deepEqual(await session.list(), []);
      assert.deepEqual(records(), []);
    });
  }

  for (const conflict of ['tags', 'description', 'readOnly', 'links', 'modified', 'damaged', 'legacy']) {
    it('gives no removal authority for ' + conflict, async () => {
      await writeSidecar(source, meta);
      if (conflict === 'tags') await writeSidecar(target, { ...meta, tags: ['different'] });
      if (conflict === 'description') await writeSidecar(target, { ...meta, description: 'changed' });
      if (conflict === 'links') fs.linkSync(target, path.join(base, 'third'));
      if (conflict === 'modified') fs.writeFileSync(source, 'user draft');
      if (conflict === 'readOnly') setReadOnlyRoots([root]);
      if (conflict === 'damaged') fs.writeFileSync(jsonFile(target), '{');
      if (conflict === 'legacy') fs.writeFileSync(path.join(root, '.whale', to + '.json'), '{}');
      const before = fs.readFileSync(jsonFile(source));
      const [row] = await session.list();
      assert.ok(row.reason);
      assert.equal(row.token, undefined);
      assert.ok(fs.existsSync(source) && fs.existsSync(target));
      assert.deepEqual(fs.readFileSync(jsonFile(source)), before);
      assert.deepEqual(records(), []);
    });
  }

  for (const change of ['replace old', 'replace new', 'relink', 'edit', 'source tags', 'target tags', 'read-only', 'unregister']) {
    it('rechecks after native confirmation on ' + change, async () => {
      await writeSidecar(source, meta);
      const token = await ticket();
      const edited = { tags: ['after the prompt'] };
      assert.equal(await session.confirm(token, async () => {
        if (change === 'replace old' || change === 'replace new') {
          const name = change === 'replace old' ? source : target;
          fs.unlinkSync(name);
          fs.writeFileSync(name, content, { flag: 'wx' });
        }
        if (change === 'relink') {
          fs.unlinkSync(source);
          fs.unlinkSync(target);
          fs.writeFileSync(target, content, { flag: 'wx' });
          fs.linkSync(target, source);
        }
        if (change === 'edit') fs.writeFileSync(target, 'later draft');
        if (change === 'source tags') await writeSidecar(source, edited);
        if (change === 'target tags') await writeSidecar(target, edited);
        if (change === 'read-only') setReadOnlyRoots([root]);
        if (change === 'unregister') setAllowedRoots([]);
        return true;
      }), 'changed');
      assert.equal(fs.readFileSync(source, 'utf8'), change === 'edit' ? 'later draft' : content);
      assert.equal(fs.readFileSync(target, 'utf8'), fs.readFileSync(source, 'utf8'));
      const saved = JSON.parse(fs.readFileSync(jsonFile(source), 'utf8'));
      assert.deepEqual(saved.files[to].tags, change === 'source tags' ? edited.tags : meta.tags);
      if (change === 'target tags') assert.deepEqual(await readSidecar(target), edited);
      assert.deepEqual(records(), []);
    });
  }

  it('does not silently enroll unknown, unregistered or independent copies', async () => {
    setAllowedRoots([]);
    assert.deepEqual(await session.list(), []);
    setAllowedRoots([root]);
    __resetKnownRootsForTest();
    assert.deepEqual(await session.list(), []);
    initKnownRoots(profile);
    fs.unlinkSync(target);
    fs.writeFileSync(target, content);
    assert.deepEqual(await session.list(), []);
  });

  it('rejects invalidation while a confirmation is outstanding', async () => {
    const token = await ticket();
    assert.equal(await session.confirm(token, async () => {
      await session.list();
      return true;
    }), 'changed');
    assert.equal(fs.statSync(target).nlink, 2);
    assert.deepEqual(records(), []);
  });

  it('fails closed if consent cannot be saved', async (t) => {
    await writeSidecar(source, meta);
    const rename = fs.promises.rename;
    t.mock.method(fs.promises, 'rename', async (...args: Parameters<typeof rename>) => {
      if (path.dirname(String(args[1])) === profile) throw new Error('disk full');
      await rename(...args);
    });
    await assert.rejects(session.confirm(await ticket(), yes), /disk full/);
    assert.equal(fs.statSync(target).nlink, 2);
    assert.deepEqual(await readSidecar(source), meta);
    assert.equal(await readSidecar(target), null);
    assert.deepEqual(records(), []);
  });

  for (const edit of [false, true]) {
    it('recovers a confirmed pair with pre-existing matching metadata, unless edited: ' + edit, async (t) => {
      await writeSidecar(source, meta);
      await writeSidecar(target, meta);
      const unlink = fs.unlinkSync;
      const stop = t.mock.method(fs, 'unlinkSync', (name: fs.PathLike) => {
        if (name === source) throw new Error('interrupted');
        unlink(name);
      });
      await assert.rejects(session.confirm(await ticket(), yes), /interrupted/);
      stop.mock.restore();
      assert.equal(records().length, 1);
      assert.deepEqual(await session.list(), [], 'private journal owns the pair now');
      const latest = { ...meta, description: 'newer' };
      if (edit) await writeSidecar(target, latest);
      const before = fs.readFileSync(jsonFile(target));
      initGuideRecovery(profile);
      await recoverRegisteredSampleGuides([root]);
      assert.equal(fs.existsSync(source), edit);
      assert.equal(fs.statSync(target).nlink, edit ? 2 : 1);
      assert.deepEqual(await readSidecar(target), edit ? latest : meta);
      assert.deepEqual(fs.readFileSync(jsonFile(target)), before);
      assert.equal(records().length, edit ? 1 : 0);
    });
  }
});
