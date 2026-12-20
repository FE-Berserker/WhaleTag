import globalJsdom from 'global-jsdom';
import { createRequire } from 'module';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ComponentProps } from 'react';
import type { TFunction } from 'i18next';
import type { CloudWord } from './cloudData';
import { JUMP_LIST_SIZE, MAX_WORDS_OPTIONS, SHAPE_LABEL, SHAPES } from './model';

// The component is loaded after the document exists, like every renderer test:
// loaded before, MUI's parts come up without a document and lose their refs.
type ToolbarModule = typeof import('./TagCloudToolbar');
type TagCloudToolbarProps = ComponentProps<ToolbarModule['default']>;
type TestingLibrary = typeof import('@testing-library/react');
const require_ = createRequire(__filename);
let TagCloudToolbar: ToolbarModule['default'];
let render: TestingLibrary['render'];
let fireEvent: TestingLibrary['fireEvent'];
let waitFor: TestingLibrary['waitFor'];
let within: TestingLibrary['within'];
let cleanup: TestingLibrary['cleanup'];
let cleanupDom: (() => void) | undefined;

before(async () => {
  cleanupDom = globalJsdom();
  ({ render, fireEvent, waitFor, within, cleanup } = await import('@testing-library/react'));
  TagCloudToolbar = require_('./TagCloudToolbar').default;
});
afterEach(() => cleanup());
after(() => {
  delete require_.cache[require_.resolve('./TagCloudToolbar')];
  cleanupDom?.();
});

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts && 'count' in opts ? `${key}:${String(opts.count)}` : key) as unknown as TFunction;

const word = (rawTag: string, count: number): CloudWord => ({
  name: rawTag.toUpperCase(),
  value: Math.sqrt(count),
  count,
  rawTag,
  color: '#7e9cd8',
});
const words = [word('design', 3), word('draft', 2)];

type Calls = Record<string, unknown[][]>;

function mount(over: Partial<TagCloudToolbarProps> = {}) {
  const calls: Calls = {};
  const record =
    (name: string) =>
    (...args: unknown[]): void => {
      (calls[name] ??= []).push(args);
    };
  const props: TagCloudToolbarProps = {
    view: 'cloud',
    onViewChange: record('view'),
    shown: ['rating'],
    onShownChange: record('shown'),
    search: '',
    onSearchChange: record('search'),
    filteredWords: words,
    maxWordsIdx: 2,
    onMaxWordsIdxChange: record('maxWords'),
    shape: 'circle',
    onShapeChange: record('shape'),
    layoutAnimation: true,
    onLayoutAnimationChange: record('animation'),
    onClickTag: record('tag'),
    matrixTagCount: 3,
    isChartEmpty: false,
    saving: false,
    loading: false,
    readOnly: false,
    onCopyToClipboard: record('copy'),
    onSave: record('save'),
    onSaveAs: record('saveAs'),
    t,
    ...over,
  };
  const view = render(<TagCloudToolbar {...props} />);
  return { ...view, calls };
}

/** The image action showing an icon: the icons are the only name the buttons have. */
function actionButton(view: ReturnType<typeof mount>, icon: string): HTMLButtonElement {
  const svg = view.container.querySelector(`[data-testid="${icon}"]`);
  assert.ok(svg, `the ${icon} icon is drawn`);
  const button = svg.closest('button');
  assert.ok(button instanceof HTMLButtonElement, `${icon} sits on a button`);
  return button;
}

const combobox = (view: ReturnType<typeof mount>, name: string) => view.getByRole('combobox', { name });

async function pick(view: ReturnType<typeof mount>, name: string, option: string): Promise<void> {
  fireEvent.mouseDown(combobox(view, name));
  await waitFor(() => assert.ok(view.queryByRole('listbox') !== null, 'the list opens'));
  fireEvent.click(view.getByRole('option', { name: option }));
  await waitFor(() => assert.ok(view.queryByRole('listbox') === null, 'the list closes'));
}

