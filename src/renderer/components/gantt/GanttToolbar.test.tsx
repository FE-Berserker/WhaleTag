/**
 * Co-located tests for the toolbar extracted from `GanttView.tsx` into
 * `gantt/GanttToolbar.tsx` (docs/19 P3-28). The toolbar is purely
 * presentational: zoom / range / export / Today call back through props,
 * and the two filter Selects turn a menu click into a single `toggle` by
 * diffing MUI's full value array against the previous selection. The view
 * tests cover the rendered-with-real-state side; these pin the wiring with
 * spies.
 */
import globalJsdom from 'global-jsdom';

import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import type { TFunction } from 'i18next';

import { QUADRANT_VALUES } from '../../../shared/smart-tags';
import type { GanttZoom } from '../../domain/gantt';
import type { GanttTagFilter } from './useGanttTagFilter';
import type { GanttRangePreset } from './useGanttRange';

type ToolbarModule = typeof import('./GanttToolbar');
type TestingLibrary = typeof import('@testing-library/react');
type RenderResult = ReturnType<TestingLibrary['render']>;

let GanttToolbar: ToolbarModule['default'];
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let waitFor: TestingLibrary['waitFor'];
let cleanupDom: (() => void) | undefined;

const require_ = createRequire(__filename);

const STAGES = ['not-started', 'in-progress', 'completed'];
const t = ((key: string) => key) as unknown as TFunction;

/** A filter whose only job is to record what the toolbar asks of it. */
interface FilterSpy {
  filter: GanttTagFilter<string>;
  toggles: string[];
  setAlls: string[][];
}

function spyFilter(selected: readonly string[]): FilterSpy {
  const toggles: string[] = [];
  const setAlls: string[][] = [];
  return {
    toggles,
    setAlls,
    filter: {
      selected: new Set(selected),
      toggle: (value) => {
        toggles.push(value);
      },
      setAll: (values) => {
        setAlls.push([...values]);
      },
      passes: () => true,
    },
  };
}

interface ToolbarSpies {
  setZoom: GanttZoom[];
  setRange: (GanttRangePreset | null)[];
  save: number;
  saveAs: number;
  copy: number;
  today: number;
}

interface ToolbarOptions {
  workflow?: FilterSpy;
  quadrant?: FilterSpy;
  zoom?: GanttZoom;
  range?: GanttRangePreset | null;
  exporting?: boolean;
  exportError?: string | null;
}

function mountToolbar(options: ToolbarOptions = {}): {
  view: RenderResult;
  spies: ToolbarSpies;
  workflow: FilterSpy;
  quadrant: FilterSpy;
} {
  const spies: ToolbarSpies = {
    setZoom: [],
    setRange: [],
    save: 0,
    saveAs: 0,
    copy: 0,
    today: 0,
  };
  const workflow = options.workflow ?? spyFilter(STAGES);
  const quadrant = options.quadrant ?? spyFilter(QUADRANT_VALUES);
  const view = render(
    <GanttToolbar
      zoom={options.zoom ?? 'day'}
      setZoom={(next) => spies.setZoom.push(next)}
      range={options.range ?? null}
      setRange={(next) => spies.setRange.push(next)}
      stageValues={STAGES}
      workflowFilter={workflow.filter}
      quadrantFilter={quadrant.filter}
      tagColors={{}}
      groups={[]}
      t={t}
      exporting={options.exporting ?? false}
      exportError={options.exportError ?? null}
      handleSave={async () => {
        spies.save += 1;
      }}
      handleSaveAs={async () => {
        spies.saveAs += 1;
      }}
      onCopyToClipboard={async () => {
        spies.copy += 1;
      }}
      scrollToToday={() => {
        spies.today += 1;
      }}
    />
  );
  return { view, spies, workflow, quadrant };
}

/** The element that owns a MUI Select's mouse and keyboard handlers. The
 *  `data-testid` sits on the outer input root, one level above it. */
