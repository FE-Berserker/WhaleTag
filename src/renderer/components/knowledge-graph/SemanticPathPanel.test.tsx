import globalJsdom from 'global-jsdom';
import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { KnowledgeNetwork } from '-/domain/knowledge-network';
import { findShortestSemanticPath } from '-/domain/semantic-exploration';

type TestingLibrary = typeof import('@testing-library/react');
let cleanup: TestingLibrary['cleanup'];
let fireEvent: TestingLibrary['fireEvent'];
let render: TestingLibrary['render'];
let screen: TestingLibrary['screen'];
let cleanupDom: (() => void) | undefined;
let SemanticPathPanel: typeof import('./SemanticPathPanel').SemanticPathPanel;

before(async () => {
  cleanupDom = globalJsdom();
  ({ cleanup, fireEvent, render, screen } = await import('@testing-library/react'));
  ({ SemanticPathPanel } = await import('./SemanticPathPanel'));
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
});
after(() => cleanupDom?.());

function network(length = 3): KnowledgeNetwork {
  const nodes = Array.from({ length }, (_, index) => ({ id: `tag:${index}`, kind: 'tag' as const, label: `Node ${index}`, tag: String(index), count: 1 }));
  const edges = nodes.slice(1).map((node, index) => ({
    id: `e${index}`, source: `tag:${index}`, target: node.id, kind: 'semantic' as const,
    relationType: 'depends-on' as const, directed: true, weight: 1,
  }));
  return { nodes, edges, totalEntryCount: length, totalTagCount: length, hiddenTagCount: 0, hiddenEdgeCount: 0, edgeScanTruncated: false, hiddenFileCount: 0 };
}

function panel(value: KnowledgeNetwork, limited = false, onSelectNode: (id: string) => void = () => undefined) {
  const path = findShortestSemanticPath(value, value.nodes[0].id, value.nodes[value.nodes.length - 1].id, 'directed');
  return render(
    <SemanticPathPanel
      network={value}
      path={path}
      direction="directed"
      limited={limited}
      onClose={() => undefined}
      onFindAnother={() => undefined}
      onSelectNode={onSelectNode}
    />
  );
}

describe('SemanticPathPanel', () => {
  it('shows ordered steps and lets a node leave the path for inspection', () => {
    const selected: string[] = [];
    panel(network(), false, (id) => selected.push(id));
    assert.equal(screen.getAllByTestId(/^kg-path-node-/).length, 3);
    fireEvent.click(screen.getByTestId('kg-path-node-1'));
    assert.deepEqual(selected, ['tag:1']);
  });

  it('caps the initial step list at one hundred and expands on request', () => {
    const value = network(102);
    const view = panel(value);
    assert.equal(screen.getAllByTestId(/^kg-path-node-/).length, 101);
    fireEvent.click(screen.getByTestId('kg-path-show-more'));
    assert.equal(screen.getAllByTestId(/^kg-path-node-/).length, 102);
    view.rerender(
      <SemanticPathPanel
        network={{ ...value, nodes: [...value.nodes] }}
        path={findShortestSemanticPath(value, 'tag:0', 'tag:101', 'directed')}
        direction="directed"
        onClose={() => undefined}
        onFindAnother={() => undefined}
        onSelectNode={() => undefined}
      />
    );
    assert.equal(screen.getAllByTestId(/^kg-path-node-/).length, 102);
  });

  it('qualifies a missing path when the source network was capped', () => {
    const value = network();
    render(<SemanticPathPanel network={value} path={null} direction="undirected" limited onClose={() => undefined} onFindAnother={() => undefined} onSelectNode={() => undefined} />);
    assert.ok(screen.getByTestId('kg-path-not-found'));
    assert.equal(screen.getAllByText('kgPathLimited').length, 1);
  });
});
