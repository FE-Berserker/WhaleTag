/**
 * Sample-location reuse rule (docs/10 §18): a folder of the sample's name is
 * only reused when WhaleTag wrote it — in the current layout or an older one.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setProtectedDirs, setReadOnlyRoots } from '../allowed-roots';
import { initGuideRecovery } from '../sample-guide-migration';
import { samplePackFor } from '../../shared/sample-library';
import { readSidecar, writeSidecars } from '../sidecar';
import { createSampleFolder, isOurSampleFolder, upgradeSampleFolder } from './onboarding';

describe('isOurSampleFolder', () => {
  let tmp = '';
  before(() => {
    tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'whale-onboarding-'));
    initGuideRecovery(fs.mkdtempSync(path.join(tmp, 'profile-')));
  });
  after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const touch = (root: string, relative: string): void => {
    const target = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'x');
  };

  it('reuses a folder written in the current layout or an older one', () => {
    const pack = samplePackFor('en');
    const current = path.join(tmp, 'current');
    touch(current, '.whale/keep');
    touch(current, 'Welcome.md');
    assert.equal(isOurSampleFolder(current, pack), true);

    // Layout before the guide files moved to the root.
    const older = path.join(tmp, 'older');
    touch(older, '.whale/keep');
    touch(older, 'Getting started/Welcome.md');
    touch(older, 'Projects/Apollo/Notes.md');
    assert.equal(isOurSampleFolder(older, pack), true);
  });

  it('refuses a stranger, even one with a .whale folder or a matching file', () => {
    const pack = samplePackFor('en');
    const stranger = path.join(tmp, 'stranger');
    touch(stranger, 'Notes.md');
    assert.equal(isOurSampleFolder(stranger, pack), false, 'no .whale, nothing of ours');

    const sidecarOnly = path.join(tmp, 'sidecar-only');
    touch(sidecarOnly, '.whale/keep');
    touch(sidecarOnly, 'Notes.md');
    assert.equal(isOurSampleFolder(sidecarOnly, pack), false, '.whale but no file of the pack');

    const fileOnly = path.join(tmp, 'file-only');
    touch(fileOnly, 'Welcome.md');
    assert.equal(isOurSampleFolder(fileOnly, pack), false, 'a pack file but no .whale');
  });

  it('brings an old-layout library up to date: untouched guides move, edited ones stay', async () => {
    const pack = samplePackFor('en');
    const byPath = (relative: string) => pack.files.find((file) => file.path === relative)!;
    const root = path.join(tmp, 'upgrade');
    const untouchedSource = path.join(root, 'Getting started', 'Welcome.md');
    const editedSource = path.join(root, 'Getting started', 'How tags work.md');
    // The earlier layout: both guides in their own folder, one of them edited
    // by the user, plus one pack file that proves the folder is ours.
    touch(root, '.whale/keep');
    touch(root, 'Projects/Apollo/Notes.md');
    fs.mkdirSync(path.dirname(untouchedSource), { recursive: true });
    fs.writeFileSync(untouchedSource, byPath('Welcome.md').content);
    fs.writeFileSync(editedSource, `${byPath('How tags work.md').content}\nEdited by the user.\n`);
    await writeSidecars([
      { filePath: untouchedSource, meta: { tags: ['legacy-untouched'], color: '#123456' } },
      { filePath: editedSource, meta: { tags: ['legacy-edited'] } },
    ]);

    const result = await upgradeSampleFolder(root, pack, 'en');

    // 11 of the 12 files were missing: one moves, the other nine plus the
    // fresh copy of the edited note are written.
    assert.deepEqual(result, { writtenCount: 10, movedCount: 1 });

    const movedTarget = path.join(root, 'Welcome.md');
    assert.equal(fs.readFileSync(movedTarget, 'utf8'), byPath('Welcome.md').content);
    assert.ok(!fs.existsSync(untouchedSource), 'the old copy is gone');
    // The sidecar travelled with the note: tags and color are the user's.
    assert.deepEqual(await readSidecar(movedTarget), { tags: ['legacy-untouched'], color: '#123456' });

    // The edited note is the user's: it stays where it is, untouched, and the
    // pack's current copy is written beside it.
    assert.equal(
      fs.readFileSync(editedSource, 'utf8'),
      `${byPath('How tags work.md').content}\nEdited by the user.\n`
    );
    assert.deepEqual(await readSidecar(editedSource), { tags: ['legacy-edited'] });
    const freshTarget = path.join(root, 'How tags work.md');
    assert.equal(fs.readFileSync(freshTarget, 'utf8'), byPath('How tags work.md').content);
    assert.ok(
      (await readSidecar(freshTarget))?.tags?.includes('sample'),
      'the fresh copy gets the pack metadata'
    );
    // Something of the user is still in the folder, so the folder stays.
    assert.ok(fs.existsSync(path.join(root, 'Getting started')), 'not emptied → kept');
    // Files that were present are never rewritten.
    assert.equal(
      fs.readFileSync(path.join(root, 'Projects', 'Apollo', 'Notes.md'), 'utf8'),
      'x'
    );
  });

  it('leaves an old guide and its tags together when the destination metadata is damaged', async () => {
    const pack = samplePackFor('en');
    const root = path.join(tmp, 'broken-guide-metadata');
    const source = path.join(root, 'Getting started', 'Welcome.md');
    const target = path.join(root, 'Welcome.md');
    const content = pack.files.find((file) => file.path === 'Welcome.md')!.content;
    touch(root, '.whale/wsd.json');
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, content);
    await writeSidecars([{ filePath: source, meta: { tags: ['mine'] } }]);
    await assert.rejects(upgradeSampleFolder(root, pack, 'en'));
    assert.ok(fs.existsSync(source), 'the previous guide must still be reachable by its original name');
    assert.equal(fs.readFileSync(source, 'utf8'), content);
    assert.deepEqual(await readSidecar(source), { tags: ['mine'] });
    assert.ok(!fs.existsSync(target));
    assert.equal(fs.readFileSync(path.join(root, '.whale', 'wsd.json'), 'utf8'), 'x');
  });

  it('keeps a replacement that arrives while reading the old guide for the last time', async (t) => {
    const pack = samplePackFor('en');
    const root = path.join(tmp, 'guide-replaced');
    const source = path.join(root, 'Getting started', 'Welcome.md');
    const target = path.join(root, 'Welcome.md');
    const content = pack.files.find((file) => file.path === 'Welcome.md')!.content;
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, content);
    await writeSidecars([{ filePath: source, meta: { tags: ['mine'] } }]);
    const read = fs.promises.readFile;
    let replaced = false;
    t.mock.method(fs.promises, 'readFile', async (...args: Parameters<typeof read>) => {
      const text = await read(...args);
      if (args[0] === source && fs.existsSync(target) && !replaced) {
        replaced = true;
        fs.unlinkSync(source);
        fs.writeFileSync(source, 'my new draft', { flag: 'wx' });
      }
      return text;
    });

    const upgrade = upgradeSampleFolder(root, pack, 'en');
    await assert.rejects(upgrade, /changed/);
    assert.equal(replaced, true);
    assert.equal(fs.readFileSync(source, 'utf8'), 'my new draft');
    assert.equal(fs.readFileSync(target, 'utf8'), content);
    assert.deepEqual(await readSidecar(source), { tags: ['mine'] });
  });

  for (const conflict of ['write failure', 'new tags', 'replaced target']) {
    it('keeps the old guide and tags on a destination ' + conflict, async (t) => {
      const pack = samplePackFor('en');
      const root = path.join(tmp, 'migration-' + conflict);
      const source = path.join(root, 'Getting started', 'Welcome.md');
      const target = path.join(root, 'Welcome.md');
      const content = pack.files.find((file) => file.path === 'Welcome.md')!.content;
      fs.mkdirSync(path.dirname(source), { recursive: true });
      fs.writeFileSync(source, content);
      await writeSidecars([{ filePath: source, meta: { tags: ['original'] } }]);
      if (conflict !== 'write failure') {
        const link = fs.promises.link;
        t.mock.method(fs.promises, 'link', async (...args: Parameters<typeof link>) => {
          await link(...args);
          if (args[1] !== target) return;
          if (conflict === 'new tags') {
            await writeSidecars([{ filePath: target, meta: { tags: ['new'] } }]);
          } else {
            fs.unlinkSync(target);
            fs.writeFileSync(target, 'another file', { flag: 'wx' });
          }
        });
      } else {
        const rename = fs.promises.rename;
        t.mock.method(fs.promises, 'rename', async (...args: Parameters<typeof rename>) => {
          if (args[1] === path.join(root, '.whale', 'wsd.json')) throw new Error('disk full');
          await rename(...args);
        });
      }
      await assert.rejects(upgradeSampleFolder(root, pack, 'en'), /changed|disk full/);
      assert.equal(fs.readFileSync(source, 'utf8'), content);
      assert.deepEqual(await readSidecar(source), { tags: ['original'] });
      if (conflict === 'new tags') assert.deepEqual(await readSidecar(target), { tags: ['new'] });
      if (conflict === 'replaced target') {
        assert.equal(fs.readFileSync(target, 'utf8'), 'another file');
        assert.equal(await readSidecar(target), null);
      }
    });
  }

  it('does not apply sample defaults to a replacement file with identical contents', async (t) => {
    const pack = samplePackFor('en');
    const root = path.join(tmp, 'replaced-before-seed');
    const file = path.join(root, pack.files[0].path);
    const link = fs.promises.link;
    t.mock.method(fs.promises, 'link', async (...args: Parameters<typeof link>) => {
      await link(...args);
      if (args[1] === file) {
        fs.renameSync(file, file + '.saved');
        fs.writeFileSync(file, pack.files[0].content, { flag: 'wx' });
      }
    });
    await assert.rejects(createSampleFolder(root, pack), /changed/);
    assert.equal(fs.readFileSync(file, 'utf8'), pack.files[0].content);
    assert.equal(await readSidecar(file), null);
  });

  for (const operation of ['create', 'upgrade']) {
    it('preserves a user edit made before the sample metadata batch during ' + operation, async (t) => {
      const pack = samplePackFor('en');
      const root = path.join(tmp, 'edited-during-' + operation);
      const filePath = path.join(root, pack.files[0].path);
      const meta = { tags: ['mine'], description: 'My own note' };
      const link = fs.promises.link;
      t.mock.method(fs.promises, 'link', async (...args: Parameters<typeof link>) => {
        await link(...args);
        if (args[1] === path.join(root, pack.files[1].path)) {
          await writeSidecars([{ filePath, meta }]);
        }
      });
      if (operation === 'create') await createSampleFolder(root, pack);
      else {
        fs.mkdirSync(root);
        await upgradeSampleFolder(root, pack, 'en');
      }
      assert.deepEqual(await readSidecar(filePath), meta);
    });
  }

  it('preserves both sets of tags when a deleted target and an old guide have metadata', async () => {
    const pack = samplePackFor('en');
    const root = path.join(tmp, 'guide-conflict');
    const source = path.join(root, 'Getting started', 'Welcome.md');
    const target = path.join(root, 'Welcome.md');
    const content = pack.files.find((file) => file.path === 'Welcome.md')!.content;
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, content);
    fs.writeFileSync(target, content);
    await writeSidecars([
      { filePath: source, meta: { tags: ['old'] } },
      { filePath: target, meta: { tags: ['mine'] } },
    ]);
    fs.unlinkSync(target);
    await upgradeSampleFolder(root, pack, 'en');
    assert.equal(fs.readFileSync(source, 'utf8'), content);
    assert.equal(fs.readFileSync(target, 'utf8'), content);
    assert.deepEqual(await readSidecar(source), { tags: ['old'] });
    assert.deepEqual(await readSidecar(target), { tags: ['mine'] });
  });

  it('removes the old guide folder once nothing of the user is left in it', async () => {
    const pack = samplePackFor('en');
    const root = path.join(tmp, 'upgrade-clean');
    touch(root, '.whale/keep');
    const sources = ['Welcome.md', 'How tags work.md'].map((name) =>
      path.join(root, 'Getting started', name)
    );
    fs.mkdirSync(path.dirname(sources[0]), { recursive: true });
    for (const [index, source] of sources.entries()) {
      fs.writeFileSync(source, pack.files.find((file) => file.path === path.basename(source))!.content);
      await writeSidecars([{ filePath: source, meta: { tags: [`legacy-${index}`] } }]);
    }

    const result = await upgradeSampleFolder(root, pack, 'en');
    assert.deepEqual(result, { writtenCount: 10, movedCount: 2 });
    assert.ok(!fs.existsSync(path.join(root, 'Getting started')), 'the emptied shell is removed');
    assert.deepEqual(
      await Promise.all(sources.map((source) => readSidecar(path.join(root, path.basename(source))))),
      [{ tags: ['legacy-0'] }, { tags: ['legacy-1'] }]
    );
  });

  for (const slot of ['root', '.whale', 'Projects', 'Getting started']) {
    it('refuses linked sample paths before changing anything: ' + slot, async () => {
      const pack = samplePackFor('en');
      const base = fs.mkdtempSync(path.join(tmp, 'link-'));
      const root = path.join(base, 'sample');
      const outside = path.join(base, 'elsewhere');
      fs.mkdirSync(outside);
      if (slot !== 'root') fs.mkdirSync(root);
      fs.symlinkSync(outside, slot === 'root' ? root : path.join(root, slot), 'junction');
      if (slot === 'root' || slot === '.whale') {
        touch(root, '.whale/keep');
        touch(root, 'Welcome.md');
        assert.throws(() => isOurSampleFolder(root, pack), /link|junction/);
      } else {
        await assert.rejects(upgradeSampleFolder(root, pack, 'en'), /link|junction/);
        assert.deepEqual(fs.readdirSync(outside), []);
        assert.deepEqual(fs.readdirSync(root), [slot]);
      }
    });
  }

  it('respects protected and read-only directories during sample creation and update', async (t) => {
    const root = fs.mkdtempSync(path.join(tmp, 'locked-'));
    const pack = samplePackFor('en');
    t.after(() => { setReadOnlyRoots([]); setProtectedDirs([]); });
    setReadOnlyRoots([root]);
    await assert.rejects(createSampleFolder(path.join(root, 'new'), pack), /read-only/);
    await assert.rejects(upgradeSampleFolder(root, pack, 'en'), /read-only/);
    setReadOnlyRoots([]);
    setProtectedDirs([root]);
    await assert.rejects(createSampleFolder(path.join(root, 'new'), pack), /Refused/);
    await assert.rejects(upgradeSampleFolder(root, pack, 'en'), /Refused/);
    assert.deepEqual(fs.readdirSync(root), []);
  });

  it('keeps unrelated files after a failed sample creation', async (t) => {
    const root = path.join(tmp, 'create-failed');
    const draft = path.join(root, 'user-draft.md');
    t.mock.method(fs.promises, 'link', async () => {
      fs.writeFileSync(draft, 'draft', { flag: 'wx' });
      throw new Error('disk full');
    });
    await assert.rejects(createSampleFolder(root, samplePackFor('en')), /disk full/);
    assert.equal(fs.readFileSync(draft, 'utf8'), 'draft');
  });

  it('never replaces a file added after planning an upgrade', async () => {
    const pack = samplePackFor('en');
    const root = path.join(tmp, 'upgrade-concurrent');
    fs.mkdirSync(root);
    const target = path.join(root, pack.files[1].path);
    const upgrade = upgradeSampleFolder(root, pack, 'en');
    fs.writeFileSync(target, 'user draft', { flag: 'wx' });
    await assert.rejects(upgrade, /EEXIST|already exists/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'user draft');
  });

  it('writes a deleted file again without touching the sidecar that outlived it', async () => {
    const pack = samplePackFor('en');
    const root = path.join(tmp, 'upgrade-deleted');
    fs.mkdirSync(root, { recursive: true });
    assert.deepEqual(await upgradeSampleFolder(root, pack, 'en'), { writtenCount: 12, movedCount: 0 });
    const notes = path.join(root, 'Projects', 'Apollo', 'Notes.md');
    await writeSidecars([{ filePath: notes, meta: { tags: ['mine'], color: '#abc123' } }]);
    fs.rmSync(notes);
    // Whatever the sidecar holds now (the user's tags and colour on top of what
    // the first write left) must survive the rewrite untouched.
    const sidecarBefore = await readSidecar(notes);

    const again = await upgradeSampleFolder(root, pack, 'en');
    assert.deepEqual(again, { writtenCount: 1, movedCount: 0 });
    assert.equal(fs.readFileSync(notes, 'utf8'), pack.files.find((file) => file.path === 'Projects/Apollo/Notes.md')!.content);
    assert.deepEqual(await readSidecar(notes), sidecarBefore);
    assert.deepEqual(sidecarBefore, { tags: ['mine'], color: '#abc123', description: sidecarBefore?.description });

    // Complete library: nothing to do, and the sidecars are left alone.
    assert.deepEqual(await upgradeSampleFolder(root, pack, 'en'), { writtenCount: 0, movedCount: 0 });
    assert.deepEqual(await readSidecar(notes), sidecarBefore);
  });
});
