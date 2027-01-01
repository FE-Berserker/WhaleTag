/**
 * Co-located tests for `useExternalFileDrop` (OS-file drop target).
 *
 * react-dnd memoizes the drop spec by its dependency array and invokes
 * `drop` / `canDrop` from THAT closure. jsdom cannot drive the HTML5
 * backend's drag pipeline (see GalleryView.test.tsx), so `useDrop` is replaced
 * by a faithful fake that applies the SAME memo semantics
 * (`useMemo(factory, deps)`) and hands the resulting spec to the test — which
 * is exactly the surface where the stale-closure bug lived: a spec memoized
 * in list view kept a frozen `viewMode` after the user switched to task view.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import { createModuleInjector } from '../../test-support/module-cache';
import { useMemo } from 'react';

type TestingLibrary = typeof import('@testing-library/react');
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let render: TestingLibrary['render'];

type HookModule = typeof import('./useExternalFileDrop');
type Hook = HookModule['useExternalFileDrop'];
type Options = Parameters<Hook>[0];

interface FakeSpec {
  canDrop: () => boolean;
  drop: (item: { files: File[] }, monitor: FakeMonitor) => void;
  collect: (monitor: FakeMonitor) => unknown;
}

/**
 * What the drop spec asks the dnd-core monitor. `shallowOver` is what
 * `isOver({ shallow: true })` answers — "is this the innermost target under
 * the pointer" — and every call is recorded so the options are asserted too.
 */
interface FakeMonitor {
  isOver: (options?: { shallow?: boolean }) => boolean;
  canDrop: () => boolean;
  didDrop: () => boolean;
}

const require_ = createRequire(__filename);
const { inject, restore } = createModuleInjector(require_);
let cleanupDom: (() => void) | undefined;
let useExternalFileDrop: Hook;
/** The most recent drop spec react-dnd would hold (memoized by deps). */
let latestSpec: FakeSpec | null = null;
/** Options of every `isOver` call the last render's `collect` made. */
let isOverCalls: Array<{ shallow?: boolean } | undefined> = [];
let innermostUnderPointer = false;
let dropAlreadyHandled = false;
/** `isFileOver` of the most recent render. */
let lastIsFileOver: boolean | null = null;

const fakeMonitor: FakeMonitor = {
  isOver: (options) => {
    isOverCalls.push(options);
    return options?.shallow ? innermostUnderPointer : true;
  },
  canDrop: () => true,
  didDrop: () => dropAlreadyHandled,
};

const importCalls: Array<{ files: File[]; tagToApply: string | null }> = [];
let importResult: { copied: number; errors: string[]; metadataFailures?: string[]; tagWriteFailures?: string[] } = {
  copied: 1,
  errors: [],
};
let importError: Error | null = null;
const notices: Array<[string, string | undefined]> = [];
// The hook takes the real i18next `t`; the stub only echoes key + options.
const t = ((key: string, opts?: Record<string, unknown>) =>
  `${key}:${JSON.stringify(opts ?? {})}`) as unknown as Options['t'];

function Probe(props: Partial<Options>) {
  const { isFileOver } = useExternalFileDrop({
    viewMode: 'list',
    currentDirectoryPath: '/root',
    readOnly: false,
    importExternalFiles: async (files, options) => {
      importCalls.push({ files, tagToApply: options?.tagToApply ?? null });
      if (importError) throw importError;
      return importResult;
    },
    showNotice: (text, severity) => notices.push([text, severity]),
    t,
    ...props,
  });
  lastIsFileOver = isFileOver;
  return null;
}

before(async () => {
  cleanupDom = globalJsdom();
  ({ act, cleanup, render } = await import('@testing-library/react'));
  inject('react-dnd', {
    useDrop: (factory: () => unknown, deps: unknown[]) => {
      // Same memo semantics as react-dnd's useDrop: the spec lives exactly as
      // long as `deps` does, and its closures see only that render's values.
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the array IS the argument react-dnd received
      const spec = useMemo(factory, deps as React.DependencyList) as FakeSpec;
      latestSpec = spec;
      // react-dnd runs `collect` on every render of the component; mirror
      // that, so the hook's `isFileOver` follows the fake monitor.
      const collected = spec.collect(fakeMonitor) as { isFileOver: boolean };
      return [collected, (node: unknown) => node];
    },
  });
  const hookId = require_.resolve('./useExternalFileDrop');
  delete require_.cache[hookId];
  ({ useExternalFileDrop } = require_('./useExternalFileDrop') as HookModule);
});

after(() => {
  restore();
  cleanupDom?.();
});

afterEach(() => {
  cleanup();
  latestSpec = null;
  isOverCalls = [];
  innermostUnderPointer = false;
  dropAlreadyHandled = false;
  lastIsFileOver = null;
  importCalls.length = 0;
  importError = null;
  importResult = { copied: 1, errors: [] };
  notices.length = 0;
});

async function dropOnce(): Promise<void> {
  assert.ok(latestSpec, 'useDrop must have produced a spec');
  const file = new File(['hello'], 'note.txt', { type: 'text/plain' });
  await act(async () => {
    latestSpec!.drop({ files: [file] }, fakeMonitor);
  });
}

