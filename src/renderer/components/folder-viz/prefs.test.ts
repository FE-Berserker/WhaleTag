/**
 * Per-location FolderViz prefs: the validated read (a miss, broken storage and
 * values outside the four chart types all yield null) and the best-effort
 * write under the documented localStorage key.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { loadFolderVizPrefs, saveFolderVizPrefs } from './prefs';

let cleanupDom: (() => void) | undefined;

before(() => {
  cleanupDom = globalJsdom();
});

afterEach(() => {
  localStorage.clear();
});

after(() => cleanupDom?.());

describe('loadFolderVizPrefs', () => {
  it('returns null when nothing was saved for the location', () => {
    saveFolderVizPrefs('loc-1', { vizType: 'radial' });
    assert.equal(loadFolderVizPrefs('loc-2'), null, 'prefs are keyed by location');
  });

  it('round-trips every chart type', () => {
    for (const vizType of ['tree', 'radial', 'treemap', 'sunburst'] as const) {
      saveFolderVizPrefs('loc-1', { vizType });
      assert.deepEqual(loadFolderVizPrefs('loc-1'), { vizType });
    }
  });

  it('writes the documented key and shape', () => {
    saveFolderVizPrefs('loc-1', { vizType: 'radial' });
    assert.equal(localStorage.getItem('whale.folderViz.loc-1'), '{"vizType":"radial"}');
  });

  it('rejects values outside the four chart types', () => {
    localStorage.setItem('whale.folderViz.loc-1', JSON.stringify({ vizType: 'bogus' }));
    assert.equal(loadFolderVizPrefs('loc-1'), null);
    localStorage.setItem('whale.folderViz.loc-1', JSON.stringify({ vizType: 5 }));
    assert.equal(loadFolderVizPrefs('loc-1'), null);
  });

  it('treats missing, broken and non-object storage as a miss', () => {
    assert.equal(loadFolderVizPrefs('loc-1'), null);
    localStorage.setItem('whale.folderViz.loc-1', '{not json');
    assert.equal(loadFolderVizPrefs('loc-1'), null);
    localStorage.setItem('whale.folderViz.loc-1', JSON.stringify('radial'));
    assert.equal(loadFolderVizPrefs('loc-1'), null);
    localStorage.setItem('whale.folderViz.loc-1', JSON.stringify({ maxDepth: 3 }));
    assert.equal(loadFolderVizPrefs('loc-1'), null);
  });
});
