import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Tooltip,
} from '@mui/material';
import SortIcon from '@mui/icons-material/Sort';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';

import type { SortState, SortKey } from '-/hooks/DirectoryContentContextProvider';

/**
 * The toolbar's unified sort control: a field dropdown whose trigger carries
 * the direction arrow. `FileListHeader` mounts it only for the views that show
 * file rows. The column-header sort buttons in `RowColumnLabels` are the
 * second, in-place entry point — both flip the same `sort` state, so this one
 * stays as the fallback for keyboard / a11y users.
 */
export function SortControl({
  sort,
  setSort,
  sortKeys,
  compact = false,
}: {
  sort: SortState;
  /** Called with the same shape used to update the context. The component
   *  internally implements toggle-dir on the same key. */
  setSort: (next: SortState) => void;
  /** List of sortable keys; rendered in the sort menu in this order. */
  sortKeys: readonly SortKey[];
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null);

  const closeSortMenu = useCallback(() => {
    setSortAnchor(null);
    // MUI Menu restores focus to the anchor button on close, which leaves the
    // button stuck in a visible focus/active state. Defer blurring so it runs
    // after MUI's focus restoration.
    requestAnimationFrame(() => {
      sortAnchor?.blur();
    });
  }, [sortAnchor]);

  const changeSort = (key: SortKey) => {
    const dir: SortState['dir'] =
      sort.key === key && sort.dir === 'asc' ? 'desc' : 'asc';
    setSort({ key, dir });
  };

  return (
    <>
      {compact ? (
        <Tooltip title={t(sort.key)} describeChild>
          <IconButton
            size="small"
            aria-label={t('sortBy')}
            aria-haspopup="menu"
            aria-expanded={Boolean(sortAnchor)}
            onClick={(e) => setSortAnchor(e.currentTarget)}
          >
            <SortIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      ) : (
        <Button
          size="small"
          color="inherit"
          startIcon={<SortIcon fontSize="small" />}
          endIcon={
            sort.dir === 'asc' ? (
              <ArrowUpwardIcon fontSize="small" />
            ) : (
              <ArrowDownwardIcon fontSize="small" />
            )
          }
          onClick={(e) => setSortAnchor(e.currentTarget)}
          sx={{ textTransform: 'none' }}
        >
          {t(sort.key)}
        </Button>
      )}
      <Menu
        open={sortAnchor !== null}
        anchorEl={sortAnchor}
        onClose={closeSortMenu}
      >
        {sortKeys.map((key) => (
          <MenuItem
            key={key}
            selected={sort.key === key}
            onClick={() => {
              changeSort(key);
              closeSortMenu();
            }}
          >
            <ListItemText>{t(key)}</ListItemText>
            {sort.key === key ? (
              <ListItemIcon sx={{ ml: 1, minWidth: 0 }}>
                {sort.dir === 'asc' ? (
                  <ArrowUpwardIcon fontSize="small" />
                ) : (
                  <ArrowDownwardIcon fontSize="small" />
                )}
              </ListItemIcon>
            ) : null}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
