/**
 * Co-located tests for the notice state + reporter extracted from
 * `FileList.tsx` into `file-list/useFileListNotice.ts` (P2 FileList split):
 * the severity is decided at the call site (error by default), never inferred
 * from the text, and the reporter keeps its identity across renders.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  useFileListNotice,
  type ShowNotice,
} from './useFileListNotice';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];
let cleanupDom: (() => void) | undefined;

interface Seen {
  notice: ReturnType<typeof useFileListNotice>['notice'];
  setNotice: ReturnType<typeof useFileListNotice>['setNotice'];
  showNotice: ShowNotice | null;
}

function Probe({ seen }: { seen: Seen }) {
  const { notice, setNotice, showNotice } = useFileListNotice();
  seen.notice = notice;
  seen.setNotice = setNotice;
  seen.showNotice = showNotice;
  return null;
}

function mount() {
  const seen: Seen = { notice: null, setNotice: () => undefined, showNotice: null };
  const view = render(<Probe seen={seen} />);
  const current = () => {
    if (!seen.showNotice) throw new Error('hook not rendered');
    return seen;
  };
  return { view, seen, current };
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

describe('useFileListNotice', () => {
  it('starts without a notice', () => {
    const { current } = mount();
    assert.equal(current().notice, null);
  });

  it('reports an error by default', () => {
    const { current } = mount();
    act(() => current().showNotice!('boom'));
    assert.deepEqual(current().notice, { text: 'boom', severity: 'error' });
  });

  it('carries the severity and the options through', () => {
    const { current } = mount();
    act(() =>
      current().showNotice!('moved to trash', 'success', { openTrash: true })
    );
    assert.deepEqual(current().notice, {
      text: 'moved to trash',
      severity: 'success',
      openTrash: true,
    });
    act(() =>
      current().showNotice!('backed up', 'info', { backupPath: 'C:\\b.json' })
    );
    assert.deepEqual(current().notice, {
      text: 'backed up',
      severity: 'info',
      backupPath: 'C:\\b.json',
    });
  });

  it('clears through setNotice and keeps the reporter identical', () => {
    const { view, seen, current } = mount();
    const first = current().showNotice;
    act(() => current().setNotice({ text: 'x', severity: 'warning' }));
    assert.deepEqual(current().notice, { text: 'x', severity: 'warning' });
    act(() => current().setNotice(null));
    assert.equal(current().notice, null);
    view.rerender(<Probe seen={seen} />);
    assert.equal(current().showNotice, first);
  });
});
