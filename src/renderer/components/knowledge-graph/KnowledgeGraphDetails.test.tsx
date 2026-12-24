import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DirEntry } from '-/../shared/ipc-types';
import type { KnowledgeNetwork, KnowledgeNetworkNode } from '-/domain/knowledge-network';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let screen: TestingLibrary['screen'];
let within: TestingLibrary['within'];
let cleanupDom: (() => void) | undefined;
let KnowledgeGraphDetails: typeof import('./KnowledgeGraphDetails').KnowledgeGraphDetails;

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, screen, within } = await import('@testing-library/react'));
  ({ KnowledgeGraphDetails } = await import('./KnowledgeGraphDetails'));
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});
after(() => cleanupDom?.());

function entry(path: string, isDirectory = false): DirEntry {
  return { path, name: path.split('/').pop() ?? path, isDirectory } as DirEntry;
}

function details(
  selectedNode: KnowledgeNetworkNode,
  entries: DirEntry[],
  tagsByName = new Map<string, readonly string[]>(),
  onOpenEntry: (entry: DirEntry) => void = () => undefined,
  onFilterTag: (tag: string) => void = () => undefined
) {
  const network: KnowledgeNetwork = {
    nodes: [selectedNode], edges: [], totalEntryCount: entries.length, totalTagCount: 1,
    hiddenTagCount: 0, hiddenEdgeCount: 0, edgeScanTruncated: false, hiddenFileCount: 0,
  };
  return render(
    <KnowledgeGraphDetails
      network={network}
      selectedNode={selectedNode}
      selectedEdge={null}
      entries={entries}
      tagsByName={tagsByName}
      activeTag={null}
      expandedTag={null}
      onClose={() => undefined}
      onSelectNode={() => undefined}
      onSelectEdge={() => undefined}
      onOpenEntry={onOpenEntry}
      onFilterTag={onFilterTag}
      onToggleExpand={() => undefined}
      onRevealNode={() => undefined}
      semanticMode
    />
  );
}

const tagNode: KnowledgeNetworkNode = { id: 'tag:Music', kind: 'tag', label: 'Music', tag: 'Music', count: 1 };
const fileNode: KnowledgeNetworkNode = { id: 'file:C:/root/score.txt', kind: 'file', label: 'score.txt', path: 'C:/root/score.txt', count: 1 };
const directoryNode: KnowledgeNetworkNode = { id: 'directory:C:/root', kind: 'directory', label: 'root', path: 'C:/root', count: 1 };

describe('KnowledgeGraphDetails semantic related entries', () => {
  it('opens a tagged entry explicitly without changing the global tag filter', () => {
    const opened: string[] = [];
    const filtered: string[] = [];
    details(tagNode, [entry('C:/root/score.txt'), entry('C:/root/other.txt')], new Map([['C:/root/score.txt', ['  Music  ']]]), (item) => opened.push(item.path), (tag) => filtered.push(tag));
    fireEvent.click(screen.getByTestId('kg-related-entries-toggle'));
    const list = screen.getByTestId('kg-related-entry-list');
    assert.equal(within(list).getAllByRole('button').length, 1);
    fireEvent.click(within(list).getByRole('button'));
    assert.deepEqual(opened, ['C:/root/score.txt']);
    assert.deepEqual(filtered, []);
  });

  it('lists only the file itself for a file endpoint', () => {
    details(fileNode, [entry('C:/root/score.txt'), entry('C:/root/other.txt')]);
    fireEvent.click(screen.getByTestId('kg-related-entries-toggle'));
    assert.equal(within(screen.getByTestId('kg-related-entry-list')).getAllByRole('button').length, 1);
  });

  it('bounds a directory result and exposes the truncation explanation', () => {
    const entries = Array.from({ length: 202 }, (_, index) => entry(`C:/root/${index}.txt`));
    details(directoryNode, entries);
    fireEvent.click(screen.getByTestId('kg-related-entries-toggle'));
    assert.equal(within(screen.getByTestId('kg-related-entry-list')).getAllByRole('button').length, 200);
    assert.ok(screen.getByText('kgRelatedEntriesTruncated'));
  });
});
