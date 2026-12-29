import { useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography,
} from '@mui/material';
import Autocomplete, { createFilterOptions } from '@mui/material/Autocomplete';
import LocalOfferOutlinedIcon from '@mui/icons-material/LocalOfferOutlined';
import type { DirEntry, IndexEntry } from '../../../shared/ipc-types';
import {
  isAnyDateShapeTag, isPeriodTag, isQuadrantTag, isRatingTag, resolveInputTag,
} from '../../../shared/smart-tags';
import { extractTags, isGeoTag } from '../../../shared/tags';
import { EMPTY_ARR, EMPTY_OBJ } from '-/constants';
import { isFileIdentity } from '-/domain/collection-recovery';
import type { RootState } from '-/reducers';
import { joinPath } from '-/services/path-util';
import { isImeComposing } from '../ime-guard';
import type { CollectionTagChange } from './collectionTagTypes';

interface Props {
  selected: DirEntry[];
  entries: IndexEntry[];
  rootPath: string;
  disabled: boolean;
  onApply: (change: CollectionTagChange) => void;
}

const filterTags = createFilterOptions<string>({ limit: 60 });

function TagField({ action, options, tags, input, onTags, onInput }: {
  action: 'add' | 'remove';
  options: string[];
  tags: string[];
  input: string;
  onTags: (tags: string[]) => void;
  onInput: (input: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Autocomplete
      data-testid={`collection-${action}-tags`}
      multiple freeSolo size="small" filterSelectedOptions clearOnBlur={false}
      forcePopupIcon={options.length > 0}
      options={options} filterOptions={filterTags} value={tags} inputValue={input}
      onChange={(_, values) => onTags([...new Set(values.map((value) => value.trim()).filter(Boolean))])}
      onInputChange={(_, value) => onInput(value)}
      onKeyDown={(event) => {
        if (isImeComposing(event)) event.defaultMuiPrevented = true;
      }}
      renderInput={(params) => (
        <TextField {...params} autoFocus={action === 'add'}
          label={t(action === 'add' ? 'collectionTagAdd' : 'collectionTagRemove')} />
      )}
    />
  );
}

/** Suggestions come from the selected index paths, never from a namesake
 * in the underlying directory. Filename tags cannot be removed by a sidecar. */
function TagDialog({ selected, entries, rootPath, disabled, onApply, onClose }: Props & {
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const stages = useSelector((s: RootState) => s.workflow?.stages ?? EMPTY_ARR);
  const groups = useSelector((s: RootState) => s.taglibrary?.groups ?? EMPTY_ARR);
  const colors = useSelector((s: RootState) => s.settings?.tagColors ?? EMPTY_OBJ);
  const workflow = useMemo(() => new Set(stages.map((stage) => stage.value)), [stages]);
  const { suggestions, removable, sources } = useMemo(() => {
    const paths = new Set(selected.map((entry) => entry.path));
    const existing = new Set<string>();
    const all = new Set([...workflow, ...Object.keys(colors)]);
    const sources: IndexEntry[] = [];
    for (const group of groups) for (const tag of group.tags) all.add(tag);
    for (const entry of entries) {
      for (const tag of entry.tags) all.add(tag);
      if (!paths.has(joinPath(rootPath, entry.path))) continue;
      sources.push(entry);
      const embedded = entry.isDir ? [] : extractTags(entry.name);
      for (const tag of entry.tags) {
        if (!embedded.includes(tag) && !isGeoTag(tag)) existing.add(tag);
      }
    }
    return { suggestions: [...all].filter((tag) => !isGeoTag(tag)).sort(), removable: [...existing].sort(), sources };
  }, [entries, selected, rootPath, workflow, groups, colors]);

  const [added, setAdded] = useState<string[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [adding, setAdding] = useState('');
  const [removing, setRemoving] = useState('');
  const submitted = useRef(false);

  // Include the last input even when the user clicks Apply without pressing
  // Enter. Resolve dates only for additions. Removal needs the exact old tag.
  const now = new Date();
  const add = [...new Set([...added, adding.trim()].filter(Boolean).map((tag) => resolveInputTag(tag, now)))];
  const remove = [...new Set([...removed, removing.trim()].filter(Boolean))];
  const families = [
    isRatingTag, isQuadrantTag, isAnyDateShapeTag, isPeriodTag, (tag: string) => workflow.has(tag),
  ];
  const invalid = add.some((tag) => /[\s\p{Cc}]/u.test(tag) || isGeoTag(tag));
  const error = sources.some((entry) => entry.ownershipConflict) ? t('collectionTagOwnership')
    : sources.some((entry) => !isFileIdentity(entry.identity)) ? t('collectionTagNoIdentity')
    : invalid ? t('collectionTagInvalid')
    : add.some((tag) => remove.includes(tag)) ? t('collectionTagBoth')
    : families.some((member) => add.filter(member).length > 1) ? t('collectionTagConflict')
    : remove.some((tag) => !removable.includes(tag)) ? t('collectionTagNotRemovable')
    : null;
  const canApply = !disabled && !error && add.length + remove.length > 0 &&
    selected.length > 0 && sources.length === selected.length;

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{t('collectionEditTags')}</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, '& > *': { flexShrink: 0 } }}>
        <Box>
          <Typography variant="subtitle2">{t('nSelected', { count: sources.length })}</Typography>
          {sources.slice(0, 3).map((entry) => (
            <Typography key={entry.path} variant="body2" color="text.secondary" noWrap
              title={joinPath(rootPath, entry.path)} sx={{ direction: 'rtl', textAlign: 'left' }}>
              <bdi dir="ltr">{entry.path}</bdi>
            </Typography>
          ))}
          {sources.length > 3 && <Typography variant="caption">+{sources.length - 3}</Typography>}
        </Box>
        <TagField action="add" options={suggestions} tags={added} input={adding}
          onTags={setAdded} onInput={setAdding} />
        <TagField action="remove" options={removable} tags={removed} input={removing}
          onTags={setRemoved} onInput={setRemoving} />
        {error && <Alert severity="warning">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('cancel')}</Button>
        <Button
          variant="contained" disabled={!canApply} data-testid="collection-apply-tags"
          onClick={() => {
            if (!canApply || submitted.current) return;
            submitted.current = true;
            onClose();
            onApply({ add, remove });
          }}
        >
          {t('collectionTagApply')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default function CollectionTagButton(props: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        data-testid="collection-edit-tags" size="small" startIcon={<LocalOfferOutlinedIcon />}
        sx={{ textTransform: 'none' }} disabled={props.disabled || !props.selected.length}
        onClick={() => setOpen(true)}
      >
        {t('collectionEditTags')}
      </Button>
      {open && <TagDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
