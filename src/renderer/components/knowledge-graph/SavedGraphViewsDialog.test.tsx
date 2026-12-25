import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SavedKnowledgeGraphView } from './savedViews';
import { DEFAULT_SHOWN_CATEGORIES } from '-/domain/perspective-prefs';

let cleanupDom: (() => void) | undefined;
let cleanup: typeof import('@testing-library/react').cleanup;
let fireEvent: typeof import('@testing-library/react').fireEvent;
let render: typeof import('@testing-library/react').render;
let screen: typeof import('@testing-library/react').screen;
let waitFor: typeof import('@testing-library/react').waitFor;
let Dialog: typeof import('./SavedGraphViewsDialog').SavedGraphViewsDialog;

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react'));
  ({ SavedGraphViewsDialog: Dialog } = await import('./SavedGraphViewsDialog'));
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});
after(() => cleanupDom?.());

const view: SavedKnowledgeGraphView = {
  id: 'v1', name: 'Research', createdAt: 1, updatedAt: 1,
  prefs: {
    graphMode: 'semantic', shown: [...DEFAULT_SHOWN_CATEGORIES], minWeight: 1, maxTags: 80,
    neighborhoodMode: false, hideIsolates: false, reduceLabels: false,
    semanticRelationTypes: ['related'], semanticNodeKinds: ['tag', 'file'], semanticNeighborhoodDepth: 2,
  },
  focusNode: { kind: 'tag', tag: 'music' },
  path: { source: { kind: 'tag', tag: 'music' }, target: { kind: 'file', path: 'score.txt' }, direction: 'directed' },
  expandedTag: null,
};

function props(overrides: Record<string, unknown> = {}) {
  return {
    open: true, views: [view], onClose: () => undefined, onSave: () => true,
    onApply: () => undefined, onRename: () => true, onDelete: () => true,
    onUpdate: () => true, onImport: async () => true, onExport: async () => undefined, ...overrides,
  };
}

describe('SavedGraphViewsDialog', () => {
  it('saves a trimmed new name and applies an existing snapshot', () => {
    const saved: string[] = [];
    const applied: string[] = [];
    const view_ = render(<Dialog {...props({ onSave: (name: string) => { saved.push(name); return true; }, onApply: (item: SavedKnowledgeGraphView) => applied.push(item.id) })} />);
    fireEvent.change(screen.getByTestId('kgSavedViewNameInput'), { target: { value: '  Field work  ' } });
    fireEvent.click(screen.getByTestId('kgSaveCurrentView'));
    fireEvent.click(screen.getByTestId('kgApplyView-v1'));
    assert.deepEqual(saved, ['Field work']);
    assert.deepEqual(applied, ['v1']);
    view_.unmount();
  });

  it('renames a view and requires explicit delete confirmation', () => {
    const renamed: string[][] = [];
    const deleted: string[] = [];
    render(<Dialog {...props({ onRename: (id: string, name: string) => { renamed.push([id, name]); return true; }, onDelete: (id: string) => { deleted.push(id); return true; } })} />);
    fireEvent.click(screen.getByTestId('kgRenameView-v1'));
    fireEvent.change(screen.getByTestId('kgRenameViewInput'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByTestId('kgConfirmRenameView'));
    assert.deepEqual(renamed, [['v1', 'Renamed']]);
    fireEvent.click(screen.getByTestId('kgDeleteView-v1'));
    assert.equal(deleted.length, 0);
    fireEvent.click(screen.getByTestId('kgConfirmDeleteView'));
    assert.deepEqual(deleted, ['v1']);
  });

  it('disables duplicate names instead of saving them', () => {
    render(<Dialog {...props()} />);
    fireEvent.change(screen.getByTestId('kgSavedViewNameInput'), { target: { value: '  Ｒesearch  ' } });
    assert.equal((screen.getByTestId('kgSaveCurrentView') as HTMLButtonElement).disabled, true);
  });

  it('keeps the user input and editing state when persistence fails', () => {
    render(<Dialog {...props({ onSave: () => false, onRename: () => false, onDelete: () => false })} />);
    fireEvent.change(screen.getByTestId('kgSavedViewNameInput'), { target: { value: 'Keep me' } });
    fireEvent.click(screen.getByTestId('kgSaveCurrentView'));
    assert.equal((screen.getByTestId('kgSavedViewNameInput') as HTMLInputElement).value, 'Keep me');
    fireEvent.click(screen.getByTestId('kgRenameView-v1'));
    fireEvent.change(screen.getByTestId('kgRenameViewInput'), { target: { value: 'Still editing' } });
    fireEvent.click(screen.getByTestId('kgConfirmRenameView'));
    assert.equal((screen.getByTestId('kgRenameViewInput') as HTMLInputElement).value, 'Still editing');
    fireEvent.click(screen.getByTestId('kgCancelRenameView'));
    fireEvent.click(screen.getByTestId('kgDeleteView-v1'));
    fireEvent.click(screen.getByTestId('kgConfirmDeleteView'));
    assert.ok(screen.getByTestId('kgDeleteViewConfirm'));
  });

  it('updates a saved view and transfers portable files through the dialog actions', async () => {
    const updated: string[] = [];
    const imported: string[] = [];
    let exports = 0;
    render(<Dialog {...props({
      onUpdate: (id: string) => { updated.push(id); return true; },
      onImport: async (file: File) => { imported.push(file.name); return true; },
      onExport: async () => { exports += 1; },
    })} />);
    fireEvent.click(screen.getByTestId('kgUpdateView-v1'));
    assert.deepEqual(updated, ['v1']);
    const file = new File(['{"version":1,"views":[]}'], 'views.json', { type: 'application/json' });
    fireEvent.change(screen.getByTestId('kgImportViewsInput'), { target: { files: [file] } });
    await waitFor(() => assert.deepEqual(imported, ['views.json']));
    await waitFor(() => assert.equal((screen.getByTestId('kgImportViewsInput') as HTMLInputElement).disabled, false));
    fireEvent.click(screen.getByTestId('kgExportViews'));
    await waitFor(() => assert.equal(exports, 1));
    await waitFor(() => assert.equal((screen.getByTestId('kgExportViews') as HTMLButtonElement).disabled, false));
  });
});
