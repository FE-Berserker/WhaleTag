import {
  defaultNodeColor,
  toEChartsSunburst,
  toEChartsTree,
  toEChartsTreemap,
  type EChartsFolderVizNode,
  type FolderVizNode,
  type FolderVizType,
} from '../../domain/folderviz';

/** Nodes whose name matches the in-tree search plus every ancestor that has
 *  to stay visible so the chain root → match renders. */
export interface FolderVizSearchHits {
  matches: Set<string>;
  visible: Set<string>;
}

/**
 * Walk the tree once when the deferred query changes: collect (a) every node
 * whose name contains the query (case-insensitive), and (b) every ancestor
 * path so the chain from root → match stays visible. When the query is
 * empty, both sets are empty and the chart renders unfiltered.
 */
export function collectSearchHits(
  tree: FolderVizNode | null,
  deferredQuery: string
): FolderVizSearchHits {
  const matches = new Set<string>();
  const visible = new Set<string>();
  if (!tree || !deferredQuery.trim()) return { matches, visible };
  const q = deferredQuery.trim().toLowerCase();
  const walk = (node: FolderVizNode): boolean => {
    const selfMatch = node.name.toLowerCase().includes(q);
    let childHit = false;
    if (node.children) {
      for (const c of node.children) {
        if (walk(c)) childHit = true;
      }
    }
    if (selfMatch) {
      matches.add(node.path);
      visible.add(node.path);
    }
    if (childHit) visible.add(node.path);
    return selfMatch || childHit;
  };
  walk(tree);
  return { matches, visible };
}

export interface FolderVizEchartsDataInput {
  tree: FolderVizNode | null;
  vizType: FolderVizType;
  searchHits: FolderVizSearchHits;
  /** `theme.palette.primary.main` — highlight colour for search matches. */
  primaryColor: string;
  /** Folders whose direct file children are dropped from the chart. */
  hiddenFilesInFolders: Set<string>;
}

/**
 * Project the domain tree into the ECharts series data for the selected chart
 * type, then apply the search decoration and the per-folder "hide files"
 * filter. Returns null when there is no tree or the chart type is unknown.
 */
export function buildEchartsData({
  tree,
  vizType,
  searchHits,
  primaryColor,
  hiddenFilesInFolders,
}: FolderVizEchartsDataInput): EChartsFolderVizNode | null {
  if (!tree) return null;
  const options = { getColor: defaultNodeColor };
  let data: EChartsFolderVizNode;
  switch (vizType) {
    case 'tree':
    case 'radial':
      data = toEChartsTree(tree, { radial: vizType === 'radial', ...options });
      break;
    case 'treemap': {
      // Size-weighted color (plan §H.20 G P2): darker amber for larger
      // directories so a glance at the chart surfaces "what's bloated".
      // Files keep `defaultNodeColor` since they all share the same
      // visual weight in the chart. The closure captures `tree.size`
      // so each node's color reflects its share of the root.
      const totalSize = tree.size || 1;
      const weightedColor = (n: FolderVizNode): string => {
        if (!n.isDirectory) return defaultNodeColor(n);
        const ratio = Math.min(1, n.size / totalSize);
        // Light yellow #f4b400 → dark amber #b45309 as ratio grows.
        const r = Math.round(244 - (244 - 180) * ratio);
        const g = Math.round(180 - (180 - 83) * ratio);
        const b = Math.round(0 + 9 * ratio);
        return `rgb(${r}, ${g}, ${b})`;
      };
      data = toEChartsTreemap(tree, { getColor: weightedColor });
      break;
    }
    case 'sunburst':
      data = toEChartsSunburst(tree, options);
      break;
    default:
      return null;
  }
  // Decorate the ECharts data with search-driven opacity / highlight, and
  // mark every ancestor of a match `collapsed: false` so ECharts renders
  // the chain expanded. (plan §H.20 B)
  if (searchHits.visible.size > 0) {
    const { matches, visible } = searchHits;
    const primary = primaryColor;
    const dim = (node: EChartsFolderVizNode) => {
      if (node.path) {
        if (matches.has(node.path)) {
          node.itemStyle = {
            ...(node.itemStyle ?? {}),
            borderColor: primary,
            borderWidth: 2,
          };
          node.label = {
            ...(node.label ?? {}),
            fontWeight: 'bold',
            color: primary,
          };
        } else if (!visible.has(node.path)) {
          node.itemStyle = { ...(node.itemStyle ?? {}), opacity: 0.2 };
          node.label = { ...(node.label ?? {}), opacity: 0.2 };
        }
      }
      if (node.children) for (const c of node.children) dim(c);
    };
    const expandAncestors = (node: EChartsFolderVizNode) => {
      if (!node.children) return;
      for (const c of node.children) expandAncestors(c);
      // If any direct child is visible, this node should be expanded so
      // the chain from root → match renders without manual clicks.
      if (node.children.some((c: EChartsFolderVizNode) => visible.has(c.path))) {
        node.collapsed = false;
      }
    };
    dim(data);
    expandAncestors(data);
  }
  // Per-folder "hide files" (plan §H.20 E re-scoped). For each path in
  // `hiddenFilesInFolders`, drop the direct file children; directory
  // children and the subtree under them stay. Recursion keeps walking
  // so a sub-folder in the set is filtered too, but only at its own
  // level — the toggle is per-folder, not recursive.
  if (hiddenFilesInFolders.size > 0) {
    const filter = (node: EChartsFolderVizNode) => {
      if (hiddenFilesInFolders.has(node.path) && node.children) {
        node.children = node.children.filter((c: EChartsFolderVizNode) => c.isDirectory);
      }
      if (node.children) for (const c of node.children) filter(c);
    };
    filter(data);
  }
  return data;
}