describe('useExternalFileDrop', () => {
  it('task-view drops stamp the today period even when the spec was memoized in list view', async () => {
    // Memoized here: deps are [readOnly, currentDirectoryPath], neither of
    // which changes on a list → task switch. Before the latest-ref fix the
    // spec kept `viewMode: 'list'` and the drop imported WITHOUT a period tag,
    // so the file never reached the Gantt timeline.
    const view = render(<Probe viewMode="list" />);
    const specAtList = latestSpec;
    view.rerender(<Probe viewMode="task" />);
    assert.equal(latestSpec, specAtList, 'deps unchanged → react-dnd keeps the spec');

    await dropOnce();
    assert.equal(importCalls.length, 1);
    assert.equal(importCalls[0].tagToApply !== null, true, 'period tag applied in task view');
    // periodTagFromRange for a single day → `<today>-<today>`.
    assert.match(String(importCalls[0].tagToApply), /^\d{8}-\d{8}$/);
    assert.deepEqual(notices, [['importedItems:{"count":1}', 'success']]);
  });

  it('list-view drops carry NO period tag even after a visit to task view', async () => {
    const view = render(<Probe viewMode="task" />);
    view.rerender(<Probe viewMode="list" />);

    await dropOnce();
    assert.equal(importCalls.length, 1);
    assert.equal(importCalls[0].tagToApply, null);
  });

  it('does not announce success when metadata copying or stamping failed', async () => {
    render(<Probe viewMode="list" />);
    importResult = { copied: 1, errors: [], metadataFailures: ['a.txt'] };
    await dropOnce();
    importResult = { copied: 1, errors: [], tagWriteFailures: ['a.txt'] };
    await dropOnce();
    assert.deepEqual(notices, []);
  });

  it('announces only a clean import; anything else is importExternalFiles\' message', async () => {
    // `importExternalFiles` reports every failed or skipped file on the app
    // notice host itself (docs/19 P3-37). A partial outcome therefore gets
    // no success toast here: a real drag showed a green "Copied 1 item here"
    // stacked under the orange "…but 1 wasn't" warning (docs/19 P3-38).
    render(<Probe viewMode="list" />);
    importResult = { copied: 0, errors: ['EEXIST: a.txt'] };
    await dropOnce();
    importError = new Error('boom');
    await dropOnce();
    assert.ok(notices.length === 0, 'no snackbar message for a failed or rejected import');

    importError = null;
    importResult = { copied: 1, errors: ['EPERM: locked.txt'] };
    await dropOnce();
    assert.ok(notices.length === 0, 'a partial import gets no success toast');

    // One of two dropped items had no file behind it (skipped by the
    // preload): also reported by importExternalFiles, also not a clean copy.
    importResult = { copied: 1, errors: [] };
    await act(async () => {
      latestSpec!.drop({ files: [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')] }, fakeMonitor);
    });
    assert.ok(notices.length === 0, 'a skipped item gets no success toast either');

    importResult = { copied: 2, errors: [] };
    await act(async () => {
      latestSpec!.drop({ files: [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')] }, fakeMonitor);
    });
    assert.deepEqual(notices, [['importedItems:{"count":2}', 'success']], 'a clean import is announced');
    assert.equal(importCalls.length, 5, 'every drop still reached the import');
  });

  it('does not import again when a nested target already handled the drop', async () => {
    // dnd-core runs `drop` on every target under the pointer, innermost
    // first, and a column / quadrant / lane is inside this target. Without
    // this check one real drag onto a Kanban column started two imports of
    // the same files (docs/19 P3-38).
    render(<Probe viewMode="task" />);
    dropAlreadyHandled = true;
    await dropOnce();
    assert.equal(importCalls.length, 0, 'the inner target owns the drop');

    dropAlreadyHandled = false;
    await dropOnce();
    assert.equal(importCalls.length, 1, 'a drop on this target itself still imports');
  });

  it('shows the overlay only while it is the innermost target under the pointer', () => {
    render(<Probe viewMode="task" />);
    assert.deepEqual(isOverCalls, [{ shallow: true }], 'isOver is asked shallowly');
    assert.equal(lastIsFileOver, false, 'a column is under the pointer: no overlay');

    isOverCalls = [];
    innermostUnderPointer = true;
    render(<Probe viewMode="task" />);
    assert.equal(lastIsFileOver, true, 'empty file area: the overlay shows');
  });

  it('ignores empty drops and drops without a current directory', async () => {
    render(<Probe viewMode="list" />);
    await act(async () => {
      latestSpec!.drop({ files: [] }, fakeMonitor);
    });
    assert.equal(importCalls.length, 0);
  });

  it('canDrop follows the latest readOnly flag', () => {
    const view = render(<Probe readOnly={false} />);
    assert.equal(latestSpec!.canDrop(), true);
    view.rerender(<Probe readOnly />);
    assert.equal(latestSpec!.canDrop(), false, 'read-only locations refuse drops');
  });
});
