import { useState } from 'react';
import { Box, Paper } from '@mui/material';

import type { ShareMessage, ShareMessagesView } from '../../../shared/share-messages';
import {
  CARD_NOTES_SHOWN,
  MessageNote,
  MoreNotes,
  deleteFor,
  sheetGrid,
} from '../ShareMessageNotes';

interface TrayNotesProps {
  messages: ShareMessage[];
  participants: ShareMessagesView['participants'];
  mine: (message: ShareMessage) => boolean;
  /** Whether this account may delete the message. */
  deletable: (message: ShareMessage) => boolean;
  onDelete: ((message: ShareMessage) => void) | undefined;
}

/** The notes about the one file in the properties tray, one under the other; the rest folded behind a line. */
export function TrayNotes({ messages, participants, mine, deletable, onDelete }: TrayNotesProps) {
  const [open, setOpen] = useState(false);
  const shown = open ? messages : messages.slice(0, CARD_NOTES_SHOWN);
  return (
    <Paper variant="outlined" sx={{ p: 1.5 }} data-testid="share-message-notes">
      <Box sx={{ ...sheetGrid, flexDirection: 'column' }}>
        {shown.map((message) => (
          <MessageNote
            key={message.id}
            message={message}
            participants={participants}
            mine={mine(message)}
            onMarkRead={undefined}
            onDelete={deleteFor(message, deletable, onDelete)}
            fill
          />
        ))}
      </Box>
      <MoreNotes
        hidden={messages.length - shown.length}
        open={open}
        onToggle={() => setOpen((was) => !was)}
      />
    </Paper>
  );
}
