import { useEffect, useMemo, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  Divider,
  IconButton,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import FilterListIcon from '@mui/icons-material/FilterList';
import FolderIcon from '@mui/icons-material/Folder';
import InsertDriveFileIcon from '@mui/icons-material/InsertDriveFile';
import LinkIcon from '@mui/icons-material/Link';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import UnfoldLessIcon from '@mui/icons-material/UnfoldLess';
import UnfoldMoreIcon from '@mui/icons-material/UnfoldMore';
import { useTranslation } from 'react-i18next';
import type { DirEntry } from '-/../shared/ipc-types';
import { semanticRelationArrow, semanticRelationTypeLabel } from './semanticRelationType';
import {
  entriesForKnowledgeEdge,
  type KnowledgeNetwork,
  type KnowledgeNetworkEdge,
  type KnowledgeNetworkNode,
} from '-/domain/knowledge-network';
import { entriesForSemanticNode } from '-/domain/semantic-exploration';

function otherTag(edge: KnowledgeNetworkEdge, node: KnowledgeNetworkNode): string {
  const otherId = edge.source === node.id ? edge.target : edge.source;
  return otherId.startsWith('tag:') ? otherId.slice(4) : otherId;
}

export function KnowledgeGraphDetails({
  network,
  selectedNode,
  selectedEdge,
  entries,
  tagsByName,
  activeTag,
  expandedTag,
  onClose,
  onSelectNode,
  onSelectEdge,
  onOpenEntry,
  onFilterTag,
  onToggleExpand,
  onManageRelations,
  onRevealNode,
  semanticMode = false,
  overlay = false,
}: {
  network: KnowledgeNetwork;
  selectedNode: KnowledgeNetworkNode | null;
  selectedEdge: KnowledgeNetworkEdge | null;
  entries: readonly DirEntry[];
  tagsByName: ReadonlyMap<string, readonly string[]>;
  activeTag: string | null;
  expandedTag: string | null;
  onClose: () => void;
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onOpenEntry: (entry: DirEntry) => void;
  onFilterTag: (tag: string) => void;
  onToggleExpand: (tag: string) => void;
  onManageRelations?: () => void;
  onRevealNode?: (node: KnowledgeNetworkNode) => void;
  semanticMode?: boolean;
  overlay?: boolean;
}) {
  const { t } = useTranslation();
  const [showRelatedEntries, setShowRelatedEntries] = useState(false);
  useEffect(() => setShowRelatedEntries(false), [selectedNode?.id]);
  const relationships = useMemo(
    () => selectedNode && (semanticMode || selectedNode.kind === 'tag')
      ? network.edges.filter((edge) =>
          edge.kind === (semanticMode ? 'semantic' : 'cooccurrence') && (edge.source === selectedNode.id || edge.target === selectedNode.id)
        )
      : [],
    [network, selectedNode, semanticMode]
  );
  const sharedEntries = useMemo(
    () => selectedEdge ? entriesForKnowledgeEdge(entries, tagsByName, selectedEdge) : [],
    [entries, selectedEdge, tagsByName]
  );
  const expandedEntries = useMemo(
    () => selectedNode?.path ? entries.filter((entry) => entry.path === selectedNode.path) : [],
    [entries, selectedNode]
  );
  const entriesByPath = useMemo(() => new Map(entries.map((entry) => [entry.path, entry])), [entries]);
  const nodeLabels = useMemo(() => new Map(network.nodes.map((node) => [node.id, node.label])), [network.nodes]);
  const expandedEntryNodes = useMemo(
    () => selectedNode?.kind === 'tag' && expandedTag === selectedNode.tag
      ? network.nodes.filter((node) => node.kind !== 'tag')
      : [],
    [expandedTag, network.nodes, selectedNode]
  );
  const relatedEntries = useMemo(
    () => semanticMode ? entriesForSemanticNode(entries, tagsByName, selectedNode) : { entries: [], total: 0, truncated: false },
    [entries, tagsByName, selectedNode, semanticMode]
  );
  const edgeLabel = (id: string) => nodeLabels.get(id) ?? id.replace(/^tag:/, '');

  return (
    <Paper
      variant="outlined"
      data-testid="kg-details"
      sx={{
        width: overlay ? '100%' : { xs: '100%', lg: 300 },
        minWidth: 0,
        height: overlay ? '100%' : { xs: 236, lg: '100%' },
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1.25 }}>
        <Typography variant="subtitle2" sx={{ flex: 1, minWidth: 0 }} noWrap>
          {selectedEdge ? t('kgRelationshipDetails') : selectedNode ? t('kgNodeDetails') : t('kgExploreTitle')}
        </Typography>
        {(selectedNode || selectedEdge) && (
          <IconButton size="small" aria-label={t('kgClearSelection')} onClick={onClose}>
            <CloseIcon fontSize="small" />
          </IconButton>
        )}
      </Stack>
      <Divider />

      {!selectedNode && !selectedEdge && (
        <Box sx={{ p: 2, overflow: 'auto' }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {t(semanticMode ? 'kgSemanticExploreDescription' : 'kgExploreDescription')}
          </Typography>
          {!semanticMode && <Stack direction="row" spacing={0.75} useFlexGap sx={{ flexWrap: 'wrap' }}>
            <Chip size="small" label={t('kgExploreSearch')} />
            <Chip size="small" label={t('kgExploreHighlight')} />
            <Chip size="small" label={t('kgExploreOpen')} />
          </Stack>}
          {semanticMode && onManageRelations && (
            <Button size="small" variant="outlined" startIcon={<LinkIcon />} onClick={onManageRelations}>
              {t('kgRelManage')}
            </Button>
          )}
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 2 }}>
            {t(semanticMode ? 'kgSemanticExplanation' : 'kgCooccurrenceExplanation')}
          </Typography>
        </Box>
      )}

      {selectedNode && !selectedEdge && (
        <>
          <Box sx={{ px: 2, py: 1.5 }}>
            <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 0.75 }}>
              {selectedNode.kind === 'directory' && <FolderIcon color="warning" fontSize="small" />}
              {selectedNode.kind === 'file' && <InsertDriveFileIcon color="action" fontSize="small" />}
              <Typography variant="subtitle1" sx={{ fontWeight: 650 }} noWrap title={selectedNode.label}>
                {selectedNode.label}
              </Typography>
            </Stack>
            {selectedNode.kind === 'tag' ? (
              <Typography variant="caption" color="text.secondary">
                {t('kgNodeResources', { count: selectedNode.count })}
              </Typography>
            ) : (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }} noWrap title={selectedNode.path}>
                {selectedNode.relativePath ?? selectedNode.path}
              </Typography>
            )}
            {selectedNode.missing && (
              <Chip size="small" color="warning" variant="outlined" label={t(selectedNode.pathStatus === 'outside' ? 'kgRelPathOutside' : 'kgRelPathMissing')} sx={{ mt: 1 }} />
            )}
            {selectedNode.pathStatus === 'unknown' && (
              <Chip size="small" variant="outlined" label={t('kgRelPathUnavailable')} sx={{ mt: 1 }} />
            )}
            <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 1.5, flexWrap: 'wrap' }}>
              {selectedNode.kind === 'tag' && (
                <>
                  {!semanticMode && <Button
                    size="small"
                    variant="outlined"
                    startIcon={<FilterListIcon />}
                    data-testid="kg-filter-list"
                    onClick={() => onFilterTag(selectedNode.tag ?? selectedNode.label)}
                  >
                    {activeTag === selectedNode.tag ? t('kgClearListFilter') : t('kgFilterList')}
                  </Button>}
                  {semanticMode && onManageRelations && (
                    <Button size="small" variant="outlined" startIcon={<LinkIcon />} onClick={onManageRelations}>
                      {t('kgRelManage')}
                    </Button>
                  )}
                  {!semanticMode && <Button
                    size="small"
                    variant="outlined"
                    startIcon={expandedTag === selectedNode.tag ? <UnfoldLessIcon /> : <UnfoldMoreIcon />}
                    data-testid="kg-expand-files"
                    onClick={() => onToggleExpand(selectedNode.tag ?? selectedNode.label)}
                  >
                    {expandedTag === selectedNode.tag ? t('kgCollapseFiles') : t('kgExpandFiles')}
                  </Button>}
                </>
              )}
              {!semanticMode && selectedNode.kind !== 'tag' && expandedEntries[0] && (
                <Button
                  size="small"
                  variant="contained"
                  startIcon={<OpenInNewIcon />}
                  onClick={() => onOpenEntry(expandedEntries[0])}
                >
                  {t('open')}
                </Button>
              )}
              {semanticMode && selectedNode.kind !== 'tag' && selectedNode.path && onRevealNode && (
                <Button
                  size="small"
                  variant="contained"
                  startIcon={<OpenInNewIcon />}
                  disabled={selectedNode.pathStatus !== selectedNode.kind}
                  onClick={() => onRevealNode(selectedNode)}
                  data-testid="kg-reveal-semantic-entry"
                >
                  {t('kgRelRevealEntry')}
                </Button>
              )}
              {semanticMode && (
                <Button
                  size="small"
                  variant="outlined"
                  data-testid="kg-related-entries-toggle"
                  disabled={relatedEntries.total === 0}
                  onClick={() => setShowRelatedEntries((current) => !current)}
                >
                  {showRelatedEntries ? t('kgHideRelatedEntries') : t('kgShowRelatedEntries', { count: relatedEntries.total })}
                </Button>
              )}
            </Stack>
          </Box>
          {(selectedNode.kind === 'tag' || semanticMode) && (
            <>
              {semanticMode && showRelatedEntries && relatedEntries.total > 0 && (
                <>
                  <Divider />
                  <Typography variant="overline" color="text.secondary" sx={{ px: 2, pt: 1 }}>
                    {t('kgRelatedEntries', { count: relatedEntries.total })}
                  </Typography>
                  <List dense disablePadding data-testid="kg-related-entry-list" sx={{ maxHeight: 180, overflow: 'auto', flexShrink: 0, px: 1 }}>
                    {relatedEntries.entries.map((entry) => (
                      <ListItemButton key={entry.path} onClick={() => onOpenEntry(entry)} sx={{ borderRadius: 1 }}>
                        <ListItemIcon sx={{ minWidth: 30 }}>
                          {entry.isDirectory ? <FolderIcon color="warning" fontSize="small" /> : <InsertDriveFileIcon fontSize="small" />}
                        </ListItemIcon>
                        <ListItemText
                          primary={entry.name}
                          secondary={entry.path}
                          slotProps={{ primary: { noWrap: true }, secondary: { noWrap: true } }}
                        />
                      </ListItemButton>
                    ))}
                  </List>
                  {relatedEntries.truncated && (
                    <Typography variant="caption" color="text.secondary" sx={{ px: 2, pb: 1 }}>
                      {t('kgRelatedEntriesTruncated', { count: relatedEntries.entries.length, total: relatedEntries.total })}
                    </Typography>
                  )}
                </>
              )}
              {expandedEntryNodes.length > 0 && (
                <>
                  <Divider />
                  <Typography variant="overline" color="text.secondary" sx={{ px: 2, pt: 1 }}>
                    {t('kgExpandedEntries', { count: expandedEntryNodes.length })}
                  </Typography>
                  <List dense disablePadding data-testid="kg-expanded-entry-list" sx={{ maxHeight: 180, overflow: 'auto', px: 1 }}>
                    {expandedEntryNodes.map((node) => {
                      const entry = node.path ? entriesByPath.get(node.path) : undefined;
                      if (!entry) return null;
                      return (
                        <ListItemButton key={node.id} onClick={() => onOpenEntry(entry)} sx={{ borderRadius: 1 }}>
                          <ListItemIcon sx={{ minWidth: 30 }}>
                            {entry.isDirectory ? <FolderIcon color="warning" fontSize="small" /> : <InsertDriveFileIcon fontSize="small" />}
                          </ListItemIcon>
                          <ListItemText
                            primary={entry.name}
                            secondary={entry.path}
                            slotProps={{ primary: { noWrap: true }, secondary: { noWrap: true } }}
                          />
                        </ListItemButton>
                      );
                    })}
                  </List>
                </>
              )}
              <Divider />
              <Typography variant="overline" color="text.secondary" sx={{ px: 2, pt: 1 }}>
                {t('kgRelationships', { count: relationships.length })}
              </Typography>
              <List dense disablePadding data-testid="kg-relationship-list" sx={{ flex: 1, minHeight: 0, overflow: 'auto', px: 1, pb: 1 }}>
                {relationships.map((edge) => (
                  <ListItemButton key={edge.id} onClick={() => onSelectEdge(edge.id)} sx={{ borderRadius: 1 }}>
                    <ListItemIcon sx={{ minWidth: 30 }}><LinkIcon fontSize="small" /></ListItemIcon>
                    <ListItemText
                      primary={edge.kind === 'semantic'
                        ? `${edge.directed ? (edge.source === selectedNode.id ? '→' : '←') : '↔'} ${edgeLabel(edge.source === selectedNode.id ? edge.target : edge.source)}`
                        : otherTag(edge, selectedNode)}
                      secondary={edge.kind === 'semantic' && edge.relationType
                        ? semanticRelationTypeLabel(t, edge.relationType)
                        : t('tagCloudCooccurrenceCount', { count: edge.weight })}
                      slotProps={{ primary: { noWrap: true } }}
                    />
                  </ListItemButton>
                ))}
                {relationships.length === 0 && (
                  <Typography variant="body2" color="text.secondary" sx={{ p: 1.5 }}>
                    {t('kgNoRelationships')}
                  </Typography>
                )}
              </List>
            </>
          )}
        </>
      )}

      {selectedEdge && (
        <>
          <Box sx={{ px: 2, py: 1.5 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 650 }}>
              {edgeLabel(selectedEdge.source)} {selectedEdge.kind === 'assignment' || selectedEdge.directed ? '→' : '↔'} {edgeLabel(selectedEdge.target)}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {selectedEdge.kind === 'semantic' && selectedEdge.relationType
                ? `${semanticRelationTypeLabel(t, selectedEdge.relationType)} ${semanticRelationArrow(selectedEdge.relationType)}`
                : selectedEdge.kind === 'assignment'
                ? t('kgAssignedEntry')
                : t('tagCloudCooccurrenceCount', { count: selectedEdge.weight })}
            </Typography>
            <Stack direction="row" spacing={0.5} sx={{ mt: 1 }}>
              {[selectedEdge.source, selectedEdge.target].map((id) => (
                <Button key={id} size="small" onClick={() => onSelectNode(id)}>
                  {edgeLabel(id)}
                </Button>
              ))}
            </Stack>
          </Box>
          <Divider />
          <Typography variant="overline" color="text.secondary" sx={{ px: 2, pt: 1 }}>
            {selectedEdge.kind === 'semantic'
              ? t('kgSemanticStatement')
              : selectedEdge.kind === 'assignment'
              ? t('kgAssignedEntry')
              : t('kgSharedEntries', { count: sharedEntries.length })}
          </Typography>
          {selectedEdge.kind === 'semantic' ? (
            <Box sx={{ p: 2 }}>
              <Typography variant="body2" color="text.secondary">{t('kgSemanticEdgeExplanation')}</Typography>
              {onManageRelations && <Button size="small" sx={{ mt: 1 }} onClick={onManageRelations}>{t('kgRelManage')}</Button>}
            </Box>
          ) : <List dense disablePadding data-testid="kg-file-list" sx={{ flex: 1, minHeight: 0, overflow: 'auto', px: 1, pb: 1 }}>
            {sharedEntries.map((entry) => (
              <ListItemButton key={entry.path} onClick={() => onOpenEntry(entry)} sx={{ borderRadius: 1 }}>
                <ListItemIcon sx={{ minWidth: 30 }}>
                  {entry.isDirectory ? <FolderIcon color="warning" fontSize="small" /> : <InsertDriveFileIcon fontSize="small" />}
                </ListItemIcon>
                <ListItemText
                  primary={entry.name}
                  secondary={entry.path}
                  slotProps={{ primary: { noWrap: true }, secondary: { noWrap: true } }}
                />
              </ListItemButton>
            ))}
          </List>}
        </>
      )}
    </Paper>
  );
}
