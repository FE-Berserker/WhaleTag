import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactNode } from 'react';
import type { Action } from 'redux';

import type { DirEntry } from '../../../shared/ipc-types';
import type { SidecarMeta } from '../../../shared/whale-meta';
import {
  isAnyDateShapeTag,
  QUADRANT_VALUES,
  resolveInputTag,
} from '../../../shared/smart-tags';

type TestingLibrary = typeof import('@testing-library/react');
type ReactRedux = typeof import('react-redux');
type Redux = typeof import('redux');
type ActionsModule = typeof import('./useTagActions');
type Actions = ReturnType<ActionsModule['useTagActions']>;

interface Update {
  entry: DirEntry;
  meta: SidecarMeta;
}

interface HookProps {
  entries: DirEntry[];
  readOnly: boolean;
  tagsByName: Map<string, string[]>;
  descByName: Map<string, string>;
}

interface Options {
  entries?: DirEntry[];
  readOnly?: boolean;
  /** Tags by file name. */
  tags?: Record<string, string[]>;
  /** Descriptions by file name. */
  descriptions?: Record<string, string>;
  /** `settings.tagColors`. */
  tagColors?: Record<string, string>;
  fail?: 'save' | 'saveMany';
}

interface Mounted {
  view: { result: { current: unknown } };
  saves: Update[];
  batches: Update[][];
  errors: string[];
  colors: { tag: string; color: string | null }[];
}

const require_ = createRequire(__filename);
let renderHook: TestingLibrary['renderHook'];
let act: TestingLibrary['act'];
let cleanup: TestingLibrary['cleanup'];
let Provider: ReactRedux['Provider'];
let createStore: Redux['createStore'];
let useTagActions: ActionsModule['useTagActions'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ renderHook, act, cleanup } = await import('@testing-library/react'));
  ({ Provider } = await import('react-redux'));
  ({ createStore } = await import('redux'));
  useTagActions = require_('./useTagActions').useTagActions;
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
    extension: 'txt',
  };
}

const a = entry('a.txt');
const b = entry('b.txt');

function mount(options: Options = {}): Mounted {
  const tagsByName = new Map(
    Object.entries(options.tags ?? {}).map(([name, tags]) => [
      entry(name).path,
      tags,
    ])
  );
  const descByName = new Map(
    Object.entries((options.descriptions ?? {}) as Record<string, string>).map(
      ([name, desc]) => [entry(name).path, desc]
    )
  );
  const saves: Update[] = [];
  const batches: Update[][] = [];
  const errors: string[] = [];
  const colors: { tag: string; color: string | null }[] = [];

  const save = async (selected: DirEntry, meta: SidecarMeta) => {
    saves.push({ entry: selected, meta });
    if (options.fail === 'save') throw new Error('disk full');
  };
  const saveMany = async (updates: Update[]) => {
    batches.push(updates);
    if (options.fail === 'saveMany') throw new Error('disk full');
  };

  interface State {
    settings: { tagColors: Record<string, string> };
  }
  const initial: State = { settings: { tagColors: options.tagColors ?? {} } };
  const store = createStore(
    (state: State | undefined, action: Action<string> & { payload?: unknown }): State => {
      const payload = action.payload as
        | { tag?: unknown; color?: unknown }
        | undefined;
      if (payload && typeof payload.tag === 'string') {
        colors.push({
          tag: payload.tag,
          color: typeof payload.color === 'string' ? payload.color : null,
        });
      }
      return state ?? initial;
    }
  );

  const view = renderHook(
    (props: HookProps) =>
      useTagActions({
        ...props,
        save,
        saveMany,
        onError: (msg: string) => errors.push(msg),
      }),
    {
      initialProps: {
        entries: options.entries ?? [a],
        readOnly: options.readOnly ?? false,
        tagsByName,
        descByName,
      },
      wrapper: ({ children }: { children: ReactNode }) => (
        <Provider store={store}>{children}</Provider>
      ),
    }
  );
  return { view, saves, batches, errors, colors };
}

async function run(
  mounted: Mounted,
  action: (actions: Actions) => Promise<void>
): Promise<void> {
  await act(async () => {
    await action(mounted.view.result.current as Actions);
  });
}

