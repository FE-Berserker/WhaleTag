import { useDrop, type ConnectDropTarget } from 'react-dnd';

import type { ShareMessagesView } from '../../../shared/share-messages';
import { DND_TYPE_TAG, type TagDragItem } from '-/services/dnd';
import { userChipName } from '../../domain/share-mentions';

interface ChipDropOptions {
  canWriteMessages: boolean;
  participants: ShareMessagesView['participants'];
  /** Puts a picked account at the caret. */
  pick: (name: string) => void;
}

  // A share user's chip dragged here from the tag groups (docs/22 §8): the
  // panel says whose turn it is to be written to, and lets go into the field.
  // react-dnd keeps the spec it is given: without the dependencies the panel
  // would answer with the view of its first render, which is none.
export function useChipDrop({
  canWriteMessages,
  participants,
  pick,
}: ChipDropOptions): [{ chipOver: boolean; chipName: string | null }, ConnectDropTarget] {
  const [{ chipOver, chipName }, dropRef] = useDrop<
    TagDragItem,
    unknown,
    { chipOver: boolean; chipName: string | null }
  >(
    () => ({
      accept: DND_TYPE_TAG,
      canDrop: (item) => canWriteMessages && userChipName(item, participants) !== null,
      drop: (item) => {
        const name = userChipName(item, participants);
        if (name !== null) pick(name);
      },
      collect: (monitor) => ({
        chipOver: monitor.isOver() && monitor.canDrop(),
        chipName: userChipName(monitor.getItem(), participants),
      }),
    }),
    [canWriteMessages, participants, pick]
  );
  return [{ chipOver, chipName }, dropRef];
}
