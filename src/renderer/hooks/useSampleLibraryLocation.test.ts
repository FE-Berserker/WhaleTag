/**
 * The sample library is recognised among the locations by its folder name,
 * in every pack language and under its UI language first (docs/10 §18).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { WhaleLocation } from '../../shared/ipc-types';
import { SAMPLE_LOCALES, samplePackFor } from '../../shared/sample-library';
import { CASE_INSENSITIVE_FS } from '../services/path-util';
import { findSampleLibraryLocation } from './useSampleLibraryLocation';

const home = process.platform === 'win32' ? 'C:\\Users\\me' : '/users/me';
const join = (...parts: string[]) =>
  home.endsWith('\\') ? parts.join('\\') : parts.join('/');

function location(id: string, path: string): WhaleLocation {
  return {
    id,
    name: id,
    path,
    type: 'local',
    isReadOnly: false,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('findSampleLibraryLocation', () => {
  it('is null until the sample library is one of the locations', () => {
    assert.equal(findSampleLibraryLocation([]), null);
    assert.equal(findSampleLibraryLocation([location('docs', join(home, 'Documents'))]), null);
  });

  it('matches the pack folder of every language, whatever the location is named', () => {
    for (const locale of SAMPLE_LOCALES) {
      const path = join(home, 'Libraries', samplePackFor(locale).folderName);
      const found = findSampleLibraryLocation(
        [location('docs', join(home, 'Documents')), location('l2', path)],
        'en'
      );
      assert.ok(found, locale);
      assert.equal(found.location.id, 'l2');
      assert.equal(found.locale, locale);
    }
  });

  it('prefers the library in the UI language when several exist', () => {
    const en = location('en', join(home, 'WhaleTag Sample'));
    const zh = location('zh', join(home, 'WhaleTag 示例'));
    assert.equal(findSampleLibraryLocation([zh, en], 'zh')?.location.id, 'zh');
    assert.equal(findSampleLibraryLocation([zh, en], 'en')?.location.id, 'en');
    // Without a UI language the packs are tried in their own order.
    assert.equal(findSampleLibraryLocation([zh, en])?.location.id, 'en');
  });

  it('ignores folder-name case only on case-insensitive file systems', () => {
    const found = findSampleLibraryLocation([location('l', join(home, 'whaletag sample'))]);
    assert.equal(found !== null, CASE_INSENSITIVE_FS);
  });
});
