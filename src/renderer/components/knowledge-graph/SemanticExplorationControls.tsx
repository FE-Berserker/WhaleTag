import {
  Button,
  Checkbox,
  FormControl,
  InputLabel,
  ListItemText,
  MenuItem,
  Select,
  Stack,
} from '@mui/material';
import RouteIcon from '@mui/icons-material/Route';
import { useTranslation } from 'react-i18next';
import {
  isSemanticRelationType,
  SEMANTIC_RELATION_TYPES,
  type SemanticRelationType,
} from '-/../shared/semantic-relations';
import type { KnowledgeNetworkNodeKind } from '-/domain/knowledge-network';
import type { SemanticNeighborhoodDepth } from '-/domain/semantic-exploration';
import { semanticRelationTypeLabel } from './semanticRelationType';

const NODE_KINDS: readonly KnowledgeNetworkNodeKind[] = ['tag', 'file', 'directory'];

export function SemanticExplorationControls({
  relationTypes,
  nodeKinds,
  depth,
  hasSelection,
  pathDisabled,
  onRelationTypes,
  onNodeKinds,
  onDepth,
  onFindPath,
  onReset,
}: {
  relationTypes: readonly SemanticRelationType[];
  nodeKinds: readonly KnowledgeNetworkNodeKind[];
  depth: SemanticNeighborhoodDepth;
  hasSelection: boolean;
  pathDisabled: boolean;
  onRelationTypes: (types: SemanticRelationType[]) => void;
  onNodeKinds: (kinds: KnowledgeNetworkNodeKind[]) => void;
  onDepth: (depth: SemanticNeighborhoodDepth) => void;
  onFindPath: () => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Stack direction="row" spacing={0.75} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
      <FormControl size="small" sx={{ minWidth: 132 }}>
        <InputLabel id="kg-explore-relations-label">{t('kgExploreRelations')}</InputLabel>
        <Select
          multiple
          labelId="kg-explore-relations-label"
          label={t('kgExploreRelations')}
          value={[...relationTypes]}
          data-testid="kg-explore-relations"
          renderValue={(selected) => t('kgExploreFilterCount', { count: selected.length, total: SEMANTIC_RELATION_TYPES.length })}
          onChange={(event) => {
            const values = typeof event.target.value === 'string' ? event.target.value.split(',') : event.target.value;
            onRelationTypes(values.filter(isSemanticRelationType));
          }}
        >
          {SEMANTIC_RELATION_TYPES.map((type) => (
            <MenuItem key={type} value={type}>
              <Checkbox size="small" checked={relationTypes.includes(type)} />
              <ListItemText primary={semanticRelationTypeLabel(t, type)} />
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      <FormControl size="small" sx={{ minWidth: 126 }}>
        <InputLabel id="kg-explore-endpoints-label">{t('kgExploreEndpoints')}</InputLabel>
        <Select
          multiple
          labelId="kg-explore-endpoints-label"
          label={t('kgExploreEndpoints')}
          value={[...nodeKinds]}
          data-testid="kg-explore-endpoints"
          renderValue={(selected) => t('kgExploreFilterCount', { count: selected.length, total: NODE_KINDS.length })}
          onChange={(event) => {
            const values = typeof event.target.value === 'string' ? event.target.value.split(',') : event.target.value;
            onNodeKinds(values.filter((kind): kind is KnowledgeNetworkNodeKind => NODE_KINDS.includes(kind as KnowledgeNetworkNodeKind)));
          }}
        >
          {NODE_KINDS.map((kind) => (
            <MenuItem key={kind} value={kind}>
              <Checkbox size="small" checked={nodeKinds.includes(kind)} />
              <ListItemText primary={t(kind === 'tag' ? 'kgRelEndpointTag' : kind === 'file' ? 'kgRelEndpointFile' : 'kgRelEndpointDirectory')} />
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      <FormControl size="small" sx={{ minWidth: 132 }}>
        <InputLabel id="kg-explore-depth-label">{t('kgExploreDepth')}</InputLabel>
        <Select
          labelId="kg-explore-depth-label"
          label={t('kgExploreDepth')}
          value={depth}
          disabled={!hasSelection}
          data-testid="kg-explore-depth"
          onChange={(event) => onDepth(Number(event.target.value) as SemanticNeighborhoodDepth)}
        >
          <MenuItem value={0}>{t('kgExploreDepthAll')}</MenuItem>
          <MenuItem value={1}>{t('kgExploreDepthHops', { count: 1 })}</MenuItem>
          <MenuItem value={2}>{t('kgExploreDepthHops', { count: 2 })}</MenuItem>
          <MenuItem value={3}>{t('kgExploreDepthHops', { count: 3 })}</MenuItem>
        </Select>
      </FormControl>
      <Button size="small" variant="outlined" startIcon={<RouteIcon />} disabled={pathDisabled} data-testid="kg-find-path" onClick={onFindPath}>
        {t('kgFindPath')}
      </Button>
      <Button size="small" data-testid="kg-reset-exploration" onClick={onReset}>{t('kgResetExploration')}</Button>
    </Stack>
  );
}
