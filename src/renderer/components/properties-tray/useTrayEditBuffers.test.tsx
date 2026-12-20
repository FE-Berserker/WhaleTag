import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DirEntry } from '../../../shared/ipc-types';
import type { SidecarMeta } from '../../../shared/whale-meta';

type TestingLibrary = typeof import('@testing-library/react');
type BuffersModule = typeof import('./useTrayEditBuffers');
type Buffers = ReturnType<BuffersModule['useTrayEditBuffers']>;

interface HookProps {
  single: DirEntry | null;
  readOnly: boolean;
  descByName: Map<string, string>;
}

interface Options {
  single?: DirEntry | null;
  readOnly?: boolean;
  /** Descriptions by file path. */
  descriptions?: Record<string, string>;
  fail?: 'save' | 'rename';
}

interface Mounted {
  view: { result: { current: unknown } };
  saves: { entry: DirEntry; meta: SidecarMeta }[];
  renames: [string, string][];
  errors: string[];
  /** What a directory refresh does: new maps, same selection. */
  refresh: (descriptions: Record<string, string>) => void;
  select: (single: DirEntry | null) => void;
}

const require_ = createRequire(__filename);
let renderHook: TestingLibrary['renderHook'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let useTrayEditBuffers: BuffersModule['useTrayEditBuffers'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ renderHook, act, cleanup } = await import('@testing-library/react'));
  useTrayEditBuffers = require_('./useTrayEditBuffers').useTrayEditBuffers;
});
afterEach(() => cleanup());
after(() => cleanupDom?.());

function entry(name: string): DirEntry {
  return {
    name,
    path: `C:\\Files\\${name}`,
    isDirectory: false,
    isFile: true,
    size: 1,
    modified: '2026-12-01T00:00:00.000Z',
    extension: 'pdf',
  };
}

const a = entry('a.txt');
const other = entry('b.txt');
/** Carries its tags in its name, like every file in the default tagging mode. */
const report = entry('Report[trip].pdf');

function mount(options: Options = {}): Mounted {
  const saves: Mounted['saves'] = [];
  const renames: [string, string][] = [];
  const errors: string[] = [];
  const save = async (selected: DirEntry, meta: SidecarMeta) => {
    saves.push({ entry: selected, meta });
    if (options.fail === 'save') throw new Error('disk full');
  };
  const renameEntry = async (oldPath: string, newName: string) => {
    renames.push([oldPath, newName]);
    if (options.fail === 'rename') throw new Error('disk full');
  };
  const single = 'single' in options ? options.single ?? null : a;
  const base: HookProps = {
    single,
    readOnly: options.readOnly ?? false,
    descByName: new Map(Object.entries(options.descriptions ?? {})),
  };
  const view = renderHook(
    (props: HookProps) =>
      useTrayEditBuffers({
        ...props,
        save,
        renameEntry,
        onError: (msg: string) => errors.push(msg),
      }),
    { initialProps: base }
  );
  const rerender = view.rerender as (props: HookProps) => void;
  return {
    view,
    saves,
    renames,
    errors,
    refresh: (descriptions) =>
      act(() =>
        rerender({
          ...base,
          descByName: new Map(Object.entries(descriptions)),
        })
      ),
    select: (next) => act(() => rerender({ ...base, single: next })),
  };
}

const buffers = (m: Mounted): Buffers => m.view.result.current as Buffers;

async function run(
  m: Mounted,
  action: (b: Buffers) => void | Promise<void>
): Promise<void> {
  await act(async () => {
    await action(buffers(m));
  });
}

