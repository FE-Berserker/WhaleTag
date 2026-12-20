import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import { createModuleInjector } from '../../test-support/module-cache';

type HeaderModule = typeof import('./EntryHeader');
type Props = ComponentProps<HeaderModule['EntryHeader']>;
type TestingLibrary = typeof import('@testing-library/react');
type Calls = Record<string, unknown[][]>;

const require_ = createRequire(__filename);
const injector = createModuleInjector(require_);
let EntryHeader: HeaderModule['EntryHeader'];
let render: TestingLibrary['render'];
let fireEvent: TestingLibrary['fireEvent'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, fireEvent, cleanup } = await import('@testing-library/react'));
  // The thumbnail is the file list's business; the header only places it.
  injector.inject('-/components/ThumbIcon', {
    __esModule: true,
    default: () => null,
  });
  EntryHeader = require_('./EntryHeader').EntryHeader;
});
afterEach(() => cleanup());
after(async () => {
  injector.restore();
  // Focusing an input makes jsdom post a selection update on a timer (the
  // auto-focused rename field here). Let it land while the window still exists.
  await new Promise((resolve) => setTimeout(resolve, 20));
  cleanupDom?.();
});

const t = ((key: string) => key) as unknown as TFunction;
const report: DirEntry = {
  name: 'Report[trip].pdf',
  path: 'C:\\Files\\Report[trip].pdf',
  isDirectory: false,
  isFile: true,
  size: 1,
  modified: '2026-12-01T00:00:00.000Z',
  extension: 'pdf',
};
const docs: DirEntry = {
  ...report,
  name: 'Docs',
  path: 'C:\\Files\\Docs',
  isDirectory: true,
  isFile: false,
  extension: '',
};

interface Mounted {
  view: ReturnType<TestingLibrary['render']>;
  calls: Calls;
}

function mount(over: Partial<Props> = {}): Mounted {
  const calls: Calls = {};
  const record =
    (name: string) =>
    (...args: unknown[]): void => {
      (calls[name] ??= []).push(args);
    };
  const props: Props = {
    single: report,
    thumbCache: new Map(),
    renaming: false,
    newName: '',
    readOnly: false,
    t,
    setRenaming: record('setRenaming') as Props['setRenaming'],
    setNewName: record('setNewName') as Props['setNewName'],
    handleRenameStart: record('start'),
    handleRenameCommit: (...args: unknown[]) => {
      record('commit')(...args);
      return Promise.resolve();
    },
    ...over,
  };
  return { view: render(<EntryHeader {...props} />), calls };
}

describe('EntryHeader', () => {
  it('shows the name without its tags, the kind, and the rename button', () => {
    const { view } = mount();
    view.getByText('Report.pdf');
    view.getByText('file');
    view.getByRole('button');
  });

  it('names a folder as such', () => {
    const { view } = mount({ single: docs });
    view.getByText('Docs');
    view.getByText('folder');
  });

  it('starts the rename from the button', () => {
    const { view, calls } = mount();
    fireEvent.click(view.getByRole('button', { name: 'rename' }));
    assert.equal(calls.start?.length, 1);
  });

  it('shows the clean name in a field while renaming, and hides the button', () => {
    const { view, calls } = mount({ renaming: true, newName: 'Report.pdf' });
    const field = view.getByRole('textbox');
    assert.equal((field as HTMLInputElement).value, 'Report.pdf');
    assert.ok(view.queryByRole('button') === null, 'no rename button while renaming');
    fireEvent.change(field, { target: { value: 'Final.pdf' } });
    assert.deepEqual(calls.setNewName, [['Final.pdf']]);
  });

  it('commits on Enter and on blur, but not while an IME is composing', () => {
    const { view, calls } = mount({ renaming: true, newName: 'Final.pdf' });
    const field = view.getByRole('textbox');
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    assert.equal(calls.commit?.length ?? 0, 0, 'the Enter that picks a candidate is not a commit');
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.blur(field);
    assert.equal(calls.commit?.length, 2);
  });

  it('puts the clean name back and closes the rename on Escape', () => {
    const { view, calls } = mount({ renaming: true, newName: 'Final.pdf' });
    fireEvent.keyDown(view.getByRole('textbox'), { key: 'Escape' });
    assert.deepEqual(calls.setRenaming, [[false]]);
    assert.deepEqual(calls.setNewName, [['Report.pdf']]);
    assert.equal(calls.commit?.length ?? 0, 0, 'Escape does not rename');
  });

  it('disables the field and the button on a read-only location', () => {
    const idle = mount({ readOnly: true });
    assert.ok((idle.view.getByRole('button', { name: 'rename' }) as HTMLButtonElement).disabled);
    cleanup();
    const editing = mount({ readOnly: true, renaming: true, newName: 'Report.pdf' });
    assert.ok((editing.view.getByRole('textbox') as HTMLInputElement).disabled);
  });
});
