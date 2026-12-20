import { Button, type SxProps, type Theme } from '@mui/material';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';

import type { SortState, SortKey } from '-/hooks/DirectoryContentContextProvider';

// H.23 P1-2: sortable column button. Defined at module scope — inside
// `FileListHeader` it was a new component identity on every render, so React
// unmounted/remounted each header cell on any state change (focus loss, MUI
// ripple restart, extra commits while the user drags a column edge).
export function SortableHeader({
  columnKey,
  label,
  sx,
  active,
  dir,
  sortByLabel,
  onSelect,
}: {
  columnKey: SortKey;
  label: string;
  sx?: SxProps<Theme>;
  active: boolean;
  dir: SortState['dir'];
  sortByLabel: string;
  onSelect: (key: SortKey) => void;
}) {
  return (
    <Button
      size="small"
      variant="text"
      disableRipple
      onClick={() => onSelect(columnKey)}
      endIcon={
        active ? (
          dir === 'asc' ? (
            <ArrowUpwardIcon fontSize="small" />
          ) : (
            <ArrowDownwardIcon fontSize="small" />
          )
        ) : undefined
      }
      sx={{
        minWidth: 0,
        px: 0.5,
        color: active ? 'primary.main' : 'text.primary',
        fontWeight: 600,
        fontSize: 'caption.fontSize',
        textTransform: 'none',
        justifyContent: 'flex-start',
        ...sx,
      }}
      aria-label={`${sortByLabel} ${label}`}
    >
      {label}
    </Button>
  );
}