const disabledStates = (view: ReturnType<typeof mount>) =>
  ['ContentCopyIcon', 'SaveIcon', 'DriveFileMoveIcon'].map((icon) => actionButton(view, icon).disabled);

describe('TagCloudToolbar', () => {
  it('names the view and counts the words drawn', () => {
    const view = mount();
    assert.ok(view.getByText('tagCloud'));
    assert.ok(view.getByText('tagCloudSummary:2'));
  });

  it('switches the view from the two-way toggle', () => {
    const view = mount();
    const toggle = within(view.getByLabelText('tagCloudViewMode'));
    assert.equal(toggle.getByRole('button', { name: 'tagCloudViewCloud' }).getAttribute('aria-pressed'), 'true');
    fireEvent.click(toggle.getByRole('button', { name: 'tagCloudViewMatrix' }));
    assert.deepEqual(view.calls.view, [['matrix']]);
  });

  it('shows the cloud’s controls in the cloud view and the matrix’s count in the matrix view', async () => {
    const view = mount();
    assert.ok(view.getByLabelText('tagCloudSearch'));
    assert.ok(view.queryByRole('slider') !== null);
    assert.ok(view.queryByRole('switch') !== null);
    assert.ok(view.getByText('tagCloudMaxWords'));

    view.unmount();
    const matrix = mount({ view: 'matrix' });
    assert.ok(matrix.getByText('tagCloudMatrixSummary:3'));
    assert.ok(matrix.queryByLabelText('tagCloudSearch') === null, 'no search box in the matrix view');
    assert.ok(matrix.queryByRole('slider') === null, 'no max-words slider in the matrix view');
    assert.ok(matrix.queryByRole('switch') === null, 'no layout switch in the matrix view');
    assert.ok(matrix.queryByRole('combobox', { name: 'tagCloudJumpToTag' }) === null, 'no jump list');
    assert.ok(matrix.queryByRole('combobox', { name: 'tagCloudShape' }) === null, 'no shape picker');
    assert.deepEqual(disabledStates(matrix), [false, false, false]);
  });

  it('turns the categories on and off together, the plain ones always shown', () => {
    const view = mount({ shown: ['rating', 'geo'] });
    const group = within(view.getByLabelText('tagCloudFilter'));
    assert.deepEqual(
      ['tagCloudCatRating', 'tagCloudCatWorkflow', 'tagCloudCatPriority', 'tagCloudCatDate', 'tagCloudCatGeo'].map(
        (name) => group.getByRole('button', { name }).getAttribute('aria-pressed')
      ),
      ['true', 'false', 'false', 'false', 'true']
    );
    assert.ok(group.queryByRole('button', { name: 'tagCloudCatPlain' }) === null, 'plain tags are not a switch');
    fireEvent.click(group.getByRole('button', { name: 'tagCloudCatWorkflow' }));
    assert.deepEqual(view.calls.shown, [[['rating', 'geo', 'workflow']]]);

    view.unmount();
    const three = mount({ shown: ['rating', 'geo', 'workflow'] });
    fireEvent.click(within(three.getByLabelText('tagCloudFilter')).getByRole('button', { name: 'tagCloudCatRating' }));
    assert.deepEqual(three.calls.shown, [[['geo', 'workflow']]]);
  });

  it('passes the search box’s text on, and shows its clear button only while it has text', () => {
    const view = mount();
    const box = view.getByLabelText('tagCloudSearch');
    assert.ok(view.queryByLabelText('clear') === null, 'nothing to clear yet');
    fireEvent.change(box, { target: { value: 'de' } });
    assert.deepEqual(view.calls.search, [['de']]);

    view.unmount();
    const filled = mount({ search: 'de' });
    fireEvent.click(filled.getByLabelText('clear'));
    assert.deepEqual(filled.calls.search, [['']]);
  });

  it('lists the words of the jump list and filters by the one picked', async () => {
    const view = mount();
    await pick(view, 'tagCloudJumpToTag', 'DRAFT (2)');
    assert.deepEqual(view.calls.tag, [['draft']]);
  });

  it('keeps the jump list to its size, and offers nothing from it while there are no words', async () => {
    const many = Array.from({ length: JUMP_LIST_SIZE + 20 }, (_, i) => word(`t${i}`, 1));
    const view = mount({ filteredWords: many });
    fireEvent.mouseDown(combobox(view, 'tagCloudJumpToTag'));
    await waitFor(() => assert.ok(view.queryByRole('listbox') !== null, 'the list opens'));
    assert.equal(view.getAllByRole('option').length, JUMP_LIST_SIZE + 1, 'the placeholder and the first words');
    fireEvent.keyDown(view.getByRole('listbox'), { key: 'Escape' });
    await waitFor(() => assert.ok(view.queryByRole('listbox') === null, 'the list closes'));

    view.unmount();
    const empty = mount({ filteredWords: [] });
    assert.equal(combobox(empty, 'tagCloudJumpToTag').getAttribute('aria-disabled'), 'true');
    fireEvent.mouseDown(combobox(empty, 'tagCloudJumpToTag'));
    assert.ok(empty.queryByRole('listbox') === null, 'the list stays closed');
  });

  it('steps the max-words slider through its options by index', () => {
    const view = mount({ maxWordsIdx: 1 });
    const slider = view.getByRole('slider');
    assert.equal(slider.getAttribute('aria-valuenow'), '1');
    assert.equal(slider.getAttribute('aria-valuemax'), String(MAX_WORDS_OPTIONS.length - 1));
    for (const n of MAX_WORDS_OPTIONS) assert.ok(view.getAllByText(String(n)).length > 0, `a mark for ${n}`);
    fireEvent.change(slider, { target: { value: String(MAX_WORDS_OPTIONS.length - 1) } });
    assert.deepEqual(view.calls.maxWords, [[MAX_WORDS_OPTIONS.length - 1]]);
  });

  it('offers the shapes the cloud can be drawn in and passes the one picked', async () => {
    const view = mount({ shape: 'circle' });
    assert.ok(view.getByText('tagCloudShapeCircle'));
    await pick(view, 'tagCloudShape', SHAPE_LABEL.star);
    assert.deepEqual(view.calls.shape, [['star']]);
    assert.equal(SHAPES.length, 6);
  });

  it('switches the layout animation on and off', () => {
    // MUI puts the switch's role on its checkbox: the box's own state is the answer.
    const switchOf = (view: ReturnType<typeof mount>) => view.getByRole('switch') as HTMLInputElement;
    const on = mount();
    assert.equal(switchOf(on).checked, true);
    fireEvent.click(switchOf(on));
    assert.deepEqual(on.calls.animation, [[false]]);

    on.unmount();
    const off = mount({ layoutAnimation: false });
    assert.equal(switchOf(off).checked, false);
  });

  it('runs the three image actions', () => {
    const view = mount();
    fireEvent.click(actionButton(view, 'ContentCopyIcon'));
    fireEvent.click(actionButton(view, 'SaveIcon'));
    fireEvent.click(actionButton(view, 'DriveFileMoveIcon'));
    assert.equal(view.calls.copy.length, 1);
    assert.equal(view.calls.save.length, 1);
    assert.equal(view.calls.saveAs.length, 1);
  });

  it('disables the three image actions while there is nothing to export, a save is on its way, the folder is being read, or the location is read-only', () => {
    for (const over of [{ isChartEmpty: true }, { saving: true }, { loading: true }, { readOnly: true }]) {
      const view = mount(over);
      assert.deepEqual(disabledStates(view), [true, true, true], JSON.stringify(over));
      view.unmount();
    }
    const ready = mount({ isChartEmpty: false, saving: false, loading: false, readOnly: false });
    assert.deepEqual(disabledStates(ready), [false, false, false]);
  });
});