describe('useTrayEditBuffers', () => {
  it('loads the stored description and the clean name of the selected entry', () => {
    const m = mount({ single: report, descriptions: { [report.path]: 'a note' } });
    assert.equal(buffers(m).desc, 'a note');
    assert.equal(buffers(m).newName, 'Report.pdf');
    assert.equal(buffers(m).renaming, false);
  });

  it('keeps a typed description while the field has focus, and follows a refresh after it', async () => {
    const m = mount({ descriptions: { [a.path]: 'before' } });
    act(() => {
      buffers(m).handleDescFocus();
      buffers(m).setDesc('typed');
    });
    m.refresh({ [a.path]: 'refreshed' });
    assert.equal(buffers(m).desc, 'typed', 'the unsaved text wins');
    await run(m, (b) => b.handleDescBlur());
    assert.deepEqual(m.saves, [{ entry: a, meta: { description: 'typed' } }]);
    m.refresh({ [a.path]: 'elsewhere' });
    assert.equal(buffers(m).desc, 'elsewhere', 'the stored text wins again');
  });

  it('follows a refreshed description when the field is not being edited', () => {
    const m = mount({ descriptions: { [a.path]: 'before' } });
    act(() => buffers(m).setDesc('typed'));
    m.refresh({ [a.path]: 'refreshed' });
    assert.equal(buffers(m).desc, 'refreshed');
  });

  it('resets the buffers when the selection moves to another entry', () => {
    const m = mount({
      single: report,
      descriptions: { [report.path]: 'old', [other.path]: 'next' },
    });
    act(() => {
      buffers(m).setDesc('typed');
      buffers(m).handleRenameStart();
    });
    assert.equal(buffers(m).renaming, true);
    m.select(other);
    assert.equal(buffers(m).renaming, false);
    assert.equal(buffers(m).desc, 'next');
    assert.equal(buffers(m).newName, 'b.txt');
  });

  it('closes the rename when the selection becomes a multi-selection', () => {
    const m = mount({ single: report });
    act(() => buffers(m).handleRenameStart());
    assert.equal(buffers(m).renaming, true);
    m.select(null);
    assert.equal(buffers(m).renaming, false);
  });

  describe('the description', () => {
    it('saves the trimmed text, and only while it differs from the stored one', async () => {
      const m = mount({ descriptions: { [a.path]: 'old' } });
      act(() => buffers(m).setDesc('  new  '));
      await run(m, (b) => b.handleSaveDescription());
      assert.deepEqual(m.saves, [{ entry: a, meta: { description: 'new' } }]);
      m.refresh({ [a.path]: 'new' });
      await run(m, (b) => b.handleSaveDescription());
      assert.equal(m.saves.length, 1, 'the same text is not written twice');
    });

    it('ignores a difference that is only whitespace', async () => {
      const m = mount({ descriptions: { [a.path]: '' } });
      act(() => buffers(m).setDesc('   '));
      await run(m, (b) => b.handleSaveDescription());
      assert.deepEqual(m.saves, []);
    });

    it('reports a failed save instead of rejecting', async () => {
      const m = mount({ fail: 'save' });
      act(() => buffers(m).setDesc('new'));
      await run(m, (b) => b.handleSaveDescription());
      assert.deepEqual(m.errors, ['disk full']);
    });
  });

  describe('the inline rename', () => {
    it('starts with the name without its tags', () => {
      const m = mount({ single: report });
      act(() => buffers(m).handleRenameStart());
      assert.equal(buffers(m).renaming, true);
      assert.equal(buffers(m).newName, 'Report.pdf');
    });

    it('renames through the context with the trimmed name', async () => {
      const m = mount({ single: report });
      act(() => {
        buffers(m).handleRenameStart();
        buffers(m).setNewName('  Final.pdf ');
      });
      await run(m, (b) => b.handleRenameCommit());
      assert.deepEqual(m.renames, [[report.path, 'Final.pdf']]);
      assert.equal(buffers(m).renaming, false);
    });

    it('closes without renaming when the name did not change', async () => {
      const m = mount({ single: report });
      act(() => {
        buffers(m).handleRenameStart();
        buffers(m).setNewName(' Report.pdf ');
      });
      await run(m, (b) => b.handleRenameCommit());
      assert.deepEqual(m.renames, []);
      assert.equal(buffers(m).renaming, false);

      act(() => {
        buffers(m).handleRenameStart();
        buffers(m).setNewName('   ');
      });
      await run(m, (b) => b.handleRenameCommit());
      assert.deepEqual(m.renames, []);
      assert.equal(buffers(m).renaming, false);
    });

    it('reports a failed rename and puts the clean name back', async () => {
      const m = mount({ single: report, fail: 'rename' });
      act(() => {
        buffers(m).handleRenameStart();
        buffers(m).setNewName('Final.pdf');
      });
      await run(m, (b) => b.handleRenameCommit());
      assert.deepEqual(m.errors, ['disk full']);
      assert.equal(buffers(m).newName, 'Report.pdf');
      assert.equal(buffers(m).renaming, false);
    });

    it('does not rename on a read-only location', async () => {
      const m = mount({ single: report, readOnly: true });
      act(() => {
        buffers(m).handleRenameStart();
        buffers(m).setNewName('Final.pdf');
      });
      await run(m, (b) => b.handleRenameCommit());
      assert.deepEqual(m.renames, []);
    });
  });
});
