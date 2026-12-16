import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'os';

import { isTrashAvailable, setDriveTypeQueryForTests } from './trash-support';

/**
 * Windows-only semantics (every other platform answers `true` without looking).
 * The CIM query is replaced per test so nothing spawns PowerShell, except in
 * the one test that exercises the real query against the system drive.
 */
const win32 = process.platform === 'win32';

/** Installs a counting query keyed by drive letter and returns the counter. */
function stubDriveTypes(types: Record<string, number | Error>) {
  const asked: string[] = [];
  setDriveTypeQueryForTests(async (drive) => {
    asked.push(drive);
    const type = types[drive];
    if (type === undefined) return 0; // unknown
    if (type instanceof Error) throw type;
    return type;
  });
  return asked;
}

describe('trash-support isTrashAvailable', { skip: !win32 }, () => {
  it('refuses removable, network and optical drives; keeps fixed and RAM disks', async () => {
    stubDriveTypes({ 'E:': 2, 'M:': 4, 'D:': 5, 'C:': 3, 'R:': 6 });
    assert.equal(await isTrashAvailable('E:\\photos\\a.jpg'), false, 'removable');
    assert.equal(await isTrashAvailable('M:\\share\\doc.txt'), false, 'network');
    assert.equal(await isTrashAvailable('D:\\movie.mp4'), false, 'cd-rom');
    assert.equal(await isTrashAvailable('C:\\Users\\me\\file.txt'), true, 'fixed');
    assert.equal(await isTrashAvailable('R:\\ram.txt'), true, 'ram disk');
  });

  it('refuses UNC paths without asking anything', async () => {
    const asked = stubDriveTypes({ 'C:': 3 });
    assert.equal(await isTrashAvailable('\\\\server\\share\\file.txt'), false);
    assert.equal(await isTrashAvailable('\\\\?\\C:\\odd.txt'), false);
    assert.deepEqual(asked, []);
  });

  it('answers "available" when the drive type cannot be determined, and asks again next time', async () => {
    // A failed query must not be mistaken for "no bin": that would turn every
    // delete on such a machine into a real permanent delete.
    const asked = stubDriveTypes({ 'C:': new Error('PowerShell blocked by policy') });
    assert.equal(await isTrashAvailable('C:\\a.txt'), true);
    assert.equal(await isTrashAvailable('C:\\b.txt'), true);
    assert.equal(asked.length, 2, 'a failed query is not cached');

    const asked2 = stubDriveTypes({}); // DriveType 0 → unknown
    assert.equal(await isTrashAvailable('C:\\a.txt'), true);
    assert.equal(await isTrashAvailable('C:\\b.txt'), true);
    assert.equal(asked2.length, 2, 'unknown is not cached either');
  });

  it('does not cache "no root directory" — an empty card slot may hold a stick later', async () => {
    const asked = stubDriveTypes({});
    setDriveTypeQueryForTests(async (drive) => {
      asked.push(drive);
      return asked.length === 1 ? 1 : 2;
    });
    assert.equal(await isTrashAvailable('E:\\x'), true, 'no media yet');
    assert.equal(await isTrashAvailable('E:\\x'), false, 'stick inserted since');
  });

  it('queries each drive letter once, upper-cased, and shares the in-flight answer', async () => {
    const asked = stubDriveTypes({ 'C:': 3, 'E:': 2 });
    const answers = await Promise.all([
      isTrashAvailable('c:\\one.txt'),
      isTrashAvailable('C:\\two.txt'),
      isTrashAvailable('e:\\three.txt'),
    ]);
    assert.deepEqual(answers, [true, true, false]);
    assert.deepEqual(asked.sort(), ['C:', 'E:']);
  });

  it('asks the real CIM query for the system drive (fixed) once per process', async () => {
    setDriveTypeQueryForTests(null);
    assert.equal(await isTrashAvailable(os.tmpdir()), true);
  });
});

describe('trash-support on other platforms', { skip: win32 }, () => {
  it('always answers available without querying', async () => {
    const asked = stubDriveTypes({ 'C:': 2 });
    assert.equal(await isTrashAvailable('/mnt/usb/photo.jpg'), true);
    assert.deepEqual(asked, []);
  });
});
