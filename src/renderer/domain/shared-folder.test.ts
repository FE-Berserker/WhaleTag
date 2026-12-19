import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { WhaleLocation } from '../../shared/ipc-types';
import {
  isInsideLocation,
  locationContaining,
  sharedFolderSegments,
} from './shared-folder';

const home: WhaleLocation = {
  id: 'loc-1',
  name: 'Home',
  path: 'C:\\Users\\me',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const drive: WhaleLocation = { ...home, id: 'loc-2', name: 'Data', path: 'D:\\' };

const work: WhaleLocation = { ...home, id: 'loc-3', name: 'Work', path: '/home/me/work' };

describe('shared-folder domain helpers', () => {
  it('isInsideLocation accepts the root, children and other casings, rejects siblings', () => {
    assert.equal(isInsideLocation(home, 'C:\\Users\\me'), true);
    assert.equal(isInsideLocation(home, 'C:\\Users\\me\\'), true);
    assert.equal(isInsideLocation(home, 'C:\\Users\\me\\Photos\\My Pics'), true);
    assert.equal(isInsideLocation(home, 'c:\\users\\ME\\photos'), true);
    assert.equal(isInsideLocation(home, 'C:\\Users\\mephotos'), false);
    assert.equal(isInsideLocation(home, 'C:\\Users'), false);
    assert.equal(isInsideLocation(home, ''), false);
    // A bare drive root is a location too.
    assert.equal(isInsideLocation(drive, 'D:\\Media'), true);
    assert.equal(isInsideLocation(drive, 'E:\\Media'), false);
    // POSIX paths work the same way.
    assert.equal(isInsideLocation(work, '/home/me/work/src'), true);
    assert.equal(isInsideLocation(work, '/home/me/workshop'), false);
  });

  it('locationContaining picks the innermost match or nothing', () => {
    const photos: WhaleLocation = { ...home, id: 'loc-4', name: 'Photos', path: 'C:\\Users\\me\\Photos' };
    assert.equal(locationContaining([home, photos], 'C:\\Users\\me\\Photos\\2026')?.id, 'loc-4');
    assert.equal(locationContaining([photos, home], 'C:\\Users\\me\\Photos\\2026')?.id, 'loc-4');
    assert.equal(locationContaining([home], 'C:\\Users\\me\\Docs')?.id, 'loc-1');
    assert.equal(locationContaining([home, work], 'C:\\Windows'), null);
    assert.equal(locationContaining([], 'C:\\Windows'), null);
  });

  it('sharedFolderSegments names the location and each subfolder', () => {
    assert.deepEqual(sharedFolderSegments(home, 'C:\\Users\\me'), ['Home']);
    assert.deepEqual(sharedFolderSegments(home, 'C:\\Users\\me\\Photos\\My Pics'), [
      'Home',
      'Photos',
      'My Pics',
    ]);
    assert.deepEqual(sharedFolderSegments(drive, 'D:\\Media\\Clips'), ['Data', 'Media', 'Clips']);
    assert.deepEqual(sharedFolderSegments(work, '/home/me/work/a/b'), ['Work', 'a', 'b']);
    assert.equal(sharedFolderSegments(home, 'C:\\Windows'), null);
  });
});
