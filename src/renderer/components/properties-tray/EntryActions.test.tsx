import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TFunction } from 'i18next';

import type { DirEntry } from '../../../shared/ipc-types';
import { createModuleInjector } from '../../test-support/module-cache';

type ActionsModule = typeof import('./EntryActions');
type TestingLibrary = typeof import('@testing-library/react');
type Calls = Record<string, unknown[][]>;

const t = ((key: string) => key) as unknown as TFunction;

const require_ = createRequire(__filename);
const injector = createModuleInjector(require_);
let EntryActions: ActionsModule['EntryActions'];
let render: TestingLibrary['render'];
let fireEvent: TestingLibrary['fireEvent'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, fireEvent, cleanup } = await import('@testing-library/react'));
  EntryActions = require_('./EntryActions').EntryActions;
});
afterEach(() => cleanup());
after(() => {
  injector.restore();
  cleanupDom?.();
});

const report: DirEntry = {
  name: 'Report.pdf',
  path: 'C:\\Files\\Report.pdf',
  isDirectory: false,
  isFile: true,
  size: 1,
  modified: '2026-12-01T00:00:00.000Z',
  extension: 'pdf',
};

function mount(readOnly = false) {
  const calls: Calls = {};
  const record =
    (name: string) =>
    (...args: unknown[]): void => {
      (calls[name] ??= []).push(args);
    };
  const view = render(
    <EntryActions
      single={report}
      readOnly={readOnly}
        t={t}
      onOpen={record('open')}
      onDelete={record('delete')}
    />
  );
  return { view, calls };
}

describe('EntryActions', () => {
  it('opens and deletes the selected entry from its two buttons', () => {
    const { view, calls } = mount();
    fireEvent.click(view.getByRole('button', { name: 'open' }));
    assert.deepEqual(calls.open, [[report]]);
    fireEvent.click(view.getByRole('button', { name: 'delete' }));
    assert.deepEqual(calls.delete, [[report]]);
  });

  it('keeps open but disables delete on a read-only location', () => {
    const { view } = mount(true);
    assert.ok((view.getByRole('button', { name: 'delete' }) as HTMLButtonElement).disabled);
    assert.ok(!(view.getByRole('button', { name: 'open' }) as HTMLButtonElement).disabled);
  });
});
