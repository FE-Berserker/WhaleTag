import type { CSSProperties, ReactNode } from 'react';

import type {
  TreeErrorNode,
  TreeFileNode,
  TreeFolderNode,
  TreeNode,
} from '-/domain/directory-tree-rows';

export const TREE_ROW_HEIGHT = 32;

/** react-window v2 row component for the virtualized tree. react-window types
 *  `rowProps` from this component's own props (minus reserved index/style), so
 *  the data flows as individual props, not a `data` bag. Only the visible
 *  window of rows is mounted. */
export function TreeRow({
  index,
  style,
  nodes,
  renderFolder,
  renderFile,
  renderError,
}: {
  index: number;
  style: CSSProperties;
  nodes: TreeNode[];
  renderFolder: (n: TreeFolderNode) => ReactNode;
  renderFile: (n: TreeFileNode) => ReactNode;
  renderError: (n: TreeErrorNode) => ReactNode;
}) {
  const node = nodes[index];
  if (!node) return null;
  return (
    <div style={style}>
      {node.kind === 'folder'
        ? renderFolder(node)
        : node.kind === 'error'
          ? renderError(node)
          : renderFile(node)}
    </div>
  );
}
