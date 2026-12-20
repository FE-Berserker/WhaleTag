import { Box, Chip, Stack, Typography } from '@mui/material';
import EditNoteIcon from '@mui/icons-material/EditNote';
import type { TFunction } from 'i18next';

import type { TagGroup } from '-/domain/tag-library';
import type { useTagDisplayLabels } from '-/hooks/useTagDisplayLabels';
import type { RootState } from '-/reducers';
import InlineTagInput from '-/components/InlineTagInput';
import { outlinedTagChipSx } from '-/services/tag-display';

interface TagSectionProps {
  tags: string[];
  tagColors: Record<string, string>;
  groups: TagGroup[];
  t: TFunction;
  onAdd: (tag: string) => void;
  onRemove: (tag: string) => void;
  readOnly: boolean;
}

/** The caption with the inline tag editor; the same block serves both selections. */
export function TagSection({
  tags,
  tagColors,
  groups,
  t,
  onAdd,
  onRemove,
  readOnly,
}: TagSectionProps) {
  return (
    <Box>
      <Typography variant="caption" color="text.secondary">
        {t('tags')}
      </Typography>
      <Box sx={{ mt: 0.5 }}>
        <InlineTagInput
          tags={tags}
          tagColors={tagColors}
          groups={groups}
          t={t}
          onAdd={onAdd}
          onRemove={onRemove}
          readOnly={readOnly}
        />
      </Box>
    </Box>
  );
}

/** The outlined chips that open the shared TagMetaDialog for one tag each. */
export function EditTagChips({
  visibleTags,
  visibleTagLabels,
  tagColors,
  tagShape,
  onEditTag,
  t,
}: {
  visibleTags: string[];
  visibleTagLabels: ReturnType<typeof useTagDisplayLabels>;
  tagColors: Record<string, string>;
  tagShape: NonNullable<RootState['settings']>['tagShape'];
  onEditTag: (tag: string) => void;
  t: TFunction;
}) {
  if (visibleTags.length === 0) return null;
  return (
    <Box>
      <Stack
        direction="row"
        spacing={0.5}
        sx={{ alignItems: 'center', mb: 0.5 }}
      >
        <EditNoteIcon fontSize="small" color="action" />
        <Typography variant="caption" color="text.secondary">
          {t('editTag')}
        </Typography>
      </Stack>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
        {visibleTags.map((tag, i) => {
          const c = tagColors[tag] || undefined;
          return (
            <Chip
              key={tag}
              label={visibleTagLabels[i]}
              size="small"
              variant="outlined"
              sx={outlinedTagChipSx(c, tagShape)}
              onClick={() => onEditTag(tag)}
            />
          );
        })}
      </Box>
    </Box>
  );
}
