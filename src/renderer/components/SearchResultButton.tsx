import { useId, type KeyboardEventHandler, type ReactNode } from 'react';
import { Box, ListItemButton, ListItemIcon, ListItemText } from '@mui/material';
import FolderIcon from '@mui/icons-material/Folder';
import { relativeParentPath } from '-/services/path-util';
import FileTypeIcon from './FileTypeIcon';

interface Props {
  rootPath: string;
  path: string;
  name: string;
  isDir?: boolean;
  rootLabel?: string;
  highlightedName?: ReactNode;
  snippet?: ReactNode;
  onPick: () => void;
  index?: number;
  onKeyDown?: KeyboardEventHandler;
}

/** A shared source line for filename, full-text and advanced search results. */
export default function SearchResultButton({
  rootPath,
  path,
  name,
  isDir,
  rootLabel,
  highlightedName,
  snippet,
  onPick,
  index,
  onKeyDown,
}: Props) {
  const snippetId = useId();
  const fixedRow = index !== undefined;
  return (
    <ListItemButton
      dense
      data-index={index}
      title={path}
      aria-label={path}
      aria-describedby={snippet ? snippetId : undefined}
      sx={fixedRow ? { height: '100%' } : undefined}
      onClick={onPick}
      onKeyDown={onKeyDown}
    >
      <ListItemIcon sx={{ minWidth: 36 }}>
        {isDir ? <FolderIcon fontSize="small" /> : <FileTypeIcon name={name} size={20} />}
      </ListItemIcon>
      <ListItemText
        primary={highlightedName ?? name}
        secondary={
          <>
            <Box component="span" sx={{ display: 'flex', gap: 0.75 }}>
              {rootLabel && (
                <Box
                  component="span"
                  data-testid="search-result-root"
                  sx={{
                    maxWidth: '46%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    borderRight: 1, borderColor: 'divider', pr: 0.75,
                  }}
                >
                  {rootLabel}
                </Box>
              )}
              {/* Clip long parents from the left, preserving the nearest
                  directory and the native reading order of the path. */}
              <Box
                component="span"
                data-testid="search-result-parent"
                sx={{
                  flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left',
                }}
              >
                <bdi dir="ltr">{relativeParentPath(rootPath, path)}</bdi>
              </Box>
            </Box>
            {snippet && <span id={snippetId}>{snippet}</span>}
          </>
        }
        slotProps={{
          primary: { noWrap: true },
          secondary: { component: 'span', sx: { fontSize: 11, overflowWrap: 'anywhere' } },
        }}
      />
    </ListItemButton>
  );
}