describe('useTagActions', () => {
  describe('addTag', () => {
    it('appends the tag to the one selected file through the single save', async () => {
      const m = mount({ tags: { 'a.txt': ['trip'] } });
      await run(m, (actions) => actions.addTag('sea'));
      assert.deepEqual(m.saves, [{ entry: a, meta: { tags: ['trip', 'sea'] } }]);
      assert.deepEqual(m.batches, []);
    });

    it('carries the stored description along', async () => {
      const m = mount({ descriptions: { 'a.txt': 'a note' } });
      await run(m, (actions) => actions.addTag('trip'));
      assert.deepEqual(m.saves, [
        { entry: a, meta: { tags: ['trip'], description: 'a note' } },
      ]);
    });

    it('writes every selected file in one batch', async () => {
      const m = mount({ entries: [a, b], tags: { 'a.txt': ['trip'] } });
      await run(m, (actions) => actions.addTag('sea'));
      assert.deepEqual(m.saves, []);
      assert.deepEqual(m.batches, [
        [
          { entry: a, meta: { tags: ['trip', 'sea'] } },
          { entry: b, meta: { tags: ['sea'] } },
        ],
      ]);
    });

    it('leaves out the files that already carry the tag', async () => {
      const m = mount({ entries: [a, b], tags: { 'a.txt': ['sea'] } });
      await run(m, (actions) => actions.addTag('sea'));
      assert.deepEqual(m.batches, [[{ entry: b, meta: { tags: ['sea'] } }]]);
    });

    it('stores a plain tag as typed and a relative date in its compact form', async () => {
      const plain = mount();
      await run(plain, (actions) => actions.addTag('vacation'));
      assert.deepEqual(plain.saves[0].meta, { tags: ['vacation'] });

      const month = mount();
      await run(month, (actions) => actions.addTag('month-202606'));
      assert.deepEqual(month.saves[0].meta, { tags: ['202606'] });
    });

    it('keeps one date tag per file', async () => {
      const m = mount({ tags: { 'a.txt': ['20200101', 'trip'] } });
      await run(m, (actions) => actions.addTag('today'));
      const tags = m.saves[0].meta.tags ?? [];
      assert.deepEqual(tags, ['trip', resolveInputTag('today')]);
      assert.equal(tags.filter(isAnyDateShapeTag).length, 1);
    });

    it('gives a tag without a color one, and leaves a colored tag alone', async () => {
      const fresh = mount();
      await run(fresh, (actions) => actions.addTag('trip'));
      assert.equal(fresh.colors.length, 1);
      assert.equal(fresh.colors[0].tag, 'trip');
      assert.ok(
        typeof fresh.colors[0].color === 'string' &&
          fresh.colors[0].color.length > 0,
        'the new tag gets a color'
      );

      const colored = mount({ tagColors: { trip: '#123456' } });
      await run(colored, (actions) => actions.addTag('trip'));
      assert.deepEqual(colored.colors, []);
    });
  });

  describe('the quick-add families', () => {
    const current = ['3star', QUADRANT_VALUES[0], '20260101-20260110', 'trip', 'draft'];
    const tagsOf = (m: Mounted): string[] | undefined => m.saves[0]?.meta.tags;

    it('lets the newest rating replace the earlier one', async () => {
      const m = mount({ tags: { 'a.txt': current } });
      await run(m, (actions) => actions.setRating('5star'));
      assert.deepEqual(tagsOf(m), [
        QUADRANT_VALUES[0],
        '20260101-20260110',
        'trip',
        'draft',
        '5star',
      ]);
    });

    it('lets the newest quadrant replace the earlier one', async () => {
      const m = mount({ tags: { 'a.txt': current } });
      await run(m, (actions) => actions.setQuadrant(QUADRANT_VALUES[1]));
      assert.deepEqual(tagsOf(m), [
        '3star',
        '20260101-20260110',
        'trip',
        'draft',
        QUADRANT_VALUES[1],
      ]);
    });

    it('lets the newest period replace the earlier one', async () => {
      const m = mount({ tags: { 'a.txt': current } });
      await run(m, (actions) => actions.setPeriod('20260201-20260215'));
      assert.deepEqual(tagsOf(m), [
        '3star',
        QUADRANT_VALUES[0],
        'trip',
        'draft',
        '20260201-20260215',
      ]);
    });

    it('keeps one workflow stage out of the configured values', async () => {
      const m = mount({ tags: { 'a.txt': current } });
      await run(m, (actions) =>
        actions.setWorkflow('review', ['draft', 'review', 'done'])
      );
      assert.deepEqual(tagsOf(m), [
        '3star',
        QUADRANT_VALUES[0],
        '20260101-20260110',
        'trip',
        'review',
      ]);
    });

    it('runs a smart tag through the same single-tag rules', async () => {
      const m = mount({ tags: { 'a.txt': current } });
      await run(m, (actions) => actions.addSmartTag('5star'));
      assert.deepEqual(tagsOf(m), [
        QUADRANT_VALUES[0],
        '20260101-20260110',
        'trip',
        'draft',
        '5star',
      ]);
    });

    it('removes the tag from every selected file', async () => {
      const m = mount({
        entries: [a, b],
        tags: { 'a.txt': ['trip', 'sea'], 'b.txt': ['trip'] },
      });
      await run(m, (actions) => actions.removeTag('trip'));
      assert.deepEqual(m.batches, [
        [
          { entry: a, meta: { tags: ['sea'] } },
          { entry: b, meta: { tags: [] } },
        ],
      ]);
    });
  });

  describe('guards', () => {
    it('writes nothing for a read-only location', async () => {
      const m = mount({ readOnly: true });
      await run(m, (actions) => actions.addTag('trip'));
      assert.deepEqual(m.saves, []);
      assert.deepEqual(m.batches, []);
      // A color may still be remembered for the tag: that is a preference in
      // settings, not a write to the location.
    });

    it('writes nothing without a selection', async () => {
      const m = mount({ entries: [] });
      await run(m, (actions) => actions.addTag('trip'));
      assert.deepEqual(m.saves, []);
      assert.deepEqual(m.batches, []);
    });

    it('reports a failed single save instead of rejecting', async () => {
      const m = mount({ fail: 'save' });
      await run(m, (actions) => actions.addTag('trip'));
      assert.deepEqual(m.errors, ['disk full']);
    });

    it('reports a failed batch save instead of rejecting', async () => {
      const m = mount({ entries: [a, b], fail: 'saveMany' });
      await run(m, (actions) => actions.addTag('trip'));
      assert.deepEqual(m.errors, ['disk full']);
    });
  });
});
