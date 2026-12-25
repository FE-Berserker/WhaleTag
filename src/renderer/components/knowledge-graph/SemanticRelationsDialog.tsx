import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  List,
  ListItem,
  ListItemText,
  MenuItem,
  Stack,
  TablePagination,
  TextField,
  Typography,
} from '@mui/material';
import { AddLink, Close, DeleteOutlined, EditOutlined } from '@mui/icons-material';
import {
  MAX_SEMANTIC_RELATION_BATCH_DELETE,
  SEMANTIC_RELATION_TYPES,
  type SemanticPathKind,
  type SemanticRelation,
  type SemanticRelationBatchDeleteResult,
  type SemanticRelationDraft,
  type SemanticRelationEndpoint,
  type SemanticRelationType,
} from '-/../shared/semantic-relations';
import SemanticEndpointField, { emptyTagEndpoint } from './SemanticEndpointField';
import {
  semanticEndpointKindLabel,
  semanticEndpointLabel,
  semanticRelationArrow,
  semanticRelationTypeLabel,
} from './semanticRelationType';

interface SemanticRelationsDialogProps {
  open: boolean;
  availableTags: readonly string[];
  relations: readonly SemanticRelation[];
  mutating: boolean;
  onClose: () => void;
  onBrowse: (kind: SemanticPathKind) => Promise<string | null>;
  onSave: (draft: SemanticRelationDraft) => Promise<SemanticRelation>;
  onDelete: (id: string) => Promise<void>;
  onDeleteMany: (ids: string[]) => Promise<SemanticRelationBatchDeleteResult>;
}

type RelationSortKey = 'updatedAt' | 'source' | 'type' | 'target';
type SortDirection = 'asc' | 'desc';

const RELATION_SORT_OPTIONS = [
  { value: 'updatedAt', labelKey: 'kgRelSort_updatedAt' },
  { value: 'source', labelKey: 'kgRelSort_source' },
  { value: 'type', labelKey: 'kgRelSort_type' },
  { value: 'target', labelKey: 'kgRelSort_target' },
] as const;

const hasValue = (endpoint: SemanticRelationEndpoint): boolean =>
  endpoint.kind === 'tag' ? !!endpoint.tag.trim() : !!endpoint.path.trim();

const selectionInputProps = (label: string, testId: string) => ({ 'aria-label': label, 'data-testid': testId });

