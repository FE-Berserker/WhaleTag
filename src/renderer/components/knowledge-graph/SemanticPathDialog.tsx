import { useEffect, useRef, useState } from 'react';
import {
  Autocomplete,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import type { KnowledgeNetworkNode } from '-/domain/knowledge-network';
import type { SemanticPathDirection } from '-/domain/semantic-exploration';

export interface SemanticPathQuery {
  sourceId: string;
  targetId: string;
  direction: SemanticPathDirection;
}

export function SemanticPathDialog({
  open,
  nodes,
  initialSourceId,
  onClose,
  onFind,
}: {
  open: boolean;
  nodes: readonly KnowledgeNetworkNode[];
  initialSourceId: string | null;
  onClose: () => void;
  onFind: (query: SemanticPathQuery) => void;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState<KnowledgeNetworkNode | null>(null);
  const [target, setTarget] = useState<KnowledgeNetworkNode | null>(null);
  const [direction, setDirection] = useState<SemanticPathDirection>('directed');
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setSource(nodes.find((node) => node.id === initialSourceId) ?? null);
      setTarget(null);
      setDirection('directed');
    }
    wasOpen.current = open;
  }, [open, initialSourceId, nodes]);

  const selector = (
    label: string,
    value: KnowledgeNetworkNode | null,
    onChange: (node: KnowledgeNetworkNode | null) => void,
    testId: string
  ) => (
    <Autocomplete
      size="small"
      options={[...nodes]}
      value={value}
      onChange={(_, node) => onChange(node)}
      getOptionLabel={(node) => node.label}
      isOptionEqualToValue={(left, right) => left.id === right.id}
      renderOption={(props, node) => (
        <Box component="li" {...props} key={node.id}>
          <Typography sx={{ flex: 1 }} noWrap>{node.label}</Typography>
          <Typography variant="caption" color="text.secondary">
            {t(node.kind === 'tag' ? 'kgRelEndpointTag' : node.kind === 'file' ? 'kgRelEndpointFile' : 'kgRelEndpointDirectory')}
          </Typography>
        </Box>
      )}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          slotProps={{ ...params.slotProps, htmlInput: { ...params.slotProps.htmlInput, 'data-testid': testId } }}
        />
      )}
    />
  );

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" data-testid="kg-path-dialog">
      <DialogTitle>{t('kgFindPath')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          {selector(t('kgPathSource'), source, setSource, 'kg-path-source')}
          {selector(t('kgPathTarget'), target, setTarget, 'kg-path-target')}
          <Box>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>{t('kgPathDirection')}</Typography>
            <ToggleButtonGroup
              exclusive
              fullWidth
              size="small"
              value={direction}
              onChange={(_, value) => { if (value) setDirection(value); }}
            >
              <ToggleButton value="directed" data-testid="kg-path-directed">{t('kgPathDirected')}</ToggleButton>
              <ToggleButton value="undirected" data-testid="kg-path-undirected">{t('kgPathUndirected')}</ToggleButton>
            </ToggleButtonGroup>
          </Box>
          <Typography variant="body2" color="text.secondary">{t('kgPathDirectionHint')}</Typography>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button
          variant="contained"
          data-testid="kg-path-submit"
          disabled={!source || !target}
          onClick={() => {
            if (!source || !target) return;
            onFind({ sourceId: source.id, targetId: target.id, direction });
          }}
        >
          {t('kgFindPath')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
