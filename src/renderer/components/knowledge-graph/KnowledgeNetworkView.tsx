import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Badge,
  Button,
  Chip,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Paper,
  Popover,
  Select,
  Snackbar,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import AddLinkIcon from '@mui/icons-material/AddLink';
import BookmarkIcon from '@mui/icons-material/Bookmark';
import CenterFocusStrongIcon from '@mui/icons-material/CenterFocusStrong';
import CloseIcon from '@mui/icons-material/Close';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DataObjectIcon from '@mui/icons-material/DataObject';
import DownloadIcon from '@mui/icons-material/Download';
import FitScreenIcon from '@mui/icons-material/FitScreen';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import SaveAsIcon from '@mui/icons-material/SaveAs';
import TuneIcon from '@mui/icons-material/Tune';
import ZoomInIcon from '@mui/icons-material/ZoomIn';
import ZoomOutIcon from '@mui/icons-material/ZoomOut';
import ReactECharts from 'echarts-for-react';
import { useTranslation } from 'react-i18next';
import type { DirEntry } from '-/../shared/ipc-types';
import type { FileCellData } from '-/components/file-cell';
import EmptyHint from '-/components/perspective/EmptyHint';
import LoadingOverlay from '-/components/perspective/LoadingOverlay';
import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { useDirectoryUI } from '-/hooks/DirectoryContentContextProvider';
import { buildKnowledgeNetwork, buildSemanticKnowledgeNetwork, projectKnowledgeNetwork, type KnowledgeNetworkNode } from '-/domain/knowledge-network';
import {
  filterSemanticNetwork,
  findShortestSemanticPath,
  projectSemanticNeighborhood,
  projectSemanticPath,
  type SemanticNeighborhoodDepth,
} from '-/domain/semantic-exploration';
import { SEMANTIC_RELATION_TYPES, type SemanticRelationType } from '-/../shared/semantic-relations';
import type { TagCategory } from '-/domain/tagcloud';
import {
  CATEGORY_LABEL_KEY,
  FILTERABLE_CATEGORIES,
  readPrefs,
  writePrefs,
} from '-/domain/perspective-prefs';
import { isSameOrDescendant, joinPath, parentDir } from '-/services/path-util';
import { ipcApi } from '-/services/ipc-api';
import { extractTags } from '-/services/tags';
import { echarts } from '-/services/echarts-setup';
import { buildKnowledgeNetworkOption } from './chartOptions';
import { calculateKnowledgeGraphFit, clampKnowledgeGraphZoom, type KnowledgeGraphViewport } from './graphFit';
import { relaxKnowledgeGraphLayout } from './graphRelax';
import { isKnowledgeGraphAnchor, knowledgeGraphViewBox, knowledgeGraphViewRect } from './graphViewBox';
import {
  type KnowledgeGraphChart,
  isKnowledgeGraphLayoutAnimated,
  readKnowledgeGraphPositions,
  readKnowledgeGraphRelaxNodes,
  readKnowledgeGraphLayoutPoints,
  readKnowledgeGraphViewport,
  setKnowledgeGraphLayout,
  setKnowledgeGraphViewport,
} from './graphRuntime';
import type { KnowledgeLayoutPositions } from './layoutWorkerProtocol';
import { KnowledgeGraphDetails } from './KnowledgeGraphDetails';
import { KnowledgeGraphSidePanel } from './KnowledgeGraphSidePanel';
import { SemanticExplorationControls } from './SemanticExplorationControls';
import { SemanticPathDialog, type SemanticPathQuery } from './SemanticPathDialog';
import { SemanticPathPanel } from './SemanticPathPanel';
import { SavedGraphViewsDialog } from './SavedGraphViewsDialog';
import SemanticRelationsDialog from './SemanticRelationsDialog';
import {
  createSavedKnowledgeGraphView,
  knowledgeGraphNodeRef,
  knowledgeGraphCooccurrenceOptions,
  MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS,
  MAX_SAVED_VIEWS_BYTES,
  mergeImportedKnowledgeGraphViews,
  normalizeSavedKnowledgeGraphViews,
  parseSavedKnowledgeGraphViewsImport,
  resolveKnowledgeGraphNodeRef,
  savedKnowledgeGraphViewsKey,
  savedKnowledgeGraphViewNameKey,
  serializeSavedKnowledgeGraphViews,
  updateSavedKnowledgeGraphView,
  type KnowledgeGraphViewSnapshot,
  type SavedKnowledgeGraphView,
} from './savedViews';
import { serializeKnowledgeGraphExport } from './exportModel';
import {
  automaticKnowledgeFocusNodeId,
  effectiveLabelReduction,
  NETWORK_MIN_WEIGHTS,
  NETWORK_TAG_LIMITS,
  isLongKnowledgeLabel,
  type NetworkPrefs,
  effectiveIsolateHiding,
  type GraphSidePanelState,
  type KnowledgeGraphLayoutMode,
  networkEmptyReason,
  nextSidePanelOnSettingsClose,
  nextSidePanelOnSettingsToggle,
  knowledgeNetworkTopologyKey,
  normalizeNetworkPrefs,
  retainedNeighborhoodFocus,
  shouldAutoReduceKnowledgeLabels,
  shouldAutoHideKnowledgeIsolates,
} from './networkViewState';
import { useKnowledgeGraphExport } from './useKnowledgeGraphExport';
import { useAntvKnowledgeLayout } from './useAntvKnowledgeLayout';
import { useSemanticRelations } from './useSemanticRelations';
import { useSemanticPathInspections } from './useSemanticPathInspections';

interface GraphClickParams {
  dataType?: 'node' | 'edge';
  data?: { id?: string };
}

function validPrefs(locationId: string | undefined): NetworkPrefs {
  return normalizeNetworkPrefs(readPrefs<Partial<NetworkPrefs>>(`whale.kg.network.${locationId ?? 'default'}`) ?? {});
}

export function KnowledgeNetworkView({ data }: { data: FileCellData }) {
  const { currentLocation } = useCurrentLocationContext();
  return <KnowledgeNetworkViewContent key={currentLocation?.id ?? 'default'} data={data} />;
}

