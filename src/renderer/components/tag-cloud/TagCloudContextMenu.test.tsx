import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
import type { TFunction } from 'i18next';
import type { ContextMenuState } from './useTagCloudChartEvents';

// The component is loaded after the document exists, like every renderer test:
// loaded before, MUI's parts come up without a document and lose their refs.
type MenuModule = typeof import('./TagCloudContextMenu');
type TagCloudContextMenuProps = ComponentProps<MenuModule['default']>;
type TestingLibrary = typeof import('@testing-library/react');
const require_ = createRequire(__filename);
let TagCloudContextMenu: MenuModule['default'];
let render: TestingLibrary['render'];
let fireEvent: TestingLibrary['fireEvent'];
let waitFor: TestingLibrary['waitFor'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, fireEvent, waitFor, cleanup } = await import('@testing-library/react'));
  TagCloudContextMenu = require_('./TagCloudContextMenu').default;
});
afterEach(() => cleanup());
after(() => {
  delete require_.cache[require_.resolve('./TagCloudContextMenu')];
  cleanupDom?.();
});

const t = ((key: string) => key) as unknown as TFunction;

type Calls = Record<string, unknown[][]>;
interface Mounted {
  view: ReturnType<TestingLibrary['render']>;
  calls: Calls;
  props: TagCloudContextMenuProps;
}

function mount(menu: ContextMenuState | null, over: Partial<TagCloudContextMenuProps> = {}): Mounted {
  const calls: Calls = {};
  const record =
    (name: string) =>
    (...args: unknown[]): void => {
      (calls[name] ??= []).push(args);
    };
  const props: TagCloudContextMenuProps = {
    menu,
    onClose: record('close'),
    onClickTag: record('tag'),
    isChartEmpty: false,
    saving: false,
    loading: false,
    onSave: record('save'),
    onSaveAs: record('saveAs'),
    onCopyToClipboard: record('copy'),
    t,
    ...over,
  };
  return { view: render(<TagCloudContextMenu {...props} />), calls, props };
}

const onWord: ContextMenuState = { x: 10, y: 20, tag: 'design' };

/** Lets the view close the menu, as it does after an item, and waits until it has left. */
async function close(mounted: Mounted): Promise<void> {
  mounted.view.rerender(<TagCloudContextMenu {...mounted.props} menu={null} />);
  await waitFor(() => assert.ok(mounted.view.queryByRole('menu') === null, 'the menu has left'));
}

/** Clicks an item, then lets the view close the menu as it does on an item. */
async function choose(mounted: Mounted, name: string): Promise<void> {
  fireEvent.click(mounted.view.getByRole('menuitem', { name }));
  assert.equal(mounted.calls.close?.length, 1, 'the menu is asked to close');
  await close(mounted);
}

describe('TagCloudContextMenu', () => {
  let copied: string[] = [];
  let originalClipboard: unknown;

  before(() => {
    originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    });
  });
  afterEach(() => {
    copied = [];
  });
  after(() => {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it('draws nothing while it is closed', () => {
    const { view } = mount(null);
    assert.ok(view.queryByRole('menu') === null, 'no menu in the document');
  });

  it('offers the tag’s two actions before the image actions when opened on a word', async () => {
    const { view } = mount(onWord);
    assert.ok(view.getByRole('menuitem', { name: 'tagCloudCopyTag' }));
    assert.ok(view.getByRole('menuitem', { name: 'tagCloudFilterByTag' }));
    assert.ok(view.getByRole('menuitem', { name: 'saveImage' }));
    assert.ok(view.getByRole('menuitem', { name: 'saveImageAs' }));
    assert.ok(view.getByRole('menuitem', { name: 'tagCloudCopy' }));
    assert.equal(view.getAllByRole('menuitem').length, 5);
  });

  it('offers only the image actions when opened on an empty spot', () => {
    const { view } = mount({ x: 10, y: 20 });
    assert.ok(view.queryByRole('menuitem', { name: 'tagCloudCopyTag' }) === null, 'no word to act on');
    assert.ok(view.queryByRole('menuitem', { name: 'tagCloudFilterByTag' }) === null, 'no word to act on');
    assert.equal(view.getAllByRole('menuitem').length, 3);
  });

  it('copies the word’s tag and closes', async () => {
    const mounted = mount(onWord);
    await choose(mounted, 'tagCloudCopyTag');
    assert.deepEqual(copied, ['design']);
    assert.equal(mounted.calls.tag, undefined);
  });

  it('filters by the word’s tag and closes', async () => {
    const mounted = mount(onWord);
    await choose(mounted, 'tagCloudFilterByTag');
    assert.deepEqual(mounted.calls.tag, [['design']]);
    assert.deepEqual(copied, []);
  });

  it('runs each image action once and closes', async () => {
    for (const [name, call] of [
      ['saveImage', 'save'],
      ['saveImageAs', 'saveAs'],
      ['tagCloudCopy', 'copy'],
    ] as const) {
      const mounted = mount({ x: 10, y: 20 });
      await choose(mounted, name);
      assert.equal(mounted.calls[call]?.length, 1, name);
    }
  });

  it('disables saving while a save is on its way or the folder is being read, and everything while there is nothing to export', async () => {
    const names = ['saveImage', 'saveImageAs', 'tagCloudCopy'] as const;
    for (const [over, expected] of [
      [{ saving: true }, [true, true, false]],
      [{ loading: true }, [true, true, false]],
      [{ isChartEmpty: true }, [true, true, true]],
      [{}, [false, false, false]],
    ] as const) {
      const mounted = mount({ x: 10, y: 20 }, over);
      const disabled = names.map((name) => mounted.view.getByRole('menuitem', { name }).getAttribute('aria-disabled') === 'true');
      await close(mounted);
      assert.deepEqual(disabled, expected, JSON.stringify(over));
    }
  });
});