export default function SemanticRelationsDialog({
  open,
  availableTags,
  relations,
  mutating,
  onClose,
  onBrowse,
  onSave,
  onDelete,
  onDeleteMany,
}: SemanticRelationsDialogProps) {
  const { t } = useTranslation();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [source, setSource] = useState<SemanticRelationEndpoint>(emptyTagEndpoint);
  const [target, setTarget] = useState<SemanticRelationEndpoint>(emptyTagEndpoint);
  const [type, setType] = useState<SemanticRelationType>('related');
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<SemanticRelation | null>(null);
  const [bulkCandidateIds, setBulkCandidateIds] = useState<string[] | null>(null);
  const [relationFilter, setRelationFilter] = useState('');
  const [sortKey, setSortKey] = useState<RelationSortKey>('updatedAt');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(50);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [browsing, setBrowsing] = useState(false);
  const busy = mutating || browsing;
  const collator = useMemo(() => new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }), []);

  const resetForm = () => {
    setEditingId(null);
    setSource(emptyTagEndpoint());
    setTarget(emptyTagEndpoint());
    setType('related');
    setFormError(null);
  };

  useEffect(() => {
    if (open) {
      resetForm();
      setRelationFilter('');
      setSortKey('updatedAt');
      setSortDirection('desc');
      setPage(0);
      setRowsPerPage(50);
      setSelectedIds(new Set());
    } else {
      setDeleteCandidate(null);
      setBulkCandidateIds(null);
    }
  }, [open]);

  const query = relationFilter.trim().toLocaleLowerCase();
  const filteredRelations = useMemo(() => relations.filter((relation) =>
    !query || `${semanticEndpointLabel(relation.source)} ${semanticEndpointLabel(relation.target)} ${semanticRelationTypeLabel(t, relation.type)}`.toLocaleLowerCase().includes(query)
  ), [query, relations, t]);

  // What is selected is what can be seen: a relation that stops matching the filter (or no
  // longer exists) leaves the batch selection, so a bulk delete can never reach a row the
  // user cannot currently inspect. Everything that still matches stays selected.
  useEffect(() => {
    const visible = new Set(filteredRelations.map((relation) => relation.id));
    setSelectedIds((current) => {
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [filteredRelations]);

  const handleSave = async () => {
    setFormError(null);
    try {
      await onSave({ ...(editingId ? { id: editingId } : {}), source, target, type });
      resetForm();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setFormError(/ENOENT|no such file|not a file|not a directory/i.test(message)
        ? t('kgRelPathMissing')
        : message);
    }
  };

  const editRelation = (relation: SemanticRelation) => {
    setEditingId(relation.id);
    setSource({ ...relation.source });
    setTarget({ ...relation.target });
    setType(relation.type);
    setFormError(null);
  };

  const browse = async (kind: SemanticPathKind, setEndpoint: (endpoint: SemanticRelationEndpoint) => void) => {
    setFormError(null);
    setBrowsing(true);
    try {
      const picked = await onBrowse(kind);
      if (picked) setEndpoint({ kind, path: picked });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setBrowsing(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteCandidate) return;
    try {
      await onDelete(deleteCandidate.id);
      if (editingId === deleteCandidate.id) resetForm();
      setDeleteCandidate(null);
    } catch (error) {
      setDeleteCandidate(null);
      setFormError(error instanceof Error ? error.message : String(error));
    }
  };

  const confirmBulkDelete = async () => {
    if (!bulkCandidateIds?.length) return;
    try {
      const result = await onDeleteMany(bulkCandidateIds);
      const settled = new Set([...result.deletedIds, ...result.missingIds]);
      if (editingId && settled.has(editingId)) resetForm();
      setSelectedIds((current) => new Set([...current].filter((id) => !settled.has(id))));
      setBulkCandidateIds(null);
    } catch (error) {
      setBulkCandidateIds(null);
      setFormError(error instanceof Error ? error.message : String(error));
    }
  };

  const sortedRelations = useMemo(() => [...filteredRelations].sort((left, right) => {
    const leftValue = sortKey === 'updatedAt' ? left.updatedAt
      : sortKey === 'source' ? semanticEndpointLabel(left.source)
        : sortKey === 'target' ? semanticEndpointLabel(left.target)
          : semanticRelationTypeLabel(t, left.type);
    const rightValue = sortKey === 'updatedAt' ? right.updatedAt
      : sortKey === 'source' ? semanticEndpointLabel(right.source)
        : sortKey === 'target' ? semanticEndpointLabel(right.target)
          : semanticRelationTypeLabel(t, right.type);
    const compared = collator.compare(leftValue, rightValue) || collator.compare(left.id, right.id);
    return sortDirection === 'asc' ? compared : -compared;
  }), [collator, filteredRelations, sortDirection, sortKey, t]);
  const pageCount = Math.max(1, Math.ceil(sortedRelations.length / rowsPerPage));
  useEffect(() => {
    if (page >= pageCount) setPage(pageCount - 1);
  }, [page, pageCount]);
  const visibleRelations = sortedRelations.slice(page * rowsPerPage, (page + 1) * rowsPerPage);
  const visibleIds = visibleRelations.map((relation) => relation.id);
  const selectedOnPage = visibleIds.filter((id) => selectedIds.has(id)).length;
  const allPageSelected = visibleIds.length > 0 && selectedOnPage === visibleIds.length;

  const toggleRelation = (id: string) => {
    setFormError(null);
    if (!selectedIds.has(id) && selectedIds.size >= MAX_SEMANTIC_RELATION_BATCH_DELETE) {
      setFormError(t('kgRelBatchLimit', { max: MAX_SEMANTIC_RELATION_BATCH_DELETE }));
      return;
    }
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX_SEMANTIC_RELATION_BATCH_DELETE) next.add(id);
      else return current;
      return next;
    });
  };

  const togglePage = () => {
    setFormError(null);
    if (allPageSelected) {
      const pageIds = new Set(visibleIds);
      setSelectedIds((current) => new Set([...current].filter((id) => !pageIds.has(id))));
      return;
    }
    const next = new Set(selectedIds);
    for (const id of visibleIds) next.add(id);
    if (next.size > MAX_SEMANTIC_RELATION_BATCH_DELETE) {
      setFormError(t('kgRelBatchLimit', { max: MAX_SEMANTIC_RELATION_BATCH_DELETE }));
      return;
    }
    setSelectedIds((current) => {
      const latest = new Set(current);
      for (const id of visibleIds) latest.add(id);
      return latest.size <= MAX_SEMANTIC_RELATION_BATCH_DELETE ? latest : current;
    });
  };

  const selectFiltered = () => {
    setFormError(null);
    const next = new Set([...selectedIds, ...filteredRelations.map((relation) => relation.id)]);
    if (next.size > MAX_SEMANTIC_RELATION_BATCH_DELETE) {
      setFormError(t('kgRelBatchLimit', { max: MAX_SEMANTIC_RELATION_BATCH_DELETE }));
      return;
    }
    setSelectedIds((current) => {
      const latest = new Set(current);
      for (const relation of filteredRelations) latest.add(relation.id);
      return latest.size <= MAX_SEMANTIC_RELATION_BATCH_DELETE ? latest : current;
    });
  };

  return (
    <>
      <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="md" data-testid="kg-relations-dialog">
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          {t('kgRelManage')}
          <IconButton aria-label={t('close')} onClick={onClose} disabled={busy} size="small"><Close /></IconButton>
        </DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{t('kgRelHelp')}</Typography>
          <Box component="form" onSubmit={(event) => { event.preventDefault(); void handleSave(); }}>
            <Stack spacing={1.5}>
              <SemanticEndpointField
                label={t('kgRelSource')}
                value={source}
                availableTags={availableTags}
                disabled={busy}
                testId="kg-relation-source"
                onChange={setSource}
                onBrowse={(kind) => void browse(kind, setSource)}
              />
              <SemanticEndpointField
                label={t('kgRelTarget')}
                value={target}
                availableTags={availableTags}
                disabled={busy}
                testId="kg-relation-target"
                onChange={setTarget}
                onBrowse={(kind) => void browse(kind, setTarget)}
              />
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr auto' }, gap: 1.5 }}>
                <TextField
                  select
                  label={t('kgRelType')}
                  value={type}
                  onChange={(event) => setType(event.target.value as SemanticRelationType)}
                  size="small"
                  slotProps={{ htmlInput: { 'data-testid': 'kg-relation-type' } }}
                >
                  {SEMANTIC_RELATION_TYPES.map((relationType) => (
                    <MenuItem key={relationType} value={relationType}>
                      {semanticRelationTypeLabel(t, relationType)} {semanticRelationArrow(relationType)}
                    </MenuItem>
                  ))}
                </TextField>
                <Button
                  type="submit"
                  variant="contained"
                  startIcon={<AddLink />}
                  disabled={busy || !hasValue(source) || !hasValue(target)}
                  data-testid="kg-relation-save"
                  sx={{ minHeight: 40, whiteSpace: 'nowrap' }}
                >
                  {editingId ? t('kgRelUpdate') : t('kgRelCreate')}
                </Button>
              </Box>
            </Stack>
          </Box>
          {editingId && <Button size="small" onClick={resetForm} disabled={busy} sx={{ mt: 1 }}>{t('kgRelCancelEdit')}</Button>}
          {formError && <Typography role="alert" color="error" sx={{ mt: 2, overflowWrap: 'anywhere' }}>{formError}</Typography>}
          <Typography variant="subtitle2" sx={{ mt: 3, mb: 1 }}>{t('kgRelExisting', { count: relations.length })}</Typography>
          {relations.length > 0 && (
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'minmax(180px, 1fr) 180px auto' }, gap: 1, mb: 1 }}>
              <TextField
                size="small"
                fullWidth
                label={t('kgRelFilter')}
                value={relationFilter}
                onChange={(event) => { setRelationFilter(event.target.value); setPage(0); }}
                slotProps={{ htmlInput: { 'data-testid': 'kg-relation-filter' } }}
              />
              <TextField
                select
                size="small"
                label={t('kgRelSortBy')}
                value={sortKey}
                onChange={(event) => { setSortKey(event.target.value as RelationSortKey); setPage(0); }}
                slotProps={{ htmlInput: { 'data-testid': 'kg-relation-sort' } }}
              >
                {RELATION_SORT_OPTIONS.map((option) => <MenuItem key={option.value} value={option.value}>{t(option.labelKey)}</MenuItem>)}
              </TextField>
              <Button size="small" onClick={() => setSortDirection((current) => current === 'asc' ? 'desc' : 'asc')} data-testid="kg-relation-sort-direction">
                {t(sortDirection === 'asc' ? 'kgRelSortAscending' : 'kgRelSortDescending')}
              </Button>
            </Box>
          )}
          {query && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
              {t('kgRelFiltered', { filtered: filteredRelations.length, total: relations.length })}
            </Typography>
          )}
          {filteredRelations.length > 0 && (
            <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
              <Checkbox
                checked={allPageSelected}
                indeterminate={selectedOnPage > 0 && !allPageSelected}
                onChange={togglePage}
                disabled={busy}
                slotProps={{ input: selectionInputProps(t('kgRelSelectPage'), 'kg-relation-select-page') }}
              />
              <Typography variant="body2">{t('kgRelSelectPage')}</Typography>
              {selectedIds.size > 0 && <Typography variant="body2" color="primary">{t('kgRelSelected', { count: selectedIds.size })}</Typography>}
              {selectedIds.size > 0 && filteredRelations.some((relation) => !selectedIds.has(relation.id)) && (
                <Button size="small" onClick={selectFiltered} disabled={busy || filteredRelations.length > MAX_SEMANTIC_RELATION_BATCH_DELETE} data-testid="kg-relation-select-filtered">
                  {t('kgRelSelectFiltered', { count: filteredRelations.length })}
                </Button>
              )}
              {selectedIds.size > 0 && <Button size="small" onClick={() => setSelectedIds(new Set())} disabled={busy}>{t('kgRelClearSelection')}</Button>}
              {selectedIds.size > 0 && (
                <Button size="small" color="error" variant="outlined" startIcon={<DeleteOutlined />} onClick={() => setBulkCandidateIds([...selectedIds])} disabled={busy} data-testid="kg-relation-delete-selected">
                  {t('kgRelDeleteSelected', { count: selectedIds.size })}
                </Button>
              )}
            </Stack>
          )}
          {relations.length === 0 ? (
            <Typography color="text.secondary" variant="body2">{t('kgRelEmpty')}</Typography>
          ) : filteredRelations.length === 0 ? (
            <Typography color="text.secondary" variant="body2">{t('tagCloudNoMatch')}</Typography>
          ) : (
            <>
              <List dense data-testid="kg-relation-list" sx={{ maxHeight: 320, overflow: 'auto' }}>
                {visibleRelations.map((relation) => {
                  const sourceLabel = semanticEndpointLabel(relation.source);
                  const targetLabel = semanticEndpointLabel(relation.target);
                  const relationLabel = `${sourceLabel} ${semanticRelationArrow(relation.type)} ${targetLabel}`;
                  return (
                    <ListItem
                      key={relation.id}
                      data-testid={`kg-relation-${relation.id}`}
                      secondaryAction={
                        <Stack direction="row" spacing={0.5}>
                          <IconButton
                            aria-label={`${t('kgRelEdit')} ${sourceLabel} ${targetLabel}`}
                            onClick={() => editRelation(relation)}
                            disabled={busy}
                            data-testid={`kg-relation-edit-${relation.id}`}
                          ><EditOutlined fontSize="small" /></IconButton>
                          <IconButton
                            aria-label={`${t('kgRelDelete')} ${sourceLabel} ${targetLabel}`}
                            onClick={() => setDeleteCandidate(relation)}
                            disabled={busy}
                            data-testid={`kg-relation-delete-${relation.id}`}
                          ><DeleteOutlined fontSize="small" /></IconButton>
                        </Stack>
                      }
                    >
                      <Checkbox
                        checked={selectedIds.has(relation.id)}
                        onChange={() => toggleRelation(relation.id)}
                        disabled={busy}
                        sx={{ mr: 1 }}
                        slotProps={{ input: selectionInputProps(`${t('kgRelSelectRelation')} ${relationLabel}`, `kg-relation-select-${relation.id}`) }}
                      />
                      <ListItemText
                        primary={relationLabel}
                        secondary={`${semanticEndpointKindLabel(t, relation.source)} · ${semanticRelationTypeLabel(t, relation.type)} · ${semanticEndpointKindLabel(t, relation.target)}`}
                        slotProps={{ primary: { noWrap: true, sx: { pr: 10 } }, secondary: { noWrap: true, sx: { pr: 10 } } }}
                      />
                    </ListItem>
                  );
                })}
              </List>
              <TablePagination
                component="div"
                count={sortedRelations.length}
                page={page}
                onPageChange={(_event, nextPage) => setPage(nextPage)}
                rowsPerPage={rowsPerPage}
                onRowsPerPageChange={(event) => { setRowsPerPage(Number(event.target.value)); setPage(0); }}
                rowsPerPageOptions={[50, 100, 200]}
                labelRowsPerPage={t('kgRelRowsPerPage')}
                labelDisplayedRows={({ from, to, count }) => t('kgRelPageRange', { from, to, count })}
                data-testid="kg-relation-pagination"
              />
            </>
          )}
        </DialogContent>
        <DialogActions><Button onClick={onClose} disabled={busy}>{t('close')}</Button></DialogActions>
      </Dialog>
      <Dialog open={deleteCandidate !== null} onClose={() => setDeleteCandidate(null)}>
        <DialogTitle>{t('kgRelDeleteTitle')}</DialogTitle>
        <DialogContent><Typography>{t('kgRelDeleteConfirm')}</Typography></DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteCandidate(null)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" onClick={() => void confirmDelete()} disabled={mutating} data-testid="kg-relation-confirm-delete">
            {t('kgRelDelete')}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog open={bulkCandidateIds !== null} onClose={() => setBulkCandidateIds(null)}>
        <DialogTitle>{t('kgRelDeleteSelectedTitle')}</DialogTitle>
        <DialogContent>
          <Typography>{t('kgRelDeleteSelectedConfirm', { count: bulkCandidateIds?.length ?? 0 })}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t('kgRelDeleteSelectedWarning')}</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBulkCandidateIds(null)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" onClick={() => void confirmBulkDelete()} disabled={mutating} data-testid="kg-relation-confirm-bulk-delete">
            {t('kgRelDeleteSelected', { count: bulkCandidateIds?.length ?? 0 })}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