function KnowledgeNetworkViewContent({ data }: { data: FileCellData }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down('lg'));
  const narrow = useMediaQuery(theme.breakpoints.down('md'));
  const chartRef = useRef<ReactECharts>(null);
  const graphContainerRef = useRef<HTMLDivElement>(null);
  const graphSizeRef = useRef<{ width: number; height: number } | null>(null);
  const viewportRef = useRef<KnowledgeGraphViewport | null>(null);
  const viewportTopologyRef = useRef<string | null>(null);
  // Coordinates frozen after the force layout settled. While this is null the
  // series runs its own simulation; once set, it is React-controlled input.
  const frozenPositionsRef = useRef<KnowledgeLayoutPositions | null>(null);
  // The freeze runs from a chart callback, outside React's data flow, so it
  // reads the node list and the layout kind through this ref. The chart
  // itself is looked up live: echarts-for-react swaps a temporary instance
  // for the real one after mount without a React render in between.
  const freezeContextRef = useRef<{ nodeIds: string[]; forceLayout: boolean }>({
    nodeIds: [],
    forceLayout: true,
  });
  // Set while a freeze is still to run for the displayed topology.
  const freezePendingRef = useRef(false);
  // Set once the user panned, zoomed, dragged or chose a viewport: the freeze
  // then spreads the markers in place instead of snapping to the auto-fit.
  const freezeInteractedRef = useRef(false);
  const selectionRef = useRef<{
    selectedNodeId: string | null;
    selectedEdge: { source: string; target: string } | null;
  }>({
    selectedNodeId: null,
    selectedEdge: null,
  });
  const { currentLocation, currentDirectoryPath, navigateTo } = useCurrentLocationContext();
  const { loading, refresh } = useDirectoryUI();
  const initialPrefs = useRef(validPrefs(currentLocation?.id));
  const [shown, setShown] = useState<TagCategory[]>(initialPrefs.current.shown);
  const [graphMode, setGraphMode] = useState(initialPrefs.current.graphMode);
  const [semanticRelationTypes, setSemanticRelationTypes] = useState<SemanticRelationType[]>(initialPrefs.current.semanticRelationTypes);
  const [semanticNodeKinds, setSemanticNodeKinds] = useState(initialPrefs.current.semanticNodeKinds);
  const [semanticNeighborhoodDepth, setSemanticNeighborhoodDepth] = useState<SemanticNeighborhoodDepth>(initialPrefs.current.semanticNeighborhoodDepth);
  const [minWeight, setMinWeight] = useState(initialPrefs.current.minWeight);
  const [maxTags, setMaxTags] = useState(initialPrefs.current.maxTags);
  const [neighborhoodMode, setNeighborhoodMode] = useState(initialPrefs.current.neighborhoodMode);
  const [hideIsolates, setHideIsolates] = useState(initialPrefs.current.hideIsolates);
  const [reduceLabels, setReduceLabels] = useState(initialPrefs.current.reduceLabels);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [expandedTag, setExpandedTag] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [chartEpoch, setChartEpoch] = useState(0);
  // Bumped after the settled layout was frozen outside React's data flow.
  const [layoutVersion, setLayoutVersion] = useState(0);
  // CSS size of the graph container, measured once it is laid out. The chart
  // mounts only once this is known: fixed coordinates need the canvas size to
  // pin the coordinate system, and the markers scale with it.
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [settingsAnchor, setSettingsAnchor] = useState<HTMLElement | null>(null);
  // Wide layouts keep the settings in the side column; a selection takes it over until the gear brings them back.
  const [graphSidePanel, setGraphSidePanel] = useState<GraphSidePanelState>({ settingsOpen: true, sideTab: 'settings' });
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const [showLargeGraphIsolates, setShowLargeGraphIsolates] = useState(false);
  const [showAllLargeGraphLabels, setShowAllLargeGraphLabels] = useState(false);
  const [showFullLargeGraphSelection, setShowFullLargeGraphSelection] = useState(false);
  const [layoutEpoch, setLayoutEpoch] = useState(0);
  const [relationsOpen, setRelationsOpen] = useState(false);
  const [pathDialogOpen, setPathDialogOpen] = useState(false);
  const [pathQuery, setPathQuery] = useState<SemanticPathQuery | null>(null);
  const [savedViewsOpen, setSavedViewsOpen] = useState(false);
  const [savedViews, setSavedViews] = useState<SavedKnowledgeGraphView[]>(() => normalizeSavedKnowledgeGraphViews(
    readPrefs(savedKnowledgeGraphViewsKey(currentLocation?.id))
  ));
  const savedViewsRef = useRef(savedViews);
  savedViewsRef.current = savedViews;
  const currentPrefs: NetworkPrefs = useMemo(() => ({
    shown, minWeight, maxTags, neighborhoodMode, hideIsolates, reduceLabels, graphMode,
    semanticRelationTypes, semanticNodeKinds, semanticNeighborhoodDepth,
  }), [shown, minWeight, maxTags, neighborhoodMode, hideIsolates, reduceLabels, graphMode, semanticRelationTypes, semanticNodeKinds, semanticNeighborhoodDepth]);
  const semanticRelations = useSemanticRelations(currentLocation?.path ?? null, currentLocation?.isReadOnly === true);

  // Do not derive the explorer from the globally filtered list. In particular,
  // clicking "filter list" must leave the graph's context intact.
  const graphEntries = useMemo(
    () => data.knowledgeGraph?.entries ?? data.entries,
    [data.knowledgeGraph, data.entries]
  );
  const deferredEntries = useDeferredValue(graphEntries);
  const semanticPaths = useSemanticPathInspections(currentLocation?.path ?? null, semanticRelations.relations, graphEntries);
  const hasTaggedEntries = useMemo(
    () => graphEntries.some((entry) => (data.tagsByName.get(entry.path)?.length ?? 0) > 0 || extractTags(entry.name).length > 0),
    [graphEntries, data.tagsByName]
  );
  const cooccurrenceNetwork = useMemo(
    () => buildKnowledgeNetwork(deferredEntries, data.tagsByName, knowledgeGraphCooccurrenceOptions({ shown, minWeight, maxTags }, expandedTag)),
    [deferredEntries, data.tagsByName, shown, minWeight, maxTags, expandedTag]
  );
  const semanticTagCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of deferredEntries) {
      const tags = new Set((data.tagsByName.get(entry.path) ?? []).map((tag) => tag.trim()).filter(Boolean));
      for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return counts;
  }, [deferredEntries, data.tagsByName]);
  // Suggestions for the relation manager come from every tag in the location, not
  // from the co-occurrence graph, which is capped by maxTags and the category filter.
  const relationTagSuggestions = useMemo(() => [...new Set([
    ...semanticTagCounts.keys(),
    ...semanticRelations.relations.flatMap((relation) => [relation.source, relation.target])
      .filter((endpoint) => endpoint.kind === 'tag')
      .map((endpoint) => endpoint.kind === 'tag' ? endpoint.tag : ''),
  ])].sort(), [semanticTagCounts, semanticRelations.relations]);
  const semanticNetwork = useMemo(
    () => buildSemanticKnowledgeNetwork(cooccurrenceNetwork, semanticRelations.relations, semanticPaths.inspections, currentLocation?.path, semanticTagCounts),
    [cooccurrenceNetwork, semanticRelations.relations, semanticPaths.inspections, currentLocation?.path, semanticTagCounts]
  );
  const network = graphMode === 'semantic' ? semanticNetwork : cooccurrenceNetwork;
  const filteredNetwork = useMemo(
    () => graphMode === 'semantic'
      ? filterSemanticNetwork(network, { relationTypes: semanticRelationTypes, nodeKinds: semanticNodeKinds })
      : network,
    [graphMode, network, semanticRelationTypes, semanticNodeKinds]
  );
  const neighborhoodNetwork = useMemo(
    () => graphMode === 'semantic' && selectedNodeId && semanticNeighborhoodDepth > 0
      ? projectSemanticNeighborhood(filteredNetwork, selectedNodeId, semanticNeighborhoodDepth)
      : filteredNetwork,
    [graphMode, filteredNetwork, selectedNodeId, semanticNeighborhoodDepth]
  );
  const pathResult = useMemo(
    () => graphMode === 'semantic' && pathQuery
      ? findShortestSemanticPath(filteredNetwork, pathQuery.sourceId, pathQuery.targetId, pathQuery.direction)
      : null,
    [graphMode, filteredNetwork, pathQuery]
  );
  const pathNetwork = useMemo(
    () => pathResult ? projectSemanticPath(filteredNetwork, pathResult) : null,
    [filteredNetwork, pathResult]
  );
  const exploredNetwork = pathNetwork ?? neighborhoodNetwork;

  const selectedNode = filteredNetwork.nodes.find((node) => node.id === selectedNodeId) ?? null;
  const selectedEdge = filteredNetwork.edges.find((edge) => edge.id === selectedEdgeId) ?? null;
  const autoHideIsolates = !showLargeGraphIsolates && shouldAutoHideKnowledgeIsolates(exploredNetwork);
  const effectiveHideIsolates = effectiveIsolateHiding({ graphMode, hideIsolates, autoHideIsolates });
  const autoFocusNodeId = showFullLargeGraphSelection || pathQuery
    ? null
    : automaticKnowledgeFocusNodeId(exploredNetwork, selectedNodeId, selectedEdge);

  const displayNetwork = useMemo(
    () => projectKnowledgeNetwork(exploredNetwork, {
      hideIsolates: effectiveHideIsolates,
      focusNodeId: pathResult || (graphMode === 'semantic' && selectedNodeId && semanticNeighborhoodDepth > 0)
        ? null
        : graphMode === 'cooccurrence' && neighborhoodMode ? selectedNodeId : autoFocusNodeId,
      preserveNodeIds: [
        ...(selectedNodeId ? [selectedNodeId] : []),
        ...(!selectedNodeId && expandedTag ? [`tag:${expandedTag}`] : []),
        ...(pathResult?.nodeIds ?? []),
      ],
    }),
    [exploredNetwork, effectiveHideIsolates, neighborhoodMode, selectedNodeId, autoFocusNodeId, expandedTag, pathResult, graphMode, semanticNeighborhoodDepth]
  );
  const displayTopologyKey = useMemo(
    () => knowledgeNetworkTopologyKey(displayNetwork),
    [displayNetwork]
  );
  const usesAntvLayout = displayNetwork.nodes.length > 120 || displayNetwork.edges.length > 3000;
  const antvLayout = useAntvKnowledgeLayout(displayNetwork, displayTopologyKey, layoutEpoch);
  if (viewportTopologyRef.current !== displayTopologyKey) {
    viewportTopologyRef.current = displayTopologyKey;
    viewportRef.current = null;
    frozenPositionsRef.current = null;
  }
  freezeContextRef.current = {
    nodeIds: displayNetwork.nodes.map((node) => node.id),
    forceLayout: !usesAntvLayout,
  };
  const autoHiddenIsolateCount = Math.max(0, displayNetwork.hiddenTagCount - exploredNetwork.hiddenTagCount);

  selectionRef.current = { selectedNodeId, selectedEdge };
  const tagNodes = useMemo(() => filteredNetwork.nodes.filter((node) => node.kind === 'tag'), [filteredNetwork.nodes]);

  useEffect(() => {
    writePrefs(`whale.kg.network.${currentLocation?.id ?? 'default'}`, currentPrefs);
  }, [currentLocation?.id, currentPrefs]);

  const changeGraphMode = (next: 'cooccurrence' | 'semantic') => {
    if (next === graphMode) return;
    setGraphMode(next);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setExpandedTag(null);
    setSearch('');
    setShowFullLargeGraphSelection(false);
    setShowLargeGraphIsolates(false);
    setShowAllLargeGraphLabels(false);
    setPathQuery(null);
  };

  useEffect(() => {
    const element = graphContainerRef.current;
    if (!element) return undefined;
    const measure = (): { width: number; height: number } => {
      const { width, height } = element.getBoundingClientRect();
      return width > 0 && height > 0 ? { width, height } : { width: 0, height: 0 };
    };
    // Measured once the container is laid out, so the chart mounts with its
    // canvas size already known. A sizeless container (a hidden tab, a test
    // DOM) still mounts the chart, with default marker sizes and no anchors.
    const initial = measure();
    graphSizeRef.current = initial.width > 0 ? initial : null;
    setCanvasSize(initial);
    if (typeof ResizeObserver === 'undefined') return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let observedSize = { width: 0, height: 0 };
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      const height = entry.contentRect.height;
      if (width <= 0 || height <= 0) return;
      observedSize = { width, height };
      const previous = graphSizeRef.current;
      if (!previous || Math.abs(previous.width - width) > 24 || Math.abs(previous.height - height) > 24) {
        if (timer) clearTimeout(timer);
        // ECharts resizes its canvas automatically, but a force graph keeps its
        // old pan/layout, and a chart mounted without a size has no anchors.
        // Recreate it after the resize settles to fit the graph.
        timer = setTimeout(() => {
          graphSizeRef.current = observedSize;
          setCanvasSize(observedSize);
          // Graph center is expressed in the old canvas coordinate space.
          // Never carry it across a resize/remount; the new chart starts neutral
          // and the scheduled fit uses its own dimensions and layout rectangle.
          viewportRef.current = null;
          setChartEpoch((value) => value + 1);
        }, 180);
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (selectedNodeId && !filteredNetwork.nodes.some((node) => node.id === selectedNodeId)) {
      setSelectedNodeId(null);
      setSearch('');
    }
    if (selectedEdgeId && !filteredNetwork.edges.some((edge) => edge.id === selectedEdgeId)) {
      setSelectedEdgeId(null);
    }
    if (expandedTag && !network.nodes.some((node) => node.id === `tag:${expandedTag}`)) {
      setExpandedTag(null);
    }
  }, [filteredNetwork, network, selectedNodeId, selectedEdgeId, expandedTag]);

  const selectNode = useCallback((id: string | null) => {
    setPathQuery(null);
    setShowFullLargeGraphSelection(false);
    setSelectedEdgeId(null);
    setSelectedNodeId(id);
    if (id) setGraphSidePanel((current) => ({ ...current, sideTab: 'details' }));
    const node = id ? filteredNetwork.nodes.find((candidate) => candidate.id === id) : null;
    setSearch(node?.label ?? '');
    if (id?.startsWith('tag:') && expandedTag && id !== `tag:${expandedTag}`) {
      setExpandedTag(null);
    }
  }, [filteredNetwork.nodes, expandedTag]);

  const selectEdge = useCallback((id: string | null) => {
    setPathQuery(null);
    setShowFullLargeGraphSelection(false);
    const edge = id ? filteredNetwork.edges.find((candidate) => candidate.id === id) ?? null : null;
    setSelectedNodeId((current) => retainedNeighborhoodFocus(current, edge, graphMode === 'cooccurrence' && neighborhoodMode));
    setSelectedEdgeId(id);
    if (id) setGraphSidePanel((current) => ({ ...current, sideTab: 'details' }));
    setSearch('');
  }, [filteredNetwork.edges, graphMode, neighborhoodMode]);

  const resetFocus = useCallback(() => {
    setShowFullLargeGraphSelection(false);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setExpandedTag(null);
    setSearch('');
    setPathQuery(null);
  }, []);

  const closeDetails = useCallback(() => {
    setShowFullLargeGraphSelection(false);
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
    setExpandedTag(null);
    setSearch('');
  }, []);

  const openEntry = useCallback((entry: DirEntry) => {
    if (!entry.isDirectory && currentDirectoryPath && parentDir(entry.path) !== currentDirectoryPath) {
      navigateTo(parentDir(entry.path));
    }
    data.onOpen(entry);
  }, [currentDirectoryPath, data, navigateTo]);

  const revealSemanticNode = useCallback(async (node: KnowledgeNetworkNode) => {
    if (!node.path || node.pathStatus !== node.kind) return;
    try {
      if (node.kind === 'directory') {
        navigateTo(node.path);
        return;
      }
      const parent = parentDir(node.path);
      const siblings = await ipcApi.listDirectory(parent);
      const entry = siblings.find((candidate) =>
        isSameOrDescendant(candidate.path, node.path!) && isSameOrDescendant(node.path!, candidate.path)
      );
      if (!entry) {
        setNotice(t('kgRelPathMissing'));
        return;
      }
      openEntry(entry);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    }
  }, [navigateTo, openEntry, t]);

  const layoutMode: KnowledgeGraphLayoutMode = narrow ? 'narrow' : compact ? 'compact' : 'wide';
  const expandedCount = displayNetwork.nodes.filter((node) => node.kind !== 'tag').length;
  const displayTagCount = displayNetwork.nodes.length - expandedCount;
  // A large graph starts with only the connected core named, the way it starts
  // with isolates hidden; "show all names" in the status overlay overrides it.
  const autoReduceLabels = !showAllLargeGraphLabels && shouldAutoReduceKnowledgeLabels(displayTagCount);
  const labelsReduced = effectiveLabelReduction({ reduceLabels, autoReduceLabels, tagCount: displayTagCount });
  const hiddenLongLabelCount = useMemo(
    () => displayNetwork.nodes.filter((node) => isLongKnowledgeLabel(node.label, layoutMode)
      && node.id !== selectedNodeId
      && node.id !== selectedEdge?.source && node.id !== selectedEdge?.target).length,
    [displayNetwork, layoutMode, selectedNodeId, selectedEdge]
  );

  const frozenPositions = frozenPositionsRef.current;
  const option = useMemo(
    () => {
      // A remount must reread the ref even when no React state option changed.
      void chartEpoch;
      void layoutVersion;
      // Once frozen the chart owns the coordinates: a node may have been
      // dragged since, and a remount still renders against the outgoing
      // instance. The stored ones only stand in when no chart can be read.
      const chart = chartRef.current?.getEchartsInstance() ?? null;
      const live = frozenPositions && chart ? readKnowledgeGraphPositions(chart, freezeContextRef.current.nodeIds) : null;
      return buildKnowledgeNetworkOption({
        network: displayNetwork,
        selectedNodeId,
        selectedEdgeId,
        tagColors: data.tagColors,
        groups: data.groups,
        theme,
        t,
        layoutMode,
        viewport: viewportRef.current,
        localFocus: !!autoFocusNodeId,
        canvasSize,
        positions: usesAntvLayout ? antvLayout.positions : live ?? frozenPositions,
        frozen: !usesAntvLayout && !!frozenPositions,
        reduceLabels: labelsReduced,
      });
    },
    [displayNetwork, selectedNodeId, selectedEdgeId, autoFocusNodeId, data.tagColors, data.groups, theme, t, layoutMode, canvasSize, chartEpoch, layoutVersion, usesAntvLayout, antvLayout.positions, labelsReduced, frozenPositions]
  );

  // Selection changes emphasis only. Fit always uses the complete displayed
  // topology so an active node/edge cannot hide the rest off-canvas.
  const measureFit = useCallback((chart: KnowledgeGraphChart) => {
    const points = readKnowledgeGraphLayoutPoints(chart);
    const viewport = readKnowledgeGraphViewport(chart);
    if (!viewport) return null;
    const fit = calculateKnowledgeGraphFit(points, chart.getWidth(), chart.getHeight(), viewport.zoom);
    return fit ? { viewport, fit } : null;
  }, []);
  // Returns false, and leaves the chart alone, when its first render has not
  // happened yet (no series, so no viewport to read).
  const applyFit = useCallback((options?: { pin?: boolean }): boolean => {
    const chart = chartRef.current?.getEchartsInstance();
    if (!chart) return false;
    const measured = measureFit(chart);
    if (!measured) return false;
    viewportRef.current = setKnowledgeGraphViewport(chart, measured.fit, options);
    return true;
  }, [measureFit]);

  // The settled force layout is the shape of the graph; the pixels it leaves
  // are not. Markers keep their size at every zoom and the auto-fit zooms
  // until the bounding box fills the canvas, so the dense core of a few dozen
  // tags ends up as a pile of stacked circles. Once the chart goes quiet: read
  // the live coordinates, spread the overlapping footprints on the canvas, and
  // hand the result back as fixed coordinates with the simulation switched
  // off, so it neither drifts nor costs main-thread time any more. The result
  // is written as the canvas pixels it was computed as, which is what a
  // coordinate is in a view centred on the layout box at zoom 1 (see
  // `graphViewBox`): the force layout's own extent no longer matters, so
  // nothing is rescaled behind the spread's back.
  const freezeKnowledgeGraphLayout = useCallback((): boolean => {
    const { nodeIds, forceLayout } = freezeContextRef.current;
    if (!forceLayout) return false;
    const chart = chartRef.current?.getEchartsInstance();
    if (!chart) return false;
    const positions = readKnowledgeGraphPositions(chart, nodeIds);
    const nodes = readKnowledgeGraphRelaxNodes(chart);
    const measured = measureFit(chart);
    if (!positions || !nodes || !measured) return false;
    const width = chart.getWidth();
    const height = chart.getHeight();
    const rect = knowledgeGraphViewRect(width, height, knowledgeGraphViewBox(layoutMode));
    // Roaming before the chart went quiet keeps what is on screen — every
    // node stays at its pixel — unless the viewport has pushed nodes out of
    // the layout box, where a coordinate is no longer a pixel at zoom 1 (see
    // `graphViewBox`). Such a viewport gives way to the fit.
    const keepViewport = freezeInteractedRef.current
      && Object.values(positions).every((point) => point.x >= rect.x && point.x <= rect.x + rect.width
        && point.y >= rect.y && point.y <= rect.y + rect.height);
    const relaxed = relaxKnowledgeGraphLayout(nodes, {
      width,
      height,
      zoom: measured.viewport.zoom,
      fitToView: !keepViewport,
    });
    const viewport: KnowledgeGraphViewport = { center: [rect.x + rect.width / 2, rect.y + rect.height / 2], zoom: 1 };
    if (!setKnowledgeGraphLayout(chart, relaxed, viewport)) return false;
    const frozen: Record<string, { x: number; y: number }> = {};
    for (const id of nodeIds) {
      const point = relaxed.get(id);
      frozen[id] = point ? { x: point[0], y: point[1] } : positions[id];
    }
    frozenPositionsRef.current = frozen;
    viewportRef.current = viewport;
    setLayoutVersion((version) => version + 1);
    return true;
  }, [layoutMode, measureFit]);

  // Runs the end of the auto-fit cycle for whichever layout is on screen: the
  // force layout is frozen in place, the worker layout is fitted to the
  // canvas. False means the chart has not rendered yet and this is to be
  // called again (the chart's `finished` event).
  const settleGraph = useCallback((): boolean => {
    const done = freezeContextRef.current.forceLayout ? freezeKnowledgeGraphLayout() : applyFit();
    if (done) freezePendingRef.current = false;
    return done;
  }, [applyFit, freezeKnowledgeGraphLayout]);

  const cancelAutoFit = useCallback(() => {
    freezeInteractedRef.current = true;
  }, []);

  const syncViewport = useCallback(() => {
    cancelAutoFit();
    const chart = chartRef.current?.getEchartsInstance();
    if (chart) viewportRef.current = readKnowledgeGraphViewport(chart);
  }, [cancelAutoFit]);

  const chartEvents = useMemo(() => ({
    click: (params: GraphClickParams) => {
      if (!params.data?.id || isKnowledgeGraphAnchor(params.data.id)) return;
      if (params.dataType === 'node') selectNode(params.data.id);
      if (params.dataType === 'edge') selectEdge(params.data.id);
    },
    // The chart goes quiet once the entry animation and the force layout are
    // done: settle right then.
    finished: () => {
      if (freezePendingRef.current) settleGraph();
    },
    graphRoam: syncViewport,
    dragstart: cancelAutoFit,
  }), [selectNode, selectEdge, settleGraph, syncViewport, cancelAutoFit]);

  const handleChartReady = useCallback((chart: KnowledgeGraphChart) => {
    if (freezePendingRef.current && !isKnowledgeGraphLayoutAnimated(chart)) settleGraph();
  }, [settleGraph]);

  const persistSavedViews = (views: SavedKnowledgeGraphView[]) => {
    localStorage.setItem(savedKnowledgeGraphViewsKey(currentLocation?.id), serializeSavedKnowledgeGraphViews(views));
    savedViewsRef.current = views;
    setSavedViews(views);
  };

  const currentViewSnapshot = (): { snapshot: KnowledgeGraphViewSnapshot; droppedQuery: boolean } => {
    const selected = selectedNodeId ? network.nodes.find((node) => node.id === selectedNodeId) : null;
    const focusNode = selected ? knowledgeGraphNodeRef(selected, currentLocation?.path) : null;
    const source = pathQuery ? semanticNetwork.nodes.find((node) => node.id === pathQuery.sourceId) : null;
    const target = pathQuery ? semanticNetwork.nodes.find((node) => node.id === pathQuery.targetId) : null;
    const sourceRef = source ? knowledgeGraphNodeRef(source, currentLocation?.path) : null;
    const targetRef = target ? knowledgeGraphNodeRef(target, currentLocation?.path) : null;
    const path = pathQuery && sourceRef && targetRef
      ? { source: sourceRef, target: targetRef, direction: pathQuery.direction }
      : null;
    return {
      snapshot: { prefs: currentPrefs, focusNode, path, expandedTag },
      droppedQuery: Boolean((pathQuery && !path) || (selected && !focusNode)),
    };
  };
  const newViewId = () => globalThis.crypto?.randomUUID?.() ?? `view-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const saveCurrentView = (name: string): boolean => {
    const trimmed = name.trim();
    if (savedViews.length >= MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS || savedViews.some((view) => savedKnowledgeGraphViewNameKey(view.name) === savedKnowledgeGraphViewNameKey(trimmed))) {
      setNotice(t('kgSavedViewNotSaved'));
      return false;
    }
    try {
      const { snapshot, droppedQuery } = currentViewSnapshot();
      const view = createSavedKnowledgeGraphView(trimmed, snapshot, newViewId(), Date.now());
      persistSavedViews([...savedViews, view]);
      setNotice(t(droppedQuery ? 'kgSavedViewSavedWithoutQuery' : 'kgSavedViewSaved', { name: view.name }));
      return true;
    } catch {
      setNotice(t('kgSavedViewWriteFailed'));
      return false;
    }
  };

  const updateView = (id: string): boolean => {
    const view = savedViews.find((candidate) => candidate.id === id);
    if (!view) return false;
    try {
      const { snapshot, droppedQuery } = currentViewSnapshot();
      const updated = updateSavedKnowledgeGraphView(view, snapshot, Date.now());
      persistSavedViews(savedViews.map((candidate) => candidate.id === id ? updated : candidate));
      setNotice(t(droppedQuery ? 'kgSavedViewUpdatedWithoutQuery' : 'kgSavedViewUpdated', { name: view.name }));
      return true;
    } catch {
      setNotice(t('kgSavedViewWriteFailed'));
      return false;
    }
  };

  const exportViews = async (): Promise<void> => {
    if (!currentDirectoryPath || savedViews.length === 0) return;
    try {
      const defaultPath = joinPath(currentDirectoryPath, `knowledge-graph-views-${currentLocation?.id ?? 'default'}-${Date.now()}.json`);
      const destination = await ipcApi.saveTextDialog(defaultPath);
      if (!destination) return;
      await ipcApi.writeTextFile(destination, serializeSavedKnowledgeGraphViews(savedViews));
    } catch {
      setNotice(t('kgSavedViewsExportFailed'));
      return;
    }
    // The file is on disk from here on, so the export counts as done. The list
    // refresh that follows only shows the new file; the list reports its own
    // failures, and they must not be shown as a failed export.
    setNotice(t('kgSavedViewsExported', { count: savedViews.length }));
    await refresh().catch(() => undefined);
  };

  const importViews = async (file: File): Promise<boolean> => {
    if (file.size > MAX_SAVED_VIEWS_BYTES) { setNotice(t('kgViewsImportFailed')); return false; }
    let parsed: ReturnType<typeof parseSavedKnowledgeGraphViewsImport>;
    try { parsed = parseSavedKnowledgeGraphViewsImport(await file.text()); }
    catch { setNotice(t('kgViewsImportFailed')); return false; }
    try {
      const merged = mergeImportedKnowledgeGraphViews(savedViewsRef.current, parsed.views, parsed.views.map(() => newViewId()));
      const skipped = parsed.skipped + merged.skipped;
      if (merged.imported === 0) { setNotice(t('kgViewsImportNone', { skipped })); return false; }
      persistSavedViews(merged.views);
      setNotice(t('kgViewsImported', { imported: merged.imported, renamed: merged.renamed, skipped }));
      return true;
    } catch {
      setNotice(t('kgSavedViewWriteFailed'));
      return false;
    }
  };

  const applySavedView = (view: SavedKnowledgeGraphView) => {
    if (view.prefs.graphMode === 'semantic' && semanticRelations.status !== 'ready') {
      setNotice(t('kgSavedViewNotReady'));
      return;
    }
    const targetCooccurrence = buildKnowledgeNetwork(
      deferredEntries,
      data.tagsByName,
      knowledgeGraphCooccurrenceOptions(view.prefs, view.expandedTag)
    );
    const targetBase = view.prefs.graphMode === 'semantic'
      ? buildSemanticKnowledgeNetwork(targetCooccurrence, semanticRelations.relations, semanticPaths.inspections, currentLocation?.path, semanticTagCounts)
      : targetCooccurrence;
    const targetFiltered = view.prefs.graphMode === 'semantic'
      ? filterSemanticNetwork(targetBase, { relationTypes: view.prefs.semanticRelationTypes, nodeKinds: view.prefs.semanticNodeKinds })
      : targetBase;
    const available = new Set(targetFiltered.nodes.map((node) => node.id));
    let unavailable = false;
    const resolvedFocus = view.focusNode ? resolveKnowledgeGraphNodeRef(view.focusNode, targetBase, currentLocation?.path) : null;
    const focusNodeId = resolvedFocus && available.has(resolvedFocus) ? resolvedFocus : null;
    if (view.focusNode && !focusNodeId) unavailable = true;
    let path: SemanticPathQuery | null = null;
    if (view.prefs.graphMode === 'semantic' && view.path) {
      const sourceId = resolveKnowledgeGraphNodeRef(view.path.source, targetBase, currentLocation?.path);
      const targetId = resolveKnowledgeGraphNodeRef(view.path.target, targetBase, currentLocation?.path);
      if (sourceId && targetId && available.has(sourceId) && available.has(targetId)) {
        path = { sourceId, targetId, direction: view.path.direction };
      } else unavailable = true;
    } else if (view.path) unavailable = true;
    setShown([...view.prefs.shown]);
    setGraphMode(view.prefs.graphMode);
    setSemanticRelationTypes([...view.prefs.semanticRelationTypes]);
    setSemanticNodeKinds([...view.prefs.semanticNodeKinds]);
    setSemanticNeighborhoodDepth(view.prefs.semanticNeighborhoodDepth);
    setMinWeight(view.prefs.minWeight);
    setMaxTags(view.prefs.maxTags);
    setNeighborhoodMode(view.prefs.neighborhoodMode);
    setHideIsolates(view.prefs.hideIsolates);
    setReduceLabels(view.prefs.reduceLabels);
    setSelectedNodeId(focusNodeId);
    setSelectedEdgeId(null);
    setExpandedTag(view.expandedTag);
    setSearch('');
    setShowFullLargeGraphSelection(false);
    setShowLargeGraphIsolates(false);
    setShowAllLargeGraphLabels(false);
    setPathQuery(path);
    if (path) setGraphSidePanel((current) => ({ ...current, sideTab: 'details' }));
    setSavedViewsOpen(false);
    setNotice(t(unavailable ? 'kgSavedViewUnavailable' : 'kgSavedViewApplied', { name: view.name }));
  };

  const getJson = useCallback(() => serializeKnowledgeGraphExport({
    network: displayNetwork,
    prefs: currentPrefs,
    focusNodeId: selectedNodeId,
    pathQuery,
    pathResult,
    locationRoot: currentLocation?.path,
    exportedAt: new Date().toISOString(),
  }), [displayNetwork, currentPrefs, selectedNodeId, pathQuery, pathResult, currentLocation?.path]);

  const { saving, jsonSaving, error: exportError, clearError: clearExportError, handleSave, handleSaveAs, copy, exportJson } = useKnowledgeGraphExport({
    chartRef,
    theme,
    locationId: currentLocation?.id,
    setNotice,
    t,
    getJson,
  });

  const zoom = (factor: number) => {
    cancelAutoFit();
    const chart = chartRef.current?.getEchartsInstance();
    if (!chart) return;
    const viewport = readKnowledgeGraphViewport(chart);
    if (!viewport) return;
    const next = clampKnowledgeGraphZoom(viewport.zoom, factor);
    if (next === viewport.zoom) return;
    // Keep ECharts' center unchanged: its view rectangle is intentionally
    // inset, so using the DOM canvas center would add a small pan every click.
    viewportRef.current = setKnowledgeGraphViewport(chart, { ...viewport, zoom: next });
  };

  const fitGraph = useCallback(() => {
    cancelAutoFit();
    applyFit();
  }, [applyFit, cancelAutoFit]);

  const graphReady = !usesAntvLayout || (antvLayout.status === 'ready' && !!antvLayout.positions);
  const graphControlsDisabled = displayNetwork.nodes.length === 0 || !graphReady;

  useEffect(() => {
    cancelAutoFit();
    if (loading || !graphReady || displayNetwork.nodes.length === 0) return undefined;
    // Force layout and the details-panel resize can both outlive the first
    // paint. The settle waits for the chart to go quiet, then fits the
    // viewport, spreads the stacked markers where the force layout settled
    // and freezes the coordinates, so later zooms, saved views and reveal do
    // not reshuffle the graph. The auto-fit is cancelled as soon as the user
    // pans, zooms, or explicitly chooses a viewport; the freeze is not, it
    // keeps the chosen viewport instead of applying the auto-fit.
    // echarts-for-react mounts a temporary, option-less instance first and
    // the real one a frame later, so nothing is read from the chart here: a
    // chart with an animation reports `finished` to its bound handler, one
    // with fixed coordinates reports it inside its own first render, before
    // any handler could be bound, and is settled from `onChartReady`.
    // fitGraph (the toolbar button) cancels whatever is still pending.
    freezePendingRef.current = true;
    freezeInteractedRef.current = false;
    return cancelAutoFit;
  }, [displayTopologyKey, chartEpoch, displayNetwork.nodes.length, cancelAutoFit, loading, graphReady, canvasSize]);

  const hiddenNodeCount = graphMode === 'semantic' ? filteredNetwork.hiddenTagCount : displayNetwork.hiddenTagCount;
  const hiddenRelationCount = graphMode === 'semantic' ? filteredNetwork.hiddenEdgeCount : displayNetwork.hiddenEdgeCount;
  const hiddenCount = hiddenNodeCount + hiddenRelationCount;
  const hasSelection = !!(selectedNode || selectedEdge || expandedTag || pathQuery);
  const networkSummary = t(graphMode === 'semantic' ? 'kgSemanticNetworkSummary' : expandedCount > 0 ? 'kgNetworkSummaryExpanded' : 'kgNetworkSummary', {
    tags: displayTagCount,
    nodes: displayNetwork.nodes.length,
    edges: displayNetwork.edges.filter((edge) => edge.kind === (graphMode === 'semantic' ? 'semantic' : 'cooccurrence')).length,
    files: expandedCount,
  });
  const emptyReason = networkEmptyReason({
    graphMode,
    hasTaggedEntries,
    unfilteredNodeCount: network.nodes.length,
    exploredNodeCount: exploredNetwork.nodes.length,
    hideIsolates: effectiveHideIsolates,
  });
  const emptyMessage = emptyReason === 'noRelations'
    ? t('kgRelEmptyGraph')
    : emptyReason === 'noMatchingRelations'
    ? t('kgExploreNoMatches')
    : emptyReason === 'isolatesHidden'
    ? t(graphMode === 'semantic' ? 'kgSemanticAllIsolated' : 'kgAllIsolated')
    : emptyReason === 'noTaggedEntries'
    ? t('knowledgeGraphEmpty')
    : t('kgNoMatchingTags');

  const limitControls = (
    <>
      <FormControl size="small" fullWidth>
        <InputLabel id="kg-min-weight-label">{t('kgMinWeight')}</InputLabel>
        <Select
          labelId="kg-min-weight-label"
          label={t('kgMinWeight')}
          value={minWeight}
          data-testid="kg-min-weight"
          onChange={(event) => setMinWeight(Number(event.target.value))}
        >
          {NETWORK_MIN_WEIGHTS.map((value) => <MenuItem key={value} value={value}>≥ {value}</MenuItem>)}
        </Select>
      </FormControl>
      <FormControl size="small" fullWidth>
        <InputLabel id="kg-max-tags-label">{t('kgMaxTags')}</InputLabel>
        <Select
          labelId="kg-max-tags-label"
          label={t('kgMaxTags')}
          value={maxTags}
          data-testid="kg-max-tags"
          onChange={(event) => setMaxTags(Number(event.target.value))}
        >
          {NETWORK_TAG_LIMITS.map((value) => (
            <MenuItem key={value} value={value}>{value === 0 ? t('kgAllTags') : value}</MenuItem>
          ))}
        </Select>
      </FormControl>
    </>
  );

  const viewScopeControl = (
    <FormControl size="small" fullWidth>
      <InputLabel id="kg-view-mode-label">{t('kgViewMode')}</InputLabel>
      <Select
        labelId="kg-view-mode-label"
        label={t('kgViewMode')}
        value={neighborhoodMode ? 'neighborhood' : 'full'}
        data-testid="kg-view-mode"
        onChange={(event) => setNeighborhoodMode(event.target.value === 'neighborhood')}
      >
        <MenuItem value="full">{t('kgFullNetwork')}</MenuItem>
        <MenuItem value="neighborhood">{t('kgNeighborhood')}</MenuItem>
      </Select>
    </FormControl>
  );

  const categoryControls = (
    <ToggleButtonGroup size="small" value={shown} onChange={(_, next: TagCategory[]) => setShown(next)} sx={{ flexWrap: 'wrap' }}>
      {FILTERABLE_CATEGORIES.map((category) => (
        <ToggleButton key={category} value={category} size="small">{t(CATEGORY_LABEL_KEY[category])}</ToggleButton>
      ))}
    </ToggleButtonGroup>
  );

  /** Undoes both ways isolated tags disappear: the automatic large-graph collapse and the manual toggle. */
  const showIsolates = () => {
    setHideIsolates(false);
    setShowLargeGraphIsolates(true);
  };

  const isolateControl = (
    <Tooltip title={t('kgHideIsolatesHint')}>
      <ToggleButton
        value="hide-isolates"
        size="small"
        selected={effectiveHideIsolates}
        data-testid="kg-hide-isolates"
        onChange={() => {
          if (effectiveHideIsolates) {
            showIsolates();
          } else {
            setHideIsolates(true);
            setShowLargeGraphIsolates(false);
          }
        }}
      >
        {t('kgHideIsolates')}
      </ToggleButton>
    </Tooltip>
  );

  const labelControl = (
    <Tooltip title={t('kgReduceLabelsHint')}>
      <ToggleButton
        value="reduce-labels"
        size="small"
        selected={reduceLabels}
        data-testid="kg-reduce-labels"
        onChange={() => setReduceLabels((current) => !current)}
      >
        {t('kgReduceLabels')}
      </ToggleButton>
    </Tooltip>
  );

  const resetSemanticExploration = () => {
    setSemanticRelationTypes([...SEMANTIC_RELATION_TYPES]);
    setSemanticNodeKinds(['tag', 'file', 'directory']);
    setSemanticNeighborhoodDepth(0);
    setPathQuery(null);
  };

  const semanticExplorationControls = (
    <SemanticExplorationControls
      relationTypes={semanticRelationTypes}
      nodeKinds={semanticNodeKinds}
      depth={semanticNeighborhoodDepth}
      hasSelection={!!selectedNode}
      pathDisabled={filteredNetwork.nodes.length < 2}
      onRelationTypes={setSemanticRelationTypes}
      onNodeKinds={setSemanticNodeKinds}
      onDepth={setSemanticNeighborhoodDepth}
      onFindPath={() => setPathDialogOpen(true)}
      onReset={resetSemanticExploration}
    />
  );

  const hasDetailsSelection = !!(selectedNode || selectedEdge);
  // A selection or a path result always owns the column; the settings only
  // claim it while they are open and the user has not switched to the details.
  const contextualPanel = !!(pathQuery || hasDetailsSelection);
  // Wide layouts keep the column (details when the settings are closed); only
  // compact layouts drop it until something is selected.
  const showSideColumn = !compact || hasSelection;
  const settingsPanelShowing = !compact && graphSidePanel.settingsOpen && graphSidePanel.sideTab === 'settings';
  const settingsVisible = compact ? !!settingsAnchor : settingsPanelShowing;
  // Status chips carry actions that apply to the canvas (show isolates, show
  // the full network), so they stay in reach whatever the side column shows:
  // a row under the toolbar on compact layouts, an overlay in the canvas
  // bottom-left corner on wide ones. They never depend on the settings panel.
  const hasStatusNotices = autoHideIsolates
    || autoReduceLabels
    || ((graphMode !== 'cooccurrence' || !neighborhoodMode) && !!autoFocusNodeId)
    || hiddenCount > 0
    || !!displayNetwork.edgeScanTruncated
    || displayNetwork.hiddenFileCount > 0
    || (graphMode === 'cooccurrence' && neighborhoodMode);

  const toggleSettings = (event: ReactMouseEvent<HTMLElement>) => {
    if (compact) {
      setSettingsAnchor(event.currentTarget);
      return;
    }
    setGraphSidePanel((current) => nextSidePanelOnSettingsToggle(current));
  };
  const closeSettings = () => setGraphSidePanel((current) => nextSidePanelOnSettingsClose(current, contextualPanel));

  const statusNotices = (
    <>
      {graphMode === 'cooccurrence' && neighborhoodMode && !selectedNode && (
        <Chip size="small" color="info" variant="outlined" data-testid="kg-neighborhood-hint" label={t('kgNeighborhoodHint')} />
      )}
      {graphMode === 'cooccurrence' && neighborhoodMode && selectedNode && (
        <Chip size="small" color="primary" variant="outlined" data-testid="kg-neighborhood-status" label={t('kgNeighborhoodStatus', { visible: displayTagCount, total: tagNodes.length })} />
      )}
      {autoHideIsolates && (
        <>
          <Chip size="small" color="primary" variant="outlined" data-testid="kg-auto-isolates" label={t('kgAutoHiddenIsolates', { count: autoHiddenIsolateCount })} />
          <Button size="small" data-testid="kg-show-isolates" onClick={showIsolates}>{t('kgShowIsolates')}</Button>
        </>
      )}
      {autoReduceLabels && (
        <>
          <Chip size="small" color="primary" variant="outlined" data-testid="kg-auto-labels" label={t('kgAutoLabels')} />
          <Button size="small" data-testid="kg-show-all-labels" onClick={() => setShowAllLargeGraphLabels(true)}>{t('kgShowAllLabels')}</Button>
        </>
      )}
      {(graphMode !== 'cooccurrence' || !neighborhoodMode) && autoFocusNodeId && (
        <>
          <Chip size="small" color="primary" variant="outlined" data-testid="kg-auto-focus" label={t('kgAutoFocus')} />
          <Button size="small" data-testid="kg-show-full-network" onClick={() => setShowFullLargeGraphSelection(true)}>
            {t('kgShowFullNetwork')}
          </Button>
        </>
      )}
      {hiddenCount > 0 && (
        <Chip size="small" color="warning" variant="outlined" label={t(graphMode === 'semantic' ? 'kgSemanticHiddenSummary' : 'kgHiddenSummary', { tags: hiddenNodeCount, nodes: hiddenNodeCount, edges: hiddenRelationCount })} />
      )}
      {displayNetwork.edgeScanTruncated && <Chip size="small" color="warning" variant="outlined" label={t('kgEdgeScanTruncated')} />}
      {displayNetwork.hiddenFileCount > 0 && <Chip size="small" color="warning" variant="outlined" label={t('kgHiddenFiles', { count: displayNetwork.hiddenFileCount })} />}
    </>
  );

  const settingsContent = (
    <Stack spacing={2}>
      <Box>
        <Typography variant="overline" component="div" color="text.secondary">{t(graphMode === 'semantic' ? 'kgSettingsExplore' : 'kgSettingsFilters')}</Typography>
        <Stack spacing={1} sx={{ mt: 0.5 }}>
          {graphMode === 'semantic' && semanticExplorationControls}
          {graphMode === 'cooccurrence' && categoryControls}
          {graphMode === 'cooccurrence' && limitControls}
          {graphMode === 'cooccurrence' && isolateControl}
        </Stack>
      </Box>
      <Box>
        <Typography variant="overline" component="div" color="text.secondary">{t('kgSettingsLabels')}</Typography>
        <Stack spacing={0.5} sx={{ mt: 0.5 }}>
          {labelControl}
          <Typography variant="caption" color="text.secondary">{t('kgLongLabelsNote')}</Typography>
        </Stack>
      </Box>
      {graphMode === 'cooccurrence' && (
        <Box>
          <Typography variant="overline" component="div" color="text.secondary">{t('kgSettingsExplore')}</Typography>
          <Box sx={{ mt: 0.5 }}>{viewScopeControl}</Box>
        </Box>
      )}
      <Divider />
      <Box>
        <Typography variant="caption" color="text.secondary" component="div">
          {t(graphMode === 'semantic' ? 'kgSemanticExplanation' : 'kgCooccurrenceExplanation')}
        </Typography>
        {graphMode === 'semantic' && currentLocation?.isReadOnly !== true && (
          <Button size="small" variant="outlined" startIcon={<AddLinkIcon />} sx={{ mt: 1.5 }} onClick={() => setRelationsOpen(true)}>
            {t('kgRelManage')}
          </Button>
        )}
      </Box>
    </Stack>
  );

  return (
    <Box data-testid="knowledge-graph-view" sx={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}>
      <Paper square elevation={0} sx={{ borderBottom: 1, borderColor: 'divider', px: 1.5, py: 1 }}>
        <Stack direction="row" spacing={0.75} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.75 }}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mr: 'auto', minWidth: 0, flex: '1 1 96px' }}>
            <AccountTreeIcon color="primary" />
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="subtitle1" sx={{ fontWeight: 650, lineHeight: 1.2 }} noWrap>{t('knowledgeGraph')}</Typography>
              <Typography variant="caption" color="text.secondary" data-testid="kg-graph-summary" component="div" noWrap>
                {networkSummary}
              </Typography>
            </Box>
          </Stack>

          <Autocomplete
            size="small"
            sx={{ width: { xs: 160, sm: 200, lg: 200 } }}
            options={filteredNetwork.nodes}
            value={selectedNode}
            inputValue={search}
            onInputChange={(_, value) => setSearch(value)}
            onChange={(_, node) => selectNode(node?.id ?? null)}
            getOptionLabel={(node) => node.label}
            isOptionEqualToValue={(a, b) => a.id === b.id}
            noOptionsText={t('tagCloudNoMatch')}
            renderOption={(props, node) => (
              <Box component="li" {...props} key={node.id}>
                <Typography sx={{ flex: 1 }} noWrap>{node.label}</Typography>
                <Typography variant="caption" color="text.secondary">{node.kind === 'tag' ? node.count : t(node.kind === 'file' ? 'kgRelEndpointFile' : 'kgRelEndpointDirectory')}</Typography>
              </Box>
            )}
            renderInput={(params) => (
              <TextField
                {...params}
                label={t('kgSearchNode')}
                slotProps={{
                  ...params.slotProps,
                  htmlInput: { ...params.slotProps.htmlInput, 'data-testid': 'kg-node-select' },
                }}
              />
            )}
          />

          <FormControl size="small" sx={{ minWidth: 138 }} data-coach-target="kg-graph-mode">
            <InputLabel id="kg-graph-mode-label">{t('kgGraphMode')}</InputLabel>
            <Select
              labelId="kg-graph-mode-label"
              label={t('kgGraphMode')}
              value={graphMode}
              data-testid="kg-graph-mode"
              onChange={(event) => changeGraphMode(event.target.value === 'semantic' ? 'semantic' : 'cooccurrence')}
            >
              <MenuItem value="cooccurrence">{t('kgModeCooccurrence')}</MenuItem>
              <MenuItem value="semantic">{t('kgModeSemantic')}</MenuItem>
            </Select>
          </FormControl>

          {graphMode === 'semantic' && (
            <Tooltip title={currentLocation?.isReadOnly ? t('kgRelReadOnly') : t('kgRelManage')}>
              <span>
                <IconButton
                  size="small"
                  aria-label={t('kgRelManage')}
                  data-testid="kg-manage-relations"
                  disabled={currentLocation?.isReadOnly === true || semanticRelations.status !== 'ready'}
                  onClick={() => setRelationsOpen(true)}
                >
                  <AddLinkIcon />
                </IconButton>
              </span>
            </Tooltip>
          )}

          <Stack direction="row" spacing={0.25} sx={{ alignItems: 'center', flexShrink: 0 }}>
            <Tooltip title={`${t('kgSavedViews')} (${savedViews.length})`}>
              <IconButton
                size="small"
                aria-label={`${t('kgSavedViews')} (${savedViews.length})`}
                data-testid="kg-saved-views"
                onClick={() => setSavedViewsOpen(true)}
              >
                <Badge color="primary" badgeContent={savedViews.length} max={99}>
                  <BookmarkIcon />
                </Badge>
              </IconButton>
            </Tooltip>
            <Tooltip title={t('kgRelayout')}><span><IconButton size="small" aria-label={t('kgRelayout')} data-testid="kg-relayout" disabled={displayNetwork.nodes.length === 0 || (usesAntvLayout && antvLayout.status === 'calculating')} onClick={() => { viewportRef.current = null; frozenPositionsRef.current = null; setChartEpoch((value) => value + 1); if (usesAntvLayout) setLayoutEpoch((value) => value + 1); if (graphMode === 'semantic') semanticPaths.reload(); }}><RestartAltIcon /></IconButton></span></Tooltip>
            <Tooltip title={t('kgResetFocus')}><span><IconButton size="small" aria-label={t('kgResetFocus')} data-testid="kg-reset-focus" disabled={!hasSelection} onClick={resetFocus}><CenterFocusStrongIcon /></IconButton></span></Tooltip>
            <Tooltip title={t('kgGraphSettings')}>
              <IconButton
                size="small"
                aria-label={t('kgGraphSettings')}
                aria-pressed={settingsVisible}
                data-testid="kg-graph-settings"
                onClick={toggleSettings}
              >
                <TuneIcon />
              </IconButton>
            </Tooltip>
            <Divider orientation="vertical" flexItem sx={{ mx: 0.25 }} />
            <Tooltip title={t('zoomOut')}><span><IconButton size="small" aria-label={t('zoomOut')} disabled={graphControlsDisabled} onClick={() => zoom(1 / 1.2)}><ZoomOutIcon /></IconButton></span></Tooltip>
            <Tooltip title={t('zoomIn')}><span><IconButton size="small" aria-label={t('zoomIn')} disabled={graphControlsDisabled} onClick={() => zoom(1.2)}><ZoomInIcon /></IconButton></span></Tooltip>
            <Tooltip title={t('fitView')}><span><IconButton size="small" aria-label={t('fitView')} disabled={graphControlsDisabled} onClick={fitGraph}><FitScreenIcon /></IconButton></span></Tooltip>
            <Divider orientation="vertical" flexItem sx={{ mx: 0.25 }} />
            <Tooltip title={t('more')}>
              <IconButton
                size="small"
                aria-label={t('more')}
                aria-haspopup="menu"
                aria-expanded={moreAnchor ? 'true' : undefined}
                aria-controls={moreAnchor ? 'kg-more-menu' : undefined}
                data-testid="kg-more"
                onClick={(event) => setMoreAnchor(event.currentTarget)}
              >
                <MoreHorizIcon />
              </IconButton>
            </Tooltip>
          </Stack>
        </Stack>

        {compact && (hasStatusNotices || usesAntvLayout) && (
          <Stack direction="row" spacing={0.75} sx={{ mt: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            {statusNotices}
            {usesAntvLayout && <Chip size="small" color="info" variant="outlined" data-testid="kg-performance-mode" label={t('kgForceAtlasLayout')} />}
          </Stack>
        )}
      </Paper>

      <Box sx={{ position: 'relative', flex: 1, minHeight: 0, p: 1, display: 'flex', gap: 1 }}>
        <Paper ref={graphContainerRef} variant="outlined" sx={{ position: 'relative', flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden' }}>
          {loading || (graphMode === 'semantic' && semanticRelations.status === 'loading') ? <LoadingOverlay label={t('loading')} /> : graphMode === 'semantic' && semanticRelations.status === 'error' ? (
            <Box sx={{ p: 3, maxWidth: 680, mx: 'auto' }}>
              <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void semanticRelations.reload()}>{t('retry')}</Button>}>
                {t('kgRelLoadFailed')}: {semanticRelations.error}
              </Alert>
            </Box>
          ) : displayNetwork.nodes.length === 0 ? (
            <Box sx={{ height: '100%', display: 'grid', placeItems: 'center' }}>
              <Stack spacing={2} sx={{ alignItems: 'center' }}>
                <EmptyHint message={emptyMessage} />
                {emptyReason === 'isolatesHidden' ? (
                  <Button variant="contained" data-testid="kg-empty-show-isolates" onClick={showIsolates}>{t('kgShowIsolates')}</Button>
                ) : emptyReason === 'noMatchingRelations' ? (
                  <Button variant="contained" data-testid="kg-empty-reset-exploration" onClick={resetSemanticExploration}>{t('kgResetExploration')}</Button>
                ) : emptyReason === 'noRelations' && currentLocation?.isReadOnly !== true && (
                  <Button variant="contained" startIcon={<AddLinkIcon />} data-testid="kg-empty-create-relation" onClick={() => setRelationsOpen(true)}>{t('kgRelCreate')}</Button>
                )}
              </Stack>
            </Box>
          ) : usesAntvLayout && antvLayout.status === 'error' ? (
            <EmptyHint message={t('kgLayoutFailed')} />
          ) : usesAntvLayout && (antvLayout.status === 'calculating' || !antvLayout.positions) ? (
            <LoadingOverlay label={t('kgCalculatingLayout')} />
          ) : (
            <>
              <Box data-testid="kg-graph-canvas" role="img" aria-label={networkSummary} sx={{ position: 'absolute', inset: 0 }}>
                {/* One render after mount, once the container has been measured. */}
                {canvasSize !== null && (
                  <ReactECharts
                    key={chartEpoch}
                    ref={chartRef}
                    echarts={echarts}
                    option={option}
                    onEvents={chartEvents}
                    onChartReady={handleChartReady}
                    style={{ height: '100%', width: '100%' }}
                    lazyUpdate
                  />
                )}
              </Box>
              {semanticPaths.error && (
                <Alert severity="warning" action={<Button color="inherit" size="small" onClick={semanticPaths.reload}>{t('retry')}</Button>} sx={{ position: 'absolute', zIndex: 3, top: 12, left: 12, right: 12 }}>
                  {t('kgRelPathUnavailable')}: {semanticPaths.error}
                </Alert>
              )}
              <Typography variant="caption" color="text.secondary" sx={{ position: 'absolute', left: 12, bottom: 8, pointerEvents: 'none', px: 0.75, borderRadius: 1, bgcolor: 'background.paper', opacity: 0.8 }}>
                {labelsReduced
                  ? t('kgLabelHint')
                  : hiddenLongLabelCount > 0
                    ? t('kgLongLabelHint', { count: hiddenLongLabelCount })
                    : t('kgCanvasHint')}
              </Typography>
              {!compact && usesAntvLayout && (
                <Typography variant="caption" color="text.secondary" data-testid="kg-performance-mode" sx={{ position: 'absolute', right: 12, bottom: 8, pointerEvents: 'none', px: 0.75, borderRadius: 1, bgcolor: 'background.paper', opacity: 0.8 }}>
                  {t('kgForceAtlasLayout')}
                </Typography>
              )}
              {!compact && hasStatusNotices && (
                <Stack
                  direction="row"
                  data-testid="kg-status-overlay"
                  sx={{
                    position: 'absolute',
                    zIndex: 2,
                    left: 12,
                    bottom: 36,
                    maxWidth: 'calc(100% - 24px)',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    rowGap: 0.5,
                    pointerEvents: 'none',
                    '& > *': { pointerEvents: 'auto' },
                  }}
                >
                  {statusNotices}
                </Stack>
              )}
            </>
          )}
        </Paper>

        {showSideColumn && (
          <Box
            data-testid="kg-side-column"
            sx={compact
              ? { position: 'absolute', zIndex: 4, top: 12, right: 12, bottom: 12, width: 300, maxWidth: '85%', boxShadow: 8, display: 'flex', flexDirection: 'column' }
              : { display: 'flex', flexDirection: 'column', gap: 0.75, width: 300, flexShrink: 0, minHeight: 0 }}
          >
            {!compact && contextualPanel && (
              <ToggleButtonGroup
                exclusive
                size="small"
                value={graphSidePanel.sideTab}
                onChange={(_, next: unknown) => {
                  if (next === 'settings' || next === 'details') setGraphSidePanel((current) => ({ ...current, sideTab: next }));
                }}
                sx={{ flexShrink: 0, '& .MuiToggleButtonGroup-grouped': { flex: 1, px: 1 } }}
              >
                <ToggleButton value="settings" data-testid="kg-side-tab-settings">{t('kgGraphSettings')}</ToggleButton>
                <ToggleButton value="details" data-testid="kg-side-tab-details">{t('kgSideDetails')}</ToggleButton>
              </ToggleButtonGroup>
            )}
            <Box sx={{ display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 }}>
              {settingsPanelShowing ? (
                <KnowledgeGraphSidePanel title={t('kgGraphSettings')} testId="kg-settings-panel" onClose={closeSettings}>
                  {settingsContent}
                </KnowledgeGraphSidePanel>
              ) : graphMode === 'semantic' && pathQuery ? (
                <SemanticPathPanel
                overlay={compact}
                network={filteredNetwork}
                path={pathResult}
                direction={pathQuery.direction}
                limited={filteredNetwork.hiddenTagCount > 0 || filteredNetwork.hiddenEdgeCount > 0}
                onClose={() => setPathQuery(null)}
                onFindAnother={() => setPathDialogOpen(true)}
                onSelectNode={selectNode}
                />
              ) : (
                <KnowledgeGraphDetails
                overlay={compact}
                network={displayNetwork}
                selectedNode={selectedNode}
                selectedEdge={selectedEdge}
                entries={graphEntries}
                tagsByName={data.tagsByName}
                activeTag={data.activeTag}
                expandedTag={expandedTag}
                onClose={closeDetails}
                onSelectNode={selectNode}
                onSelectEdge={selectEdge}
                onOpenEntry={openEntry}
                onFilterTag={data.onClickTag}
                onToggleExpand={(tag) => setExpandedTag((current) => current === tag ? null : tag)}
                onRevealNode={(node) => { void revealSemanticNode(node); }}
                semanticMode={graphMode === 'semantic'}
                onManageRelations={graphMode === 'semantic' && currentLocation?.isReadOnly !== true ? () => setRelationsOpen(true) : undefined}
                />
              )}
            </Box>
          </Box>
        )}
      </Box>

      <Menu
        id="kg-more-menu"
        anchorEl={moreAnchor}
        open={!!moreAnchor}
        onClose={() => setMoreAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <MenuItem data-testid="kg-copy" disabled={saving || graphControlsDisabled} onClick={() => { setMoreAnchor(null); void copy(); }}>
          <ListItemIcon><ContentCopyIcon fontSize="small" /></ListItemIcon>
          <ListItemText>{t('tagCloudCopy')}</ListItemText>
        </MenuItem>
        <MenuItem data-testid="kg-save-image" disabled={saving || graphControlsDisabled} onClick={() => { setMoreAnchor(null); void handleSave(); }}>
          <ListItemIcon><DownloadIcon fontSize="small" /></ListItemIcon>
          <ListItemText>{t('saveImage')}</ListItemText>
        </MenuItem>
        <MenuItem data-testid="kg-save-image-as" disabled={saving || graphControlsDisabled} onClick={() => { setMoreAnchor(null); void handleSaveAs(); }}>
          <ListItemIcon><SaveAsIcon fontSize="small" /></ListItemIcon>
          <ListItemText>{t('saveImageAs')}</ListItemText>
        </MenuItem>
        <MenuItem data-testid="kg-export-json" disabled={jsonSaving || graphControlsDisabled} onClick={() => { setMoreAnchor(null); void exportJson(); }}>
          <ListItemIcon><DataObjectIcon fontSize="small" /></ListItemIcon>
          <ListItemText>{t('kgExportJson')}</ListItemText>
        </MenuItem>
      </Menu>

      {compact && (
        <Popover
          open={!!settingsAnchor}
          anchorEl={settingsAnchor}
          onClose={() => setSettingsAnchor(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        >
          <Stack data-testid="kg-settings-panel" spacing={2} sx={{ p: 2, width: 300, maxWidth: 'calc(100vw - 32px)' }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <Typography variant="subtitle2" sx={{ flex: 1 }}>{t('kgGraphSettings')}</Typography>
              <IconButton size="small" aria-label={t('close')} onClick={() => setSettingsAnchor(null)}><CloseIcon fontSize="small" /></IconButton>
            </Stack>
            {settingsContent}
          </Stack>
        </Popover>
      )}

      <SavedGraphViewsDialog
        open={savedViewsOpen}
        views={savedViews}
        onClose={() => setSavedViewsOpen(false)}
        onSave={saveCurrentView}
        onApply={applySavedView}
        onUpdate={updateView}
        onImport={importViews}
        onExport={exportViews}
        onRename={(id, name) => {
          const trimmed = name.trim();
          if (!trimmed || savedViews.some((view) => view.id !== id && savedKnowledgeGraphViewNameKey(view.name) === savedKnowledgeGraphViewNameKey(trimmed))) return false;
          const next = savedViews.map((view) => view.id === id ? { ...view, name: trimmed, updatedAt: Date.now() } : view);
          try {
            persistSavedViews(next);
            setNotice(t('kgSavedViewRenamed'));
            return true;
          } catch { setNotice(t('kgSavedViewWriteFailed')); return false; }
        }}
        onDelete={(id) => {
          const next = savedViews.filter((view) => view.id !== id);
          try {
            persistSavedViews(next);
            setNotice(t('kgSavedViewDeleted'));
            return true;
          } catch { setNotice(t('kgSavedViewWriteFailed')); return false; }
        }}
      />

      <SemanticPathDialog
        open={pathDialogOpen}
        nodes={filteredNetwork.nodes}
        initialSourceId={selectedNodeId}
        onClose={() => setPathDialogOpen(false)}
        onFind={(query) => {
          setSelectedNodeId(null);
          setSelectedEdgeId(null);
          setSearch('');
          setPathQuery(query);
          setGraphSidePanel((current) => ({ ...current, sideTab: 'details' }));
          setPathDialogOpen(false);
        }}
      />

      <SemanticRelationsDialog
        open={relationsOpen}
        availableTags={relationTagSuggestions}
        relations={semanticRelations.relations}
        mutating={semanticRelations.mutating}
        onClose={() => setRelationsOpen(false)}
        onBrowse={async (kind) => currentLocation?.path ? ipcApi.openSemanticPathDialog(currentLocation.path, kind) : null}
        onSave={async (draft) => {
          const saved = await semanticRelations.upsert(draft);
          setNotice(t('kgRelSaved'));
          return saved;
        }}
        onDelete={async (id) => {
          await semanticRelations.remove(id);
          setNotice(t('kgRelDeleted'));
        }}
        onDeleteMany={async (ids) => {
          const result = await semanticRelations.removeMany(ids);
          setNotice(t('kgRelBatchDeleted', { deleted: result.deletedIds.length, missing: result.missingIds.length }));
          return result;
        }}
      />

      <Snackbar
        key={notice || exportError || 'closed'}
        open={!!(notice || exportError)}
        autoHideDuration={5000}
        onClose={() => { setNotice(null); clearExportError(); }}
        message={notice || exportError}
      />
    </Box>
  );
}
