import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TFunction } from 'i18next';

import type { WhaleLocation } from '../../../shared/ipc-types';
import { folderLabelText, nameProblemText, shareAddressFor, shareProblemText, statusLineText } from './text';

/** Keys stand for their texts. */
const t = ((key: string) => key) as unknown as TFunction;

const HOME: WhaleLocation = {
  id: 'loc-1',
  name: 'Home',
  path: 'C:\\Users\\me',
  type: 'local',
  isReadOnly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const MEDIA: WhaleLocation = { ...HOME, id: 'loc-2', name: 'Media', path: 'C:\\Media' };

describe('win-share-settings/text · problem wording', () => {
  it('words each problem of a shared folder with its own key', () => {
    assert.equal(shareProblemText(t, 'FolderRequired'), 'shareFolderRequired');
    assert.equal(shareProblemText(t, 'NameInvalid'), 'shareNameInvalid');
    assert.equal(shareProblemText(t, 'FolderTwice'), 'shareFolderTwice');
    assert.equal(shareProblemText(t, 'NameTwice'), 'shareNameTwice');
  });

  it('words each problem of a user name with its own key', () => {
    assert.equal(nameProblemText(t, 'Invalid'), 'shareUserInvalid');
    assert.equal(nameProblemText(t, 'Duplicate'), 'shareUserDuplicate');
  });
});

describe('win-share-settings/text · the line beside Apply', () => {
  it('says what the last apply did before it says that a share is missing', () => {
    assert.equal(statusLineText(t, 'applied', true), 'shareApplied');
    assert.equal(statusLineText(t, 'cancelled', true), 'shareCancelled');
    assert.equal(statusLineText(t, null, true), 'shareShareMissing');
    assert.equal(statusLineText(t, null, false), null, 'the standing hint stays');
  });
});

describe('win-share-settings/text · folderLabelText', () => {
  it('names a folder from its location, and a folder outside every location as is', () => {
    assert.equal(folderLabelText([HOME, MEDIA], 'C:\\Users\\me\\Docs\\A'), 'Home › Docs › A');
    assert.equal(folderLabelText([HOME, MEDIA], 'c:\\users\\me\\'), 'Home');
    assert.equal(folderLabelText([HOME, MEDIA], 'C:\\Media\\My Pics'), 'Media › My Pics');
    assert.equal(folderLabelText([HOME], 'C:\\Media\\My Pics'), 'C:\\Media\\My Pics');
    assert.equal(folderLabelText([HOME], ''), '');
    assert.equal(folderLabelText([], 'C:\\Media'), 'C:\\Media');
  });

  it('names a nested folder from the innermost location', () => {
    const inner: WhaleLocation = { ...HOME, id: 'loc-3', name: 'Docs', path: 'C:\\Users\\me\\Docs' };
    assert.equal(folderLabelText([HOME, inner], 'C:\\Users\\me\\Docs\\A'), 'Docs › A');
    assert.equal(folderLabelText([HOME, inner], 'C:\\Users\\me\\Photos'), 'Home › Photos');
  });
});

describe('win-share-settings/text · shareAddressFor', () => {
  it('is the address Windows would take, and null while there is none', () => {
    assert.equal(shareAddressFor('PC', 'Docs'), '\\\\PC\\Docs');
    assert.equal(shareAddressFor('PC', ' Docs '), '\\\\PC\\Docs');
    assert.equal(shareAddressFor(null, 'Docs'), null);
    assert.equal(shareAddressFor(undefined, 'Docs'), null);
    assert.equal(shareAddressFor('PC', ''), null);
    assert.equal(shareAddressFor('PC', 'bad:name'), null);
  });
});
