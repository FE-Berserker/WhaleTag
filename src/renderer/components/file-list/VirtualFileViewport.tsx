import { styled } from '@mui/material/styles';
import type { FileCellData } from '../file-cell';
import { GRID_CELL_GAP } from './grid-layout';

/**
 * Virtual rows and cards churn as the viewport moves. Serialize their fixed
 * styles once on the scroll container, leaving only dimensions on each cell.
 */
export const VirtualFileViewport = styled('div')(({ theme }) => ({
  flex: 1,
  minHeight: 0,
  minWidth: 0,
  // Recycled rows change identity on most fast-scroll frames. Keep all
  // theme work here, including the focus, drag target and zebra states.
  '& .file-row': {
    display: 'flex',
    alignItems: 'center',
    boxSizing: 'border-box',
    paddingInline: theme.spacing(1, 2),
    userSelect: 'none',
    cursor: 'pointer',
    outline: 'none',
    '&[data-zebra]:not([data-focused]), &[data-drop]': {
      backgroundColor: theme.palette.action.hover,
    },
    '&[data-focused]:not([data-drop])': {
      outline: `2px solid ${theme.palette.primary.main}`,
      outlineOffset: -2,
    },
  },
  '& .file-name, & .file-detail': {
    ...theme.typography.body2,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '& .file-detail': {
    color: theme.palette.text.secondary,
    flexShrink: 0,
    textAlign: 'right',
  },
  '& .file-origin > span': {
    display: 'block',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  '& .file-source': {
    color: theme.palette.text.secondary,
    fontSize: 'min(0.875em, 14px)',
    lineHeight: '18px',
    // Ellipsize on the left to retain the direct parent. The isolated path
    // inside keeps its original segment order and separators.
    direction: 'rtl',
    textAlign: 'left',
  },
  // Two lines must still fit the fixed 32px compact row at larger text sizes.
  '& .file-origin[data-compact] .file-basename': {
    fontSize: 'min(1em, 13px)',
    lineHeight: '16px',
  },
  '& .file-origin[data-compact] .file-source': {
    fontSize: 'min(0.875em, 12px)',
    lineHeight: '14px',
  },
  '& .file-thumb': { display: 'flex', justifyContent: 'center', flexShrink: 0 },
  '& .file-select': {
    // Keep the full click target around the 15px mark, including in compact
    // rows. The native input retains focus and checkbox semantics.
    appearance: 'none',
    position: 'relative',
    flexShrink: 0,
    cursor: 'pointer',
    margin: 0,
    width: 38,
    height: 20,
    marginRight: theme.spacing(0.5),
    color: theme.palette.action.active,
    '&::before': {
      content: '""',
      position: 'absolute',
      inset: 0,
      margin: 'auto',
      width: 15,
      height: 15,
      boxSizing: 'border-box',
      border: '2px solid currentColor',
      borderRadius: 2,
    },
    '&:checked::before': {
      color: theme.palette.primary.main,
      backgroundColor: 'currentColor',
    },
    '&:checked::after': {
      content: '""',
      position: 'absolute',
      top: '50%',
      left: '50%',
      width: 5,
      height: 10,
      border: `solid ${theme.palette.primary.contrastText}`,
      borderWidth: '0 2px 2px 0',
      transform: 'translate(-50%, -60%) rotate(45deg)',
    },
    '&:hover': { color: theme.palette.primary.main },
    '@media (forced-colors: active)': {
      appearance: 'auto',
      '&::before, &::after': { display: 'none' },
    },
  },
  '& .grid-card': {
    position: 'absolute',
    inset: GRID_CELL_GAP / 2,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    cursor: 'pointer',
    userSelect: 'none',
    padding: theme.spacing(1),
    borderRadius: theme.shape.borderRadius,
    border: `1px solid ${theme.palette.divider}`,
    color: theme.palette.text.primary,
    backgroundColor: theme.palette.background.paper,
    '&[data-selected]': {
      borderColor: theme.palette.primary.main,
      backgroundColor: theme.palette.action.selected,
    },
    '&[data-drop]': {
      outline: `2px solid ${theme.palette.primary.main}`,
      outlineOffset: -2,
      backgroundColor: theme.palette.action.hover,
    },
    '&[data-dragging]': { opacity: 0.4 },
  },
  '& .grid-preview': {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: theme.spacing(0.5),
  },
  '& .grid-preview .file-select, & .grid-cell-more': {
    position: 'absolute',
    top: -6,
    width: 24,
    height: 24,
    margin: 0,
    backgroundColor: theme.palette.background.paper,
    opacity: 0,
    transition: 'opacity 120ms',
  },
  '& .grid-preview .file-select': {
    left: -6,
    borderRadius: theme.shape.borderRadius,
    '&:checked': { opacity: 1 },
  },
  '& .grid-cell-more': {
    right: -6,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    border: 0,
    borderRadius: '50%',
    padding: 0,
    color: theme.palette.action.active,
    '&:hover': { color: theme.palette.primary.main },
  },
  '& .file-select:focus-visible, & .grid-cell-more:focus-visible': {
    outline: `2px solid ${theme.palette.primary.main}`,
    outlineOffset: 1,
  },
  '& .grid-card:hover .grid-preview > :is(.file-select, button), & .grid-preview > :focus': {
    opacity: 1,
  },
  '& .grid-card .file-name, & .grid-card .file-detail': {
    width: '100%',
    textAlign: 'center',
  },
  '& .grid-card .file-detail': {
    ...theme.typography.caption,
    marginTop: 'auto',
  },
}));

export function FileSelectionBox({
  index,
  label,
  selected,
  onSelectRow,
}: {
  index: number;
  label: string;
  selected: boolean;
  onSelectRow: FileCellData['onSelectRow'];
}) {
  return (
    <input
      type="checkbox"
      className="file-select"
      data-file-index={index}
      aria-label={label}
      checked={selected}
      readOnly
      onClick={(event) => {
        event.stopPropagation();
        onSelectRow(index, {
          shift: event.shiftKey,
          toggle: event.ctrlKey || event.metaKey,
        });
      }}
    />
  );
}
