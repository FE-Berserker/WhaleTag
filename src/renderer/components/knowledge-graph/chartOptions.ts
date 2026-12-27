import type { Theme } from '@mui/material/styles';
import { alpha } from '@mui/material/styles';
import type { TFunction } from 'i18next';
import type { TagGroup } from '-/domain/tag-library';
import type { KnowledgeNetwork } from '-/domain/knowledge-network';
import { getTagColor } from '-/domain/tag-colors';
import { escapeHtml } from '-/services/escape-html';
import { KNOWLEDGE_GRAPH_MAX_ZOOM, KNOWLEDGE_GRAPH_MIN_ZOOM, type KnowledgeGraphViewport } from './graphFit';
import {
  KNOWLEDGE_GRAPH_FULL_LABEL_LIMIT,
  KNOWLEDGE_GRAPH_IMPORTANT_LABEL_COUNT,
  KNOWLEDGE_GRAPH_LARGE_NODE_THRESHOLD,
  isLongKnowledgeLabel,
  staggeredKnowledgeLabelPosition,
  type KnowledgeGraphLayoutMode,
} from './networkViewState';
import type { KnowledgeLayoutPositions } from './layoutWorkerProtocol';
import { semanticRelationArrow, semanticRelationTypeLabel } from './semanticRelationType';
import {
  fitKnowledgeGraphPositionsToRect,
  isKnowledgeGraphAnchor,
  knowledgeGraphAnchorItems,
  knowledgeGraphViewBox,
  knowledgeGraphViewRect,
} from './graphViewBox';

export { clampKnowledgeGraphZoom } from './graphFit';

interface ChartNodeDatum {
  id: string;
  x?: number;
  y?: number;
  name: string;
  kind: string;
  tag?: string;
  path?: string;
  missing?: boolean;
  count: number;
  symbol: string;
  symbolSize: number | [number, number];
  itemStyle: Record<string, unknown>;
  label: Record<string, unknown>;
  [key: string]: unknown;
}

// A real document silhouette instead of a small square: the folded corner and
// the three text strokes remain legible at graph scale and in exported PNGs.
const KNOWLEDGE_FILE_SYMBOL = 'path://M6 1H19L27 9V29Q27 31 25 31H6Q4 31 4 29V3Q4 1 6 1Z M19 1V7Q19 9 21 9H27 M10 16H21 M10 21H21 M10 26H17';

// Markers keep their full size from a canvas of this area (CSS px) up, and
// shrink a little on smaller ones down to the minimum share: the auto-fit
// scales the layout with the canvas while a symbol stays the same size, so a
// narrow panel would otherwise show relatively larger circles.
const KNOWLEDGE_GRAPH_REFERENCE_AREA = 700 * 700;
const KNOWLEDGE_GRAPH_MIN_MARKER_SCALE = 0.6;

export function knowledgeGraphMarkerScale(canvasSize: { width: number; height: number } | null | undefined): number {
  if (!canvasSize || !(canvasSize.width > 0) || !(canvasSize.height > 0)) return 1;
  return Math.max(KNOWLEDGE_GRAPH_MIN_MARKER_SCALE, Math.min(1, Math.sqrt((canvasSize.width * canvasSize.height) / KNOWLEDGE_GRAPH_REFERENCE_AREA)));
}

interface ChartEdgeDatum {
  id: string;
  source: string;
  target: string;
  weight: number;
  kind: string;
  relationType?: KnowledgeNetwork['edges'][number]['relationType'];
  sourceLabel?: string;
  targetLabel?: string;
  symbol?: string[];
  symbolSize?: number[];
  label?: Record<string, unknown>;
  emphasis?: Record<string, unknown>;
  lineStyle: Record<string, unknown>;
}

interface TooltipParams {
  dataType?: 'node' | 'edge';
  data?: ChartNodeDatum | ChartEdgeDatum;
}

function isNodeDatum(data: TooltipParams['data']): data is ChartNodeDatum {
  return !!data && 'count' in data;
}

