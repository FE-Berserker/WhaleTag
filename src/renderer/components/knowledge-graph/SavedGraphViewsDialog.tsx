import { useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  IconButton, List, ListItem, ListItemText, Stack, TextField, Typography,
} from '@mui/material';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlined';
import EditIcon from '@mui/icons-material/Edit';
import FileDownloadIcon from '@mui/icons-material/FileDownload';
import FileUploadIcon from '@mui/icons-material/FileUpload';
import SaveIcon from '@mui/icons-material/Save';
import UpdateIcon from '@mui/icons-material/Update';
import { useTranslation } from 'react-i18next';
import { MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS, MAX_SAVED_VIEW_NAME_LENGTH, savedKnowledgeGraphViewNameKey, type SavedKnowledgeGraphView } from './savedViews';

interface SavedGraphViewsDialogProps {
  open: boolean;
  views: SavedKnowledgeGraphView[];
  onClose: () => void;
  onSave: (name: string) => boolean;
  onApply: (view: SavedKnowledgeGraphView) => void;
  onRename: (id: string, name: string) => boolean;
  onDelete: (id: string) => boolean;
  onUpdate: (id: string) => boolean;
  onImport: (file: File) => Promise<boolean>;
  onExport: () => Promise<void>;
}

export function SavedGraphViewsDialog({ open, views, onClose, onSave, onApply, onRename, onDelete, onUpdate, onImport, onExport }: SavedGraphViewsDialogProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(''); setRenameId(null); setRenameValue(''); setDeleteId(null);
  }, [open]);
  const duplicate = (value: string, exceptId?: string) => views.some((view) => view.id !== exceptId && savedKnowledgeGraphViewNameKey(view.name) === savedKnowledgeGraphViewNameKey(value));
  const saveDisabled = !name.trim() || duplicate(name) || views.length >= MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS;
  const pendingDelete = views.find((view) => view.id === deleteId) ?? null;
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" data-testid="kgSavedViewsDialog">
      <DialogTitle>{t('kgSavedViews')}</DialogTitle>
      <DialogContent dividers>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { sm: 'flex-start' } }}>
          <TextField
            fullWidth size="small" label={t('kgSavedViewName')} value={name} autoFocus
            slotProps={{ htmlInput: { maxLength: MAX_SAVED_VIEW_NAME_LENGTH, 'data-testid': 'kgSavedViewNameInput' } }}
            onChange={(event) => setName(event.target.value)}
            error={duplicate(name)} helperText={duplicate(name) ? t('kgSavedViewDuplicate') : t('kgSavedViewsLimit', { count: MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS })}
          />
          <Button variant="contained" startIcon={<SaveIcon />} disabled={saveDisabled} data-testid="kgSaveCurrentView"
            onClick={() => { if (onSave(name.trim())) setName(''); }}>{t('kgSaveCurrentView')}</Button>
        </Stack>
        <Stack direction="row" spacing={1} sx={{ mt: 2, flexWrap: 'wrap' }} useFlexGap>
          <Button component="label" variant="outlined" startIcon={<FileUploadIcon />} disabled={importing || views.length >= MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS} data-testid="kgImportViews">
            {importing ? t('loading') : t('kgImportViews')}
            <input hidden type="file" accept="application/json,.json" disabled={importing || views.length >= MAX_SAVED_KNOWLEDGE_GRAPH_VIEWS} data-testid="kgImportViewsInput"
              onChange={async (event) => {
                const input = event.currentTarget;
                const file = input.files?.[0];
                if (!file) return;
                setImporting(true);
                try { await onImport(file); } finally { input.value = ''; setImporting(false); }
              }} />
          </Button>
          <Button variant="outlined" startIcon={<FileDownloadIcon />} disabled={exporting || views.length === 0} data-testid="kgExportViews"
            onClick={async () => { setExporting(true); try { await onExport(); } finally { setExporting(false); } }}>{exporting ? t('loading') : t('kgExportViews')}</Button>
        </Stack>
        {views.length === 0 ? (
          <Typography color="text.secondary" sx={{ py: 4, textAlign: 'center' }}>{t('kgNoSavedViews')}</Typography>
        ) : (
          <List sx={{ mt: 2 }}>
            {views.map((view) => (
              <ListItem key={view.id} sx={{ alignItems: 'flex-start', px: 0, gap: 1 }} data-testid={`kgSavedView-${view.id}`}>
                {renameId === view.id ? (
                  <Stack direction="row" spacing={1} sx={{ flex: 1 }}>
                    <TextField fullWidth size="small" value={renameValue} slotProps={{ htmlInput: { maxLength: MAX_SAVED_VIEW_NAME_LENGTH, 'aria-label': t('kgRenameSavedView'), 'data-testid': 'kgRenameViewInput' } }}
                      onChange={(event) => setRenameValue(event.target.value)} />
                    <IconButton aria-label={t('save')} data-testid="kgConfirmRenameView" disabled={!renameValue.trim() || duplicate(renameValue, view.id)}
                      onClick={() => { if (onRename(view.id, renameValue)) setRenameId(null); }}><CheckIcon /></IconButton>
                    <IconButton aria-label={t('cancel')} data-testid="kgCancelRenameView" onClick={() => setRenameId(null)}><CloseIcon /></IconButton>
                  </Stack>
                ) : (
                  <>
                    <ListItemText
                      primary={view.name}
                      slotProps={{ primary: { title: view.name, sx: { overflowWrap: 'anywhere' } } }}
                      secondary={<Typography component="span" variant="caption" color="text.secondary">{new Date(view.updatedAt).toLocaleString()}</Typography>}
                    />
                    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }} useFlexGap>
                      <Chip size="small" label={t(view.prefs.graphMode === 'semantic' ? 'kgModeSemantic' : 'kgModeCooccurrence')} />
                      {view.prefs.semanticNeighborhoodDepth > 0 && <Chip size="small" label={t('kgSavedViewDepth', { count: view.prefs.semanticNeighborhoodDepth })} />}
                      {view.path && <Chip size="small" label={t('kgFindPath')} />}
                      <Button size="small" startIcon={<UpdateIcon />} title={t('kgUpdateViewHint')} data-testid={`kgUpdateView-${view.id}`} onClick={() => onUpdate(view.id)}>{t('kgUpdateView')}</Button>
                      <Button size="small" data-testid={`kgApplyView-${view.id}`} onClick={() => onApply(view)}>{t('kgApplyView')}</Button>
                      <IconButton size="small" data-testid={`kgRenameView-${view.id}`} aria-label={`${t('kgRenameSavedView')} ${view.name}`} onClick={() => { setRenameId(view.id); setRenameValue(view.name); setDeleteId(null); }}><EditIcon fontSize="small" /></IconButton>
                      <IconButton size="small" data-testid={`kgDeleteView-${view.id}`} aria-label={`${t('kgDeleteSavedView')} ${view.name}`} onClick={() => { setDeleteId(view.id); setRenameId(null); }}><DeleteOutlineIcon fontSize="small" /></IconButton>
                    </Stack>
                  </>
                )}
              </ListItem>
            ))}
          </List>
        )}
        {pendingDelete && (
          <Alert severity="warning" sx={{ mt: 1 }} data-testid="kgDeleteViewConfirm">
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{t('kgDeleteSavedViewConfirm', { name: pendingDelete.name })}</Typography>
            <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
              <Button size="small" color="error" variant="contained" data-testid="kgConfirmDeleteView" onClick={() => { if (onDelete(pendingDelete.id)) setDeleteId(null); }}>{t('delete')}</Button>
              <Button size="small" onClick={() => setDeleteId(null)}>{t('cancel')}</Button>
            </Stack>
          </Alert>
        )}
        <Box sx={{ minHeight: 4 }} />
      </DialogContent>
      <DialogActions><Button onClick={onClose}>{t('close')}</Button></DialogActions>
    </Dialog>
  );
}
