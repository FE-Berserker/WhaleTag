import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, MenuItem, MenuList, Paper, Popper } from '@mui/material';
import AlternateEmailIcon from '@mui/icons-material/AlternateEmail';

import type { ShareParticipant } from '../../../shared/share-messages';
import type { MentionQuery } from '../../domain/share-mentions';

interface MentionListProps {
  /** Whether the list of accounts is open under the field. */
  listOpen: boolean;
  /** The field the list is put under. */
  inputRef: RefObject<HTMLInputElement | HTMLTextAreaElement>;
  /** The @-mention being typed. */
  query: MentionQuery | null;
  /** Who is offered for it. */
  candidates: ShareParticipant[];
  /** The account highlighted in the list, held inside it while the list shrinks. */
  highlightedIndex: number;
  highlighted: RefObject<HTMLLIElement>;
  /** Puts the chosen account where the mention is being typed. */
  complete: (name: string) => void;
}

/**
 * The list of the accounts offered for the @ being typed, put under the field
 * as a portal.
 */
export function MentionList({
  listOpen,
  inputRef,
  query,
  candidates,
  highlightedIndex,
  highlighted,
  complete,
}: MentionListProps) {
  const { t } = useTranslation();
  return (
    <Popper
      open={listOpen}
      anchorEl={inputRef.current}
      placement="bottom-start"
      modifiers={[{ name: 'offset', options: { offset: [0, 4] } }]}
      sx={{ zIndex: (theme) => theme.zIndex.modal }}
      data-testid="share-message-mentions"
      // The list is a portal, yet React still bubbles its mouse events up the
      // component tree — to the file list, which focuses itself on mouse down
      // and so would blur the field and close this list before the click.
      onMouseDown={(e) => e.stopPropagation()}
    >
      {listOpen && query !== null ? (
        <Paper
          variant="outlined"
          sx={{ py: 0.5, minWidth: 200, maxHeight: 280, overflowY: 'auto' }}
        >
          <MenuList role="listbox" aria-label={t('msgMentionList')} autoFocus={false} disableListWrap>
            {candidates.map((p, i) => (
              <MenuItem
                key={p.name}
                 ref={i === highlightedIndex ? highlighted : undefined}
                 role="option"
                 aria-selected={i === highlightedIndex}
                 selected={i === highlightedIndex}
                // The field keeps its caret: the click completes the mention.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => complete(p.name)}
                data-testid="share-message-candidate"
              >
                <AlternateEmailIcon fontSize="small" sx={{ mr: 1, opacity: 0.7 }} />
                <NameHit name={p.name} typed={query.typed} />
              </MenuItem>
            ))}
          </MenuList>
        </Paper>
      ) : null}
    </Popper>
  );
}

/** An account's name with the part that was typed behind the `@` set in bold. */
function NameHit({ name, typed }: { name: string; typed: string }) {
  const at = typed === '' ? 0 : name.toLowerCase().indexOf(typed.toLowerCase());
  if (at < 0 || typed === '') return <>{name}</>;
  return (
    <>
      {name.slice(0, at)}
      <Box component="span" sx={{ fontWeight: 700 }}>
        {name.slice(at, at + typed.length)}
      </Box>
      {name.slice(at + typed.length)}
    </>
  );
}
