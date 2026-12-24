import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import globalJsdom from 'global-jsdom';

let cleanupDom: () => void;
let shouldFocusFileListContainer: typeof import('./focus').shouldFocusFileListContainer;

before(async () => {
  cleanupDom = globalJsdom();
  ({ shouldFocusFileListContainer } = await import('./focus'));
});

after(() => cleanupDom());

describe('file list container focus', () => {
  it('keeps blank-area mouse focus behavior', () => {
    const blank = document.createElement('div');
    assert.equal(shouldFocusFileListContainer(blank), true);
    assert.equal(shouldFocusFileListContainer(null), true);
  });

  it('does not steal focus from inputs or portaled listbox options', () => {
    const input = document.createElement('input');
    const listbox = document.createElement('ul');
    listbox.setAttribute('role', 'listbox');
    const option = document.createElement('li');
    option.setAttribute('role', 'option');
    listbox.append(option);
    assert.equal(shouldFocusFileListContainer(input), false);
    assert.equal(shouldFocusFileListContainer(option), false);
    assert.equal(shouldFocusFileListContainer(listbox), false);
  });

  it('does not steal focus from Select comboboxes or toolbar buttons', () => {
    const combobox = document.createElement('div');
    combobox.setAttribute('role', 'combobox');
    const button = document.createElement('button');
    const icon = document.createElement('span');
    button.append(icon);
    assert.equal(shouldFocusFileListContainer(combobox), false);
    assert.equal(shouldFocusFileListContainer(button), false);
    assert.equal(shouldFocusFileListContainer(icon), false);
  });
});
