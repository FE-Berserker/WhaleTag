/**
 * Sample-location reuse rule (docs/10 §18): a folder of the sample's name is
 * only reused when WhaleTag wrote it — in the current layout or an older one.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { samplePackFor } from '../../shared/sample-library';
import { readSidecar, writeSidecars } from '../sidecar';
import { isOurSampleFolder, upgradeSampleFolder } from './onboarding';

describe('isOurSampleFolder', () => {
  let tmp = '';
  before(() => {
    tmp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'whale-onboarding-'));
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
