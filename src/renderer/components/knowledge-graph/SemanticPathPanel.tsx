import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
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
import FolderIcon from '@mui/icons-material/Folder';
import InsertDriveFileIcon from '@mui/icons-material/InsertDriveFile';
import RouteIcon from '@mui/icons-material/Route';
import { useTranslation } from 'react-i18next';
import type { KnowledgeNetwork, KnowledgeNetworkNode } from '-/domain/knowledge-network';
import type { SemanticPathDirection, SemanticPathResult } from '-/domain/semantic-exploration';
import { semanticRelationTypeLabel } from './semanticRelationType';

export function SemanticPathPanel({
  network,
  path,
  direction,
  limited = false,
  onClose,
  onFindAnother,
  onSelectNode,
  overlay = false,
}: {
  network: KnowledgeNetwork;
  path: SemanticPathResult | null;
  direction: SemanticPathDirection;
  limited?: boolean;
  onClose: () => void;
  onFindAnother: () => void;
  onSelectNode: (id: string) => void;
  overlay?: boolean;
}) {
  const { t } = useTranslation();
  const [visibleSteps, setVisibleSteps] = useState(100);
  const pathIdentity = path ? `${path.nodeIds.join('\u0000')}|${path.edgeIds.join('\u0000')}` : 'none';
  useEffect(() => setVisibleSteps(100), [pathIdentity]);
  const nodes = useMemo(() => new Map(network.nodes.map((node) => [node.id, node])), [network.nodes]);
  const edges = useMemo(() => new Map(network.edges.map((edge) => [edge.id, edge])), [network.edges]);
  const nodeButton = (id: string, index: number) => {
    const node: KnowledgeNetworkNode | undefined = nodes.get(id);
    if (!node) return null;
    return (
      <ListItemButton key={`${id}:${index}`} data-testid={`kg-path-node-${index}`} onClick={() => onSelectNode(id)} sx={{ borderRadius: 1 }}>
        <ListItemIcon sx={{ minWidth: 32 }}>
          {node.kind === 'directory' ? <FolderIcon color="warning" fontSize="small" /> : node.kind === 'file' ? <InsertDriveFileIcon fontSize="small" /> : <RouteIcon color="primary" fontSize="small" />}
        </ListItemIcon>
        <ListItemText
          primary={node.label}
          secondary={node.kind === 'tag' ? node.tag : node.relativePath ?? node.path}
          slotProps={{ primary: { noWrap: true }, secondary: { noWrap: true } }}
        />
      </ListItemButton>
    );
  };
  const shownSteps = Math.min(visibleSteps, path?.steps.length ?? 0);

  return (
    <Paper
      variant="outlined"
      data-testid="kg-path-panel"
      sx={{
        width: overlay ? '100%' : { xs: '100%', lg: 320 },
        minWidth: 0,
        height: overlay ? '100%' : { xs: 236, lg: '100%' },
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: overlay ? 'auto' : 'hidden',
      }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: overlay ? 0.5 : 1.25, flexShrink: 0 }}>
        <Typography variant="subtitle2" sx={{ flex: 1 }}>{t('kgPathTitle')}</Typography>
        <IconButton size="small" aria-label={t('kgClearPath')} data-testid="kg-clear-path" onClick={onClose}><CloseIcon fontSize="small" /></IconButton>
      </Stack>
      <Divider />
      {!path ? (
        <Box sx={{ p: 2 }}>
          <Alert severity="info" data-testid="kg-path-not-found">{t('kgPathNotFound')}</Alert>
          {limited && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>{t('kgPathLimited')}</Typography>}
        </Box>
      ) : (
        <>
          <Stack direction="row" spacing={0.75} sx={{ px: 2, py: overlay ? 0.5 : 1.25, flexWrap: 'wrap', flexShrink: 0 }} useFlexGap>
            <Chip size="small" color="primary" variant="outlined" data-testid="kg-path-summary" label={t('kgPathSteps', { count: path.steps.length })} />
            <Chip size="small" variant="outlined" label={t(direction === 'directed' ? 'kgPathDirected' : 'kgPathUndirected')} />
          </Stack>
          <List dense disablePadding data-testid="kg-path-steps" sx={{ flex: overlay ? '1 0 160px' : '1 1 auto', minHeight: overlay ? 160 : 0, overflow: 'auto', px: 1, pb: 1 }}>
            {path.nodeIds.slice(0, shownSteps + 1).map((nodeId, index) => {
              const step = path.steps[index - 1];
              const edge = step ? edges.get(step.edgeId) : undefined;
              return (
                <Box key={`${nodeId}:${index}`}>
                  {step && edge && (
                    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', pl: 2.5, py: 0.5, color: 'text.secondary' }}>
                      <Typography variant="body2" aria-label={step.direction}>{step.direction === 'undirected' ? '↔' : step.direction === 'backward' ? '←' : '→'}</Typography>
                      <Typography variant="caption">{edge.relationType ? semanticRelationTypeLabel(t, edge.relationType) : edge.id}</Typography>
                    </Stack>
                  )}
                  {nodeButton(nodeId, index)}
                </Box>
              );
            })}
          </List>
          {shownSteps < path.steps.length && (
            <Button size="small" data-testid="kg-path-show-more" onClick={() => setVisibleSteps(path.steps.length)} sx={{ mx: 1.5, mb: 1 }}>
              {t('kgPathShowRemaining', { count: path.steps.length - shownSteps })}
            </Button>
          )}
          {limited && <Typography variant="caption" color="text.secondary" sx={{ px: 2, pb: 1, flexShrink: 0 }}>{t('kgPathLimited')}</Typography>}
          {!overlay && <Typography variant="caption" color="text.secondary" sx={{ px: 2, pb: 1 }}>{t('kgPathClickHint')}</Typography>}
        </>
      )}
      <Divider />
      <Box sx={{ p: overlay ? 0.75 : 1.5, flexShrink: 0 }}>
        <Button size="small" fullWidth startIcon={<RouteIcon />} data-testid="kg-path-find-another" onClick={onFindAnother}>{t('kgPathFindAnother')}</Button>
      </Box>
    </Paper>
  );
}
