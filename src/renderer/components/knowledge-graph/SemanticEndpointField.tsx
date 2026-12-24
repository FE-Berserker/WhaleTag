import { Autocomplete, Box, Button, MenuItem, TextField } from '@mui/material';
import { FolderOpenOutlined } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';
import type { SemanticPathKind, SemanticRelationEndpoint } from '-/../shared/semantic-relations';

export const emptyTagEndpoint = (): SemanticRelationEndpoint => ({ kind: 'tag', tag: '' });

export default function SemanticEndpointField({
  label,
  value,
  availableTags,
  disabled,
  testId,
  onChange,
  onBrowse,
}: {
  label: string;
  value: SemanticRelationEndpoint;
  availableTags: readonly string[];
  disabled: boolean;
  testId: string;
  onChange: (endpoint: SemanticRelationEndpoint) => void;
  onBrowse: (kind: SemanticPathKind) => void;
}) {
  const { t } = useTranslation();
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '130px 1fr auto' }, gap: 1 }}>
      <TextField
        select
        size="small"
        disabled={disabled}
        label={t('kgRelEndpointKind')}
        value={value.kind}
        onChange={(event) => {
          const kind = event.target.value;
          if (kind === 'tag') onChange(emptyTagEndpoint());
          if (kind === 'file' || kind === 'directory') onChange({ kind, path: '' });
        }}
        slotProps={{ htmlInput: { 'data-testid': `${testId}-kind` } }}
      >
        <MenuItem value="tag">{t('kgRelEndpointTag')}</MenuItem>
        <MenuItem value="file">{t('kgRelEndpointFile')}</MenuItem>
        <MenuItem value="directory">{t('kgRelEndpointDirectory')}</MenuItem>
      </TextField>
      {value.kind === 'tag' ? (
        <Autocomplete
          freeSolo
          disabled={disabled}
          options={[...availableTags]}
          value={value.tag}
          onChange={(_event, next) => onChange({ kind: 'tag', tag: next ?? '' })}
          onInputChange={(_event, next) => onChange({ kind: 'tag', tag: next })}
          renderInput={(params) => (
            <TextField
              {...params}
              label={label}
              size="small"
              required
              slotProps={{
                ...params.slotProps,
                htmlInput: { ...params.slotProps.htmlInput, 'data-testid': testId },
              }}
            />
          )}
        />
      ) : (
        <TextField
          size="small"
          disabled={disabled}
          label={label}
          value={value.path}
          onChange={(event) => onChange({ kind: value.kind, path: event.target.value })}
          required
          slotProps={{ htmlInput: { 'data-testid': testId } }}
        />
      )}
      {value.kind === 'tag' ? <Box sx={{ display: { xs: 'none', sm: 'block' } }} /> : (
        <Button
          variant="outlined"
          startIcon={<FolderOpenOutlined />}
          onClick={() => onBrowse(value.kind)}
          disabled={disabled}
          data-testid={`${testId}-browse`}
          sx={{ whiteSpace: 'nowrap' }}
        >
          {t(value.kind === 'file' ? 'kgRelBrowseFile' : 'kgRelBrowseDirectory')}
        </Button>
      )}
    </Box>
  );
}