function comboboxOf(view: RenderResult, select: string): HTMLElement {
  const combobox = view.getByTestId(select).querySelector('[role="combobox"]');
  assert.ok(combobox instanceof HTMLElement, `${select} has no combobox`);
  return combobox;
}

async function openMenu(view: RenderResult, select: string): Promise<void> {
  fireEvent.mouseDown(comboboxOf(view, select));
  await waitFor(() =>
    assert.ok(view.queryByRole('listbox') !== null, `${select} did not open`)
  );
}

async function menuGone(view: RenderResult): Promise<void> {
  await waitFor(() =>
    assert.ok(
      view.queryByRole('listbox') === null,
      'a Select menu is still open'
    )
  );
}

/** Single-select: picking an option closes the menu by itself. */
async function pick(
  view: RenderResult,
  select: string,
  option: string
): Promise<void> {
  await openMenu(view, select);
  fireEvent.click(view.getByTestId(option));
  await menuGone(view);
}

/** Multi-select: the menu stays open after a pick, so close it with Escape. */
async function toggle(
  view: RenderResult,
  select: string,
  option: string
): Promise<void> {
  await openMenu(view, select);
  fireEvent.click(view.getByTestId(option));
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: 'Escape',
    code: 'Escape',
  });
  await menuGone(view);
}

/** What the closed filter Select summarises the selection as. */
function summary(view: RenderResult, select: string): string {
  // The root's own text also carries the notched outline's zero-width space.
  return comboboxOf(view, select).textContent?.trim() ?? '';
}

async function tooltipOf(view: RenderResult, testId: string): Promise<string> {
  fireEvent.mouseOver(view.getByTestId(testId));
  return (await view.findByRole('tooltip')).textContent ?? '';
}