export function buildKnowledgeNetworkOption({
  network,
  selectedNodeId,
  selectedEdgeId,
  tagColors,
  groups,
  theme,
  t,
  layoutMode = 'wide',
  viewport,
  localFocus = false,
  positions = null,
  frozen = false,
  reduceLabels = false,
  canvasSize = null,
}: {
  network: KnowledgeNetwork;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  tagColors: Record<string, string>;
  groups: TagGroup[];
  theme: Theme;
  t: TFunction;
  layoutMode?: KnowledgeGraphLayoutMode;
  viewport?: KnowledgeGraphViewport | null;
  /** A projected local neighborhood is already filtered; do not blur its context. */
  localFocus?: boolean;
  /** Coordinates computed by AntV ForceAtlas2 in a Web Worker, or a settled force layout frozen by the view. */
  positions?: KnowledgeLayoutPositions | null;
  /** `positions` are a layout the view rereads from the chart before every render, so ECharts may drag them. */
  frozen?: boolean;
  /** Name only the most frequently used tags (see `effectiveLabelReduction`). */
  reduceLabels?: boolean;
  /**
   * CSS size of the chart canvas. With `positions` it pins the coordinate
   * system to the layout box (see `graphViewBox`) and fits worker coordinates
   * into it; it also scales the markers with the canvas. Null or sizeless:
   * ECharts' own bounding rect, full-size markers.
   */
  canvasSize?: { width: number; height: number } | null;
}) {
  const selectedEdge = network.edges.find((edge) => edge.id === selectedEdgeId) ?? null;
  const selectedEdgeEndpoints = new Set(selectedEdge ? [selectedEdge.source, selectedEdge.target] : []);
  const activeIds = new Set<string>();
  if (selectedNodeId) {
    activeIds.add(selectedNodeId);
    for (const edge of network.edges) {
      if (edge.source === selectedNodeId) activeIds.add(edge.target);
      if (edge.target === selectedNodeId) activeIds.add(edge.source);
    }
  }
  if (selectedEdge) {
    activeIds.add(selectedEdge.source);
    activeIds.add(selectedEdge.target);
  }
  if (localFocus) {
    for (const node of network.nodes) activeIds.add(node.id);
  }
  const hasFocus = activeIds.size > 0;
  const reducedMotion = network.nodes.length > 120 || network.edges.length > 3000;
  // Worker coordinates come in a unit of their own: fit them into the layout
  // box, where a coordinate is a canvas pixel at zoom 1 (see `graphViewBox`).
  // A frozen layout is in that unit already.
  const fixedPositions = positions && canvasSize && !frozen
    ? fitKnowledgeGraphPositionsToRect(
      positions,
      knowledgeGraphViewRect(canvasSize.width, canvasSize.height, knowledgeGraphViewBox(layoutMode)),
    )
    : positions ?? null;
  const positionedNodes = fixedPositions ? Object.values(fixedPositions) : [];
  const positionsCenter: [number, number] | null = positionedNodes.length > 0 ? [
    (Math.min(...positionedNodes.map((point) => point.x)) + Math.max(...positionedNodes.map((point) => point.x))) / 2,
    (Math.min(...positionedNodes.map((point) => point.y)) + Math.max(...positionedNodes.map((point) => point.y))) / 2,
  ] : null;
  const tagCount = network.nodes.filter((node) => node.kind === 'tag').length;
  const pathCount = network.nodes.length - tagCount;
  const connectedNodeIds = new Set(network.edges.flatMap((edge) => [edge.source, edge.target]));
  // Reduced mode names the most frequently used tags. A large graph keeps
  // the connected core among them: an isolated label marks nothing but its
  // own marker. The caller decides when a graph is reduced, so "show all
  // names" really names every tag of a large graph.
  const largeGraph = tagCount > KNOWLEDGE_GRAPH_LARGE_NODE_THRESHOLD;
  const labelBudget = tagCount <= KNOWLEDGE_GRAPH_FULL_LABEL_LIMIT
    ? tagCount
    : KNOWLEDGE_GRAPH_IMPORTANT_LABEL_COUNT;
  const importantLabelIds = !reduceLabels ? null : new Set(
    network.nodes
      .filter((node) => node.kind === 'tag' && (!largeGraph || connectedNodeIds.has(node.id)))
      .sort((left, right) => right.count - left.count || left.id.localeCompare(right.id))
      .slice(0, labelBudget)
      .map((node) => node.id)
  );

  const data: ChartNodeDatum[] = network.nodes.map((node, index) => {
    const point = fixedPositions?.[node.id];
    const focused = !hasFocus || activeIds.has(node.id);
    const selected = node.id === selectedNodeId;
    const longLabel = isLongKnowledgeLabel(node.label, layoutMode);
    const fileNode = node.kind === 'file';
    const color = node.missing
      ? theme.palette.text.disabled
      : node.kind === 'tag'
      ? getTagColor(node.tag ?? node.label, tagColors, groups) ?? theme.palette.primary.main
      : node.kind === 'directory'
        ? theme.palette.warning.main
        : theme.palette.info.main;
    // Markers are kept small: symbols keep their pixel size at every zoom
    // level, a few dozen tags settle into one blob, and every extra pixel of
    // radius is a neighbour hidden. Selection is signalled by the ring and
    // the name, not by a larger circle.
    const markerScale = knowledgeGraphMarkerScale(canvasSize);
    const baseSymbolSize: number | [number, number] = node.kind === 'tag'
      ? Math.min(28, 10 + Math.sqrt(Math.max(1, node.count)) * 3.5)
      : node.kind === 'directory' ? 12 : [14, 17];
    const scaledSymbolSize: number | [number, number] = typeof baseSymbolSize === 'number'
      ? baseSymbolSize * markerScale
      : [baseSymbolSize[0] * markerScale, baseSymbolSize[1] * markerScale];
    const isolatedOverviewNode = reducedMotion && node.kind === 'tag' && !connectedNodeIds.has(node.id);
    const symbolSize = reducedMotion
      ? isolatedOverviewNode
        ? 3.5
        : Array.isArray(scaledSymbolSize)
          ? scaledSymbolSize.map((size) => Math.max(8, size * 0.25)) as [number, number]
          : Math.max(8, scaledSymbolSize * 0.25)
      : scaledSymbolSize;
    return {
      id: node.id,
      ...(point ? { x: point.x, y: point.y } : {}),
      name: node.missing ? `${node.label} · ${t('kgRelMissingShort')}` : node.label,
      kind: node.kind,
      tag: node.tag,
      path: node.path,
      missing: node.missing,
      count: node.count,
      symbol: node.kind === 'tag' ? 'circle' : node.kind === 'directory' ? 'diamond' : KNOWLEDGE_FILE_SYMBOL,
      // ECharts keeps graph symbols at screen size while roaming. A full
      // 1,000-tag overview therefore needs genuinely small isolate markers;
      // connected nodes stay prominent and carry the actual topology.
      symbolSize,
      itemStyle: {
        color: fileNode ? alpha(color, theme.palette.mode === 'dark' ? 0.28 : 0.12) : color,
        opacity: focused ? (isolatedOverviewNode && !hasFocus ? 0.32 : 0.96) : 0.12,
        borderColor: selected
          ? theme.palette.text.primary
          : fileNode ? alpha(color, 0.85) : alpha(theme.palette.common.white, 0.85),
        borderWidth: selected ? (reducedMotion ? 1.5 : 3) : reducedMotion ? 0.5 : fileNode ? 1.5 : 1,
        borderType: node.missing ? 'dashed' : 'solid',
        // A drop shadow on every node costs a blur pass per marker per frame
        // and reads as dirt once the markers sit close together.
        shadowBlur: selected ? (reducedMotion ? 5 : 14) : 0,
        shadowColor: alpha(color, 0.55),
      },
      label: {
        // Names are the default. The reduced mode keeps the important set, and
        // a name wider than the label limit is read on hover or once selected:
        // drawn, it would cover several neighbouring markers.
        show: selected || selectedEdgeEndpoints.has(node.id) || (
          focused && !longLabel && (node.kind === 'tag'
            ? !importantLabelIds || importantLabelIds.has(node.id)
            : pathCount <= KNOWLEDGE_GRAPH_FULL_LABEL_LIMIT)
        ),
        // Neighbours take different sides so their names do not stack.
        position: fileNode ? 'bottom' : staggeredKnowledgeLabelPosition(index),
        distance: fileNode ? 8 : 7,
        color: focused ? theme.palette.text.primary : theme.palette.text.disabled,
        opacity: focused ? 1 : 0.15,
        fontSize: selected ? 12 : 11,
        fontWeight: selected ? 700 : 500,
        textBorderColor: theme.palette.background.paper,
        textBorderWidth: 3,
        // A raw user tag is data, not an ECharts `{b}` / `{c}` template.
        formatter: '{b}',
      },
    };
  });

  const semanticGroups = new Map<string, string[]>();
  for (const edge of network.edges) {
    if (edge.kind !== 'semantic') continue;
    const key = [edge.source, edge.target].sort().join('\u0000');
    semanticGroups.set(key, [...(semanticGroups.get(key) ?? []), edge.id]);
  }
  const semanticCurves = new Map<string, number>();
  for (const ids of semanticGroups.values()) {
    ids.forEach((id, index) => {
      semanticCurves.set(id, ids.length === 1 ? 0.04 : (index - (ids.length - 1) / 2) * 0.16);
    });
  }
  const missingNodeIds = new Set(network.nodes.filter((node) => node.missing).map((node) => node.id));
  const nodeLabels = new Map(network.nodes.map((node) => [node.id, node.label]));
  const edges: ChartEdgeDatum[] = network.edges.map((edge) => {
    const focused = !hasFocus || (
      activeIds.has(edge.source) && activeIds.has(edge.target) &&
      (!selectedNodeId || edge.source === selectedNodeId || edge.target === selectedNodeId)
    );
    const selected = edge.id === selectedEdgeId;
    const semanticColor = edge.relationType === 'related'
      ? theme.palette.secondary.main
      : edge.relationType === 'broader'
        ? theme.palette.primary.main
        : edge.relationType === 'part-of'
          ? theme.palette.success.main
          : edge.relationType === 'depends-on'
            ? theme.palette.warning.main
            : theme.palette.info.main;
    const color = edge.kind === 'assignment'
      ? theme.palette.text.secondary
      : edge.kind === 'semantic'
        ? semanticColor
        : theme.palette.primary.main;
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      weight: edge.weight,
      kind: edge.kind,
      relationType: edge.relationType,
      sourceLabel: nodeLabels.get(edge.source),
      targetLabel: nodeLabels.get(edge.target),
      ...(edge.kind === 'semantic' && edge.directed ? { symbol: ['none', 'arrow'], symbolSize: [0, 9] } : {}),
      ...(edge.kind === 'semantic' && edge.relationType ? {
        label: { show: false, formatter: semanticRelationTypeLabel(t, edge.relationType) },
        emphasis: { label: { show: true, formatter: `${semanticRelationTypeLabel(t, edge.relationType)} ${semanticRelationArrow(edge.relationType)}` } },
      } : {}),
      lineStyle: {
        color: selected ? theme.palette.secondary.main : color,
        opacity: selected ? 0.95 : focused ? edge.kind === 'assignment' ? 0.42 : edge.kind === 'semantic' ? 0.62 : 0.28 : 0.035,
        width: selected ? 4 : edge.kind === 'assignment'
          ? 1.2
          : 1 + Math.min(5, Math.log2(edge.weight + 1) * 1.4),
        type: missingNodeIds.has(edge.source) || missingNodeIds.has(edge.target) ||
          edge.kind === 'assignment' || edge.relationType === 'depends-on'
          ? 'dashed'
          : edge.relationType === 'references' ? 'dotted' : 'solid',
        curveness: edge.kind === 'cooccurrence' ? 0.08 : edge.kind === 'semantic' ? semanticCurves.get(edge.id) ?? 0.04 : 0,
      },
    };
  });
  const semanticView = network.edges.some((edge) => edge.kind === 'semantic');
  return {
    backgroundColor: theme.palette.background.paper,
    animation: !reducedMotion,
    animationDuration: 450,
    animationDurationUpdate: 350,
    animationEasingUpdate: 'cubicOut',
    aria: {
      enabled: true,
      label: {
        enabled: true,
        description: t(semanticView
          ? 'kgSemanticNetworkSummary'
          : network.nodes.some((node) => node.kind !== 'tag') ? 'kgNetworkSummaryExpanded' : 'kgNetworkSummary', {
          tags: network.nodes.filter((node) => node.kind === 'tag').length,
          nodes: network.nodes.length,
          edges: network.edges.filter((edge) => edge.kind === (semanticView ? 'semantic' : 'cooccurrence')).length,
          files: network.nodes.filter((node) => node.kind !== 'tag').length,
        }),
      },
      decal: { show: false },
    },
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: alpha(theme.palette.background.paper, 0.97),
      borderColor: theme.palette.divider,
      textStyle: { color: theme.palette.text.primary, fontSize: 12 },
      formatter: (raw: TooltipParams) => {
        const datum = raw.data;
        if (!datum) return '';
        if (isKnowledgeGraphAnchor(datum.id)) return '';
        if (isNodeDatum(datum)) {
          const detail = datum.missing
            ? t('kgRelPathMissing')
            : datum.path || t('kgNodeResources', { count: datum.count });
          return `<strong>${escapeHtml(datum.name)}</strong><br/>${escapeHtml(detail)}`;
        }
        if (datum.kind === 'semantic' && datum.relationType) {
          return `<strong>${escapeHtml(datum.sourceLabel ?? '')} ${semanticRelationArrow(datum.relationType)} ${escapeHtml(datum.targetLabel ?? '')}</strong><br/>${escapeHtml(semanticRelationTypeLabel(t, datum.relationType))}`;
        }
        return escapeHtml(t(datum.kind === 'assignment' ? 'kgAssignedEntry' : 'tagCloudCooccurrenceCount', { count: datum.weight }));
      },
    },
    series: [{
      id: 'knowledge-network',
      type: 'graph',
      // AntV ForceAtlas2 computes large-graph coordinates off the UI thread,
      // and a settled force layout is frozen by handing its coordinates back
      // the same way: 'none' places every node at the x/y of its item.
      layout: reducedMotion || fixedPositions ? 'none' : 'force',
      // Fixed coordinates change what the coordinate system's bounding rect
      // is; the anchors keep it at the layout box (see `graphViewBox`).
      data: fixedPositions && canvasSize
        ? [...data, ...knowledgeGraphAnchorItems(canvasSize.width, canvasSize.height, layoutMode) as unknown as ChartNodeDatum[]]
        : data,
      links: edges,
      roam: true,
      // AntV coordinates are controlled React input: letting ECharts drag them
      // only in its internal layout would snap nodes back on the next render.
      // A frozen small graph rereads the live positions before every render,
      // so its nodes stay draggable.
      draggable: !reducedMotion && (!fixedPositions || frozen),
      zoom: viewport?.zoom ?? (reducedMotion ? 0.8 : layoutMode === 'narrow' ? 0.72 : layoutMode === 'compact' ? 0.85 : 1),
      center: viewport?.center ?? positionsCenter ?? ['50%', '50%'],
      scaleLimit: { min: KNOWLEDGE_GRAPH_MIN_ZOOM, max: KNOWLEDGE_GRAPH_MAX_ZOOM },
      left: layoutMode === 'narrow' ? 12 : 30,
      right: layoutMode === 'narrow' ? 12 : 40,
      top: layoutMode === 'narrow' ? 12 : 24,
      bottom: 64,
      selectedMode: 'single',
      labelLayout: { hideOverlap: true },
      force: {
        initLayout: 'circular',
        repulsion: layoutMode === 'narrow'
          ? 180
          : layoutMode === 'compact'
            ? network.nodes.length > 50 ? 220 : 170
            : network.nodes.length > 50 ? 300 : 340,
        gravity: layoutMode === 'narrow' ? 0.14 : layoutMode === 'compact' ? 0.12 : 0.06,
        edgeLength: layoutMode === 'narrow'
          ? [65, 115]
          : layoutMode === 'compact'
            ? [65, 125]
            : network.nodes.length > 50 ? [80, 160] : [110, 210],
        friction: 0.2,
        // Keep iterating synchronously until the force simulation settles.
        // Timed iterations would invalidate a completed auto-fit by moving
        // nodes again after the viewport has been calculated.
        layoutAnimation: false,
      },
      emphasis: {
        focus: 'adjacency',
        label: { show: true },
        lineStyle: { opacity: 0.85 },
      },
      blur: {
        itemStyle: { opacity: 0.12 },
        label: { opacity: 0.12 },
        lineStyle: { opacity: 0.04 },
      },
    }],
  };
}
