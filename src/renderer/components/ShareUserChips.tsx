import { Box, Tooltip } from '@mui/material';
import { useDrag } from 'react-dnd';

import { DND_TYPE_TAG, type TagDragItem } from '-/services/dnd';
import { userChipOf } from '../domain/share-mentions';
import { QUICK_CHIP_SX } from './QuickTagChips';

/**
 * One account of the share, as a chip under the tag groups (docs/22 §8). It
 * drags the plain tag `@name`: onto a file it tags the file with the account,
 * onto the message board it is written to the account as a mention. It has
 * no click action, like the smart tags on the row above it.
 */
export function ShareUserChip({ name, hint }: { name: string; hint?: string }) {
  const [{ isDragging }, dragRef] = useDrag<TagDragItem, unknown, { isDragging: boolean }>(
    () => ({
      type: DND_TYPE_TAG,
      item: { tag: userChipOf(name), mention: name },
      collect: (monitor) => ({ isDragging: monitor.isDragging() }),
    }),
    [name]
  );
  const body = (
    <Box
      ref={dragRef}
      data-testid="share-user-chip"
      sx={{ ...QUICK_CHIP_SX, color: 'primary.main', opacity: isDragging ? 0.4 : 1 }}
    >
      {userChipOf(name)}
    </Box>
  );
  return hint ? <Tooltip title={hint}>{body}</Tooltip> : body;
}