describe('GanttToolbar', () => {
  it('renders every control the other tests address by test id', () => {
    const { view } = mountToolbar();
    for (const id of [
      'gantt-zoom',
      'gantt-range',
      'gantt-range-1w',
      'gantt-range-2w',
      'gantt-range-1m',
      'gantt-range-1q',
      'gantt-filter-workflow',
      'gantt-filter-quadrant',
      'gantt-export-save',
      'gantt-export-save-as',
      'gantt-export-copy',
      'gantt-today',
    ]) {
      assert.ok(view.getByTestId(id) !== null, id);
    }
    assert.ok(view.queryByTestId('gantt-filter-reset') === null);
  });

  it('reports the picked zoom', async () => {
    const { view, spies } = mountToolbar();
    await pick(view, 'gantt-zoom', 'gantt-zoom-week');
    assert.deepEqual(spies.setZoom, ['week']);
  });

  it('marks the active range preset as pressed', () => {
    const { view } = mountToolbar({ range: '2w' });
    assert.equal(
      view.getByTestId('gantt-range-2w').getAttribute('aria-pressed'),
      'true'
    );
    assert.equal(
      view.getByTestId('gantt-range-1w').getAttribute('aria-pressed'),
      'false'
    );
  });

  it('selects a range preset and clears it when clicked again', () => {
    const { view, spies } = mountToolbar({ range: '1m' });
    fireEvent.click(view.getByTestId('gantt-range-2w'));
    assert.deepEqual(spies.setRange, ['2w']);
    fireEvent.click(view.getByTestId('gantt-range-1m'));
    assert.deepEqual(spies.setRange, ['2w', null]);
  });

  it('turns a filter-menu click into a single toggle', async () => {
    // Adding a value: MUI hands back the previous selection plus the pick.
    const adding = spyFilter(['not-started', 'in-progress']);
    const added = mountToolbar({ workflow: adding });
    await toggle(added.view, 'gantt-filter-workflow', 'gantt-filter-workflow-completed');
    assert.deepEqual(adding.toggles, ['completed']);
    added.view.unmount();
    // Removing one: … minus the pick. The quadrant filter is untouched.
    const removing = spyFilter(STAGES);
    const quadrant = spyFilter(QUADRANT_VALUES);
    const removed = mountToolbar({ workflow: removing, quadrant });
    await toggle(removed.view, 'gantt-filter-workflow', 'gantt-filter-workflow-not-started');
    assert.deepEqual(removing.toggles, ['not-started']);
    assert.deepEqual(quadrant.toggles, []);
  });

  it('summarises the selection as all, a count, or none', () => {
    const all = mountToolbar();
    assert.equal(summary(all.view, 'gantt-filter-workflow'), 'ganttFilterAll');
    all.view.unmount();
    const partial = mountToolbar({ quadrant: spyFilter(QUADRANT_VALUES.slice(1)) });
    assert.equal(summary(partial.view, 'gantt-filter-quadrant'), '3');
    partial.view.unmount();
    const none = mountToolbar({ workflow: spyFilter([]) });
    assert.equal(summary(none.view, 'gantt-filter-workflow'), 'ganttFilterNone');
  });

  it('shows Reset only while a dimension is narrowed, and resets both', () => {
    const neutral = mountToolbar();
    assert.ok(neutral.view.queryByTestId('gantt-filter-reset') === null);
    neutral.view.unmount();

    const workflow = spyFilter(STAGES);
    const quadrant = spyFilter(QUADRANT_VALUES.slice(1));
    const narrowed = mountToolbar({ workflow, quadrant });
    fireEvent.click(narrowed.view.getByTestId('gantt-filter-reset'));
    assert.deepEqual(workflow.setAlls, [STAGES]);
    assert.deepEqual(quadrant.setAlls, [QUADRANT_VALUES]);
    narrowed.view.unmount();

    // An empty selection is narrowed too — tag-less rows would be hidden.
    const emptied = mountToolbar({ workflow: spyFilter([]) });
    assert.ok(emptied.view.queryByTestId('gantt-filter-reset') !== null);
  });

  it('disables the export cluster while a capture is in flight', () => {
    const { view, spies } = mountToolbar({ exporting: true });
    for (const id of [
      'gantt-export-save',
      'gantt-export-save-as',
      'gantt-export-copy',
    ]) {
      assert.ok(
        (view.getByTestId(id) as HTMLButtonElement).disabled,
        `${id} is not disabled`
      );
      fireEvent.click(view.getByTestId(id));
    }
    assert.deepEqual(
      [spies.save, spies.saveAs, spies.copy],
      [0, 0, 0]
    );
    // Today is not part of the export cluster.
    fireEvent.click(view.getByTestId('gantt-today'));
    assert.equal(spies.today, 1);
  });

  it('runs the export actions and the Today jump once per click', () => {
    const { view, spies } = mountToolbar();
    fireEvent.click(view.getByTestId('gantt-export-save'));
    fireEvent.click(view.getByTestId('gantt-export-save-as'));
    fireEvent.click(view.getByTestId('gantt-export-copy'));
    fireEvent.click(view.getByTestId('gantt-today'));
    assert.deepEqual(
      [spies.save, spies.saveAs, spies.copy, spies.today],
      [1, 1, 1, 1]
    );
  });

  it('names each action in its tooltip, or the last failure', async () => {
    const healthy = mountToolbar();
    assert.equal(await tooltipOf(healthy.view, 'gantt-export-save'), 'saveImage');
    healthy.view.unmount();
    const healthyCopy = mountToolbar();
    assert.equal(
      await tooltipOf(healthyCopy.view, 'gantt-export-copy'),
      'calendarCopyImage'
    );
    healthyCopy.view.unmount();
    const today = mountToolbar();
    assert.equal(await tooltipOf(today.view, 'gantt-today'), 'ganttToday');
    today.view.unmount();

    const failing = mountToolbar({ exportError: 'disk full' });
    assert.equal(
      await tooltipOf(failing.view, 'gantt-export-save-as'),
      'ganttExportFail'
    );
  });
});

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, waitFor } = await import('@testing-library/react'));
  GanttToolbar = (require_('./GanttToolbar') as ToolbarModule).default;
});
afterEach(() => {
  cleanup();
});
after(() => {
  cleanupDom?.();
});
