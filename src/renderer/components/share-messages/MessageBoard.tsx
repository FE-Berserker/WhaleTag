import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Button } from '@mui/material';

import type { ShareMessage, ShareMessagesView } from '../../../shared/share-messages';
import type { FileMessageGroup } from '../../domain/share-mentions';
import {
  BOARD_CARDS_SHOWN,
  BOARD_CARD_GAP,
  BOARD_ROW_UNIT,
  FileGroup,
  useFileLookups,
} from '../ShareMessageNotes';

/**
 * The thumbnails of the cards, held for as long as the app runs: a file's
 * thumbnail does not change, and a board mounted again — the other tab, the
 * view left and come back to — shows them at once.
 */
const thumbCache = new Map<string, string>();

interface MessageBoardProps {
  groups: FileMessageGroup[];
  view: ShareMessagesView;
  mine: (message: ShareMessage) => boolean;
  /** How many of the notes this account is shown are about a file. */
  about: (file: string | undefined) => number;
  shareRoot: string | undefined;
  onShowInList: ((absolutePath: string) => void) | undefined;
  onMarkRead: ((id: string) => void) | undefined;
  deletable: (message: ShareMessage) => boolean;
  onDelete: ((message: ShareMessage) => void) | undefined;
  /** A failed open lands in the panel's error line. */
  onError: (message: string) => void;
}

/**
 * The cards of a tab, as many as are laid out at a time; the rest wait
 * behind a line that lays out the next lot, so that a share with hundreds
 * of files is not drawn at once. Only the files of the cards laid out are
 * looked for. The cards pack by height: the grid is cut into rows a couple
 * of pixels tall and each card takes as many as it is tall, so that the
 * cards under a short one begin right below it instead of below the tallest
 * card of its row. Mounted anew per tab, so that a board opened up on one
 * tab does not carry over to the other.
 */
export function MessageBoard({
  groups,
  view,
  mine,
  about,
  shareRoot,
  onShowInList,
  onMarkRead,
  deletable,
  onDelete,
  onError,
}: MessageBoardProps) {
  const { t } = useTranslation();
  const [cardLimit, setCardLimit] = useState(BOARD_CARDS_SHOWN);
  const shown = useMemo(() => groups.slice(0, cardLimit), [groups, cardLimit]);
  const rest = groups.length - shown.length;
  const lookups = useFileLookups(
    shareRoot,
    useMemo(() => shown.flatMap((g) => (g.file === undefined ? [] : [g.file])), [shown]),
    // Read again whenever the share is: a listing held longer than a moment
    // is read afresh behind the cards.
    view
  );
  return (
    <>
      <Box
        sx={{
          display: 'grid',
          gridAutoRows: `${BOARD_ROW_UNIT}px`,
          gap: `${BOARD_CARD_GAP}px`,
          // As many columns as fit, shared out among the cards there
          // are, so that a few cards fill the board instead of lining up
          // on its left.
          gridTemplateColumns: {
            xs: 'minmax(0, 1fr)',
            sm: 'repeat(auto-fit, minmax(340px, 1fr))',
          },
          pt: 0.5,
        }}
        data-testid="share-message-groups"
      >
        {shown.map((group) => (
          <FileGroup
            key={group.file ?? ''}
            file={group.file}
            messages={group.messages}
            participants={view.participants}
            mine={mine}
            about={about(group.file)}
            lookup={
              group.file === undefined
                ? { state: 'missing' }
                : (lookups.get(group.file) ?? { state: 'loading' })
            }
            thumbCache={thumbCache}
            shareRoot={shareRoot}
            onShowInList={onShowInList}
            onMarkRead={onMarkRead}
            deletable={deletable}
            onDelete={onDelete}
            onError={onError}
          />
        ))}
      </Box>
      {rest > 0 ? (
        <Button
          variant="outlined"
          size="small"
          onClick={() => setCardLimit((count) => count + BOARD_CARDS_SHOWN)}
          data-testid="share-message-more-cards"
          sx={{ alignSelf: 'center' }}
        >
          {t('msgMoreCards', { count: rest })}
        </Button>
      ) : null}
    </>
  );
}
