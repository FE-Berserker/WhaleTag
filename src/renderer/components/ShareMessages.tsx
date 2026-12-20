import { useMemo, useState, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Box, Menu, MenuItem, Paper, Stack, Typography } from '@mui/material';
import ForumIcon from '@mui/icons-material/Forum';

import type { WhaleLocation } from '../../shared/ipc-types';
import { groupMessagesByFile, readMentions } from '../domain/share-mentions';
import { ChipDropHint } from './share-messages/ChipDropHint';
import { Composer } from './share-messages/Composer';
import { IdentityChip } from './share-messages/IdentityChip';
import { IdentityChooser } from './share-messages/IdentityChooser';
import { MentionList } from './share-messages/MentionList';
import { MessageBoard } from './share-messages/MessageBoard';
import { MessageTabs, type TabValue } from './share-messages/MessageTabs';
import { TrayNotes } from './share-messages/TrayNotes';
import { useChipDrop } from './share-messages/useChipDrop';
import { useMentionComposer } from './share-messages/useMentionComposer';
import { useShareMessageActions } from './share-messages/useShareMessageActions';
import { useShareMessagesView } from './share-messages/useShareMessagesView';

export { SHARE_MESSAGES_POLL_MS } from './share-messages/useShareMessagesView';

export interface ShareMessagesProps {
  /** The location that takes part in the share. */
  location: WhaleLocation;
  /** Narrow the panel to one file (its absolute path): the properties tray. */
  file?: string | undefined;
  /** The root folder of the share, to find the file a message is about. */
  shareRoot?: string | undefined;
  /** Show a file's folder in the list view of the workbench (a message's file). */
  onShowInList?: ((absolutePath: string) => void) | undefined;
}

/**
 * Messages of a shared folder (docs/22 §8): a composer whose @names address
 * the other accounts, and below it — on the workbench — the three tabs,
 * unread, read and sent, each a board of cards. A card is a file with the
 * sticky notes about it together: the first ones shown and the rest folded
 * behind a line, a long one folded to its first lines; messages about no
 * file get a card of their own, and the board lays out twenty cards at a
 * time. Opened on somebody else's share, the panel first asks which
 * account this WhaleTag posts as. With `file` set (the properties tray) it
 * shows every message about that one file, as notes on one card, instead
 * of the tabs. A note sent from here lands on the sent tab only — the
 * sender's own notes are on no other —, which opens for it so that the
 * sender sees it land.
 * A note this account may delete — its own, or anybody's where this computer
 * shares the folder — has a button for it in its corner, which asks first.
 */
export default function ShareMessages({
  location,
  file,
  shareRoot,
  onShowInList,
}: ShareMessagesProps) {
  const { t } = useTranslation();
  const compact = file !== undefined;
  const [tab, setTab] = useState<TabValue>('unread');
  const [choice, setChoice] = useState('');
  // On somebody else's share the account may be changed: the chip reopens the chooser.
  const [rechoose, setRechoose] = useState(false);
  const {
    view,
    error,
    setError,
    busy,
    change,
    participants,
    identity,
    unread,
    read,
    sent,
    about,
    mine,
    deletable,
    canWriteMessages,
  } = useShareMessagesView({ location, file });
  const mention = useMentionComposer({ participants, identity });
  const {
    text,
    setText,
    inputRef,
    anchor,
    setAnchor,
    query,
    pick,
    listOpen,
    candidates,
    highlightedIndex,
    highlighted,
    complete,
  } = mention;
  const { mentions, unknown } = useMemo(() => readMentions(text, participants), [text, participants]);
  const body = text.trim();
  // A message reaches somebody: at least one @name that is not the sender's own.
  const addressed = mentions.some(
    (name) => identity === null || name.toLowerCase() !== identity.toLowerCase()
  );
  const canSend =
    view?.canWrite === true &&
    identity !== null &&
    body !== '' &&
    addressed &&
    unknown.length === 0 &&
    !busy;
  const addressable = participants.filter(
    (p) => identity === null || p.name.toLowerCase() !== identity.toLowerCase()
  );
  const { submit, markRead, remove, choose } = useShareMessageActions({
    location,
    file,
    compact,
    change,
    canSend,
    body,
    mentions,
    choice,
    setText,
    setTab,
    setRechoose,
  });
  const listed = useMemo(
    () =>
      compact
        ? (view?.messages ?? [])
        : tab === 'unread'
          ? unread
          : tab === 'read'
            ? read
            : sent,
    [compact, view, tab, unread, read, sent]
  );
  const groups = useMemo(() => (compact ? [] : groupMessagesByFile(listed)), [compact, listed]);

  const openChooser = (): void => {
    setChoice(identity ?? '');
    setRechoose(true);
  };

  const onTabChange = (_event: SyntheticEvent, next: TabValue): void => setTab(next);
  const [{ chipOver, chipName }, dropRef] = useChipDrop({ canWriteMessages, participants, pick });
  const dropHint =
    chipOver && chipName !== null ? (
      <ChipDropHint chipName={chipName} />
    ) : null;

  const composer =
    view && view.canWrite && identity !== null ? (
      <Composer
        composer={mention}
        compact={compact}
        busy={busy}
        canSend={canSend}
        addressed={addressed}
        addressable={addressable}
        unknown={unknown}
        body={body}
        submit={submit}
      />
    ) : null;

  // The board under the tabs: one card per file, each with its notes. In the
  // tray every message is about the one file, so the notes lie on a single
  // card — mounted anew for each file, so that one opened up for a file
  // does not stay so for the next.
  const board = (
    <>
      {view && listed.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ pt: 1 }}>
          {compact
            ? t('msgFileEmpty')
            : tab === 'unread'
              ? t('msgUnreadEmpty')
              : tab === 'read'
                ? t('msgReadEmpty')
                : t('msgSentEmpty')}
        </Typography>
      ) : null}
      {compact && listed.length > 0 ? (
        <TrayNotes
          key={file}
          messages={listed}
          participants={participants}
          mine={mine}
          deletable={deletable}
          onDelete={remove}
        />
      ) : null}
      {!compact && view && groups.length > 0 ? (
        <MessageBoard
          key={tab}
          groups={groups}
          view={view}
          mine={mine}
          about={about}
          shareRoot={shareRoot}
          onShowInList={onShowInList}
          onMarkRead={tab === 'unread' ? markRead : undefined}
          deletable={deletable}
          onDelete={remove}
          onError={(message) => setError({ source: 'write', message })}
        />
      ) : null}
    </>
  );

  const tabs =
    !compact && view && identity !== null ? (
      <MessageTabs tab={tab} onTabChange={onTabChange} unread={unread} />
    ) : null;

  const panel = (
    <Stack spacing={compact ? 1.5 : 2}>
      {error ? <Alert severity="error">{t('msgError', { message: error.message })}</Alert> : null}

      {view && (identity === null || rechoose) ? (
        <IdentityChooser
          participants={participants}
          choice={choice}
          setChoice={setChoice}
          busy={busy}
          choose={choose}
          identity={identity}
          setRechoose={setRechoose}
        />
      ) : null}

      {composer}

      <MentionList
        listOpen={listOpen}
        inputRef={inputRef}
        query={query}
        candidates={candidates}
        highlightedIndex={highlightedIndex}
        highlighted={highlighted}
        complete={complete}
      />

      {view && !view.canWrite && identity !== null ? (
        <Typography variant="body2" color="text.secondary">
          {t('msgReadOnly')}
        </Typography>
      ) : null}

      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {addressable.map((p) => (
          <MenuItem key={p.name} onClick={() => pick(p.name)}>
            {p.name}
          </MenuItem>
        ))}
      </Menu>

      {view && !compact ? tabs : null}
      {view ? board : null}
    </Stack>
  );

  if (compact) {
    return (
      <Box ref={dropRef} data-testid="share-messages" sx={{ position: 'relative' }}>
        {panel}
        {dropHint}
      </Box>
    );
  }
  return (
    <Paper
      ref={dropRef}
      variant="outlined"
      sx={{ p: 2.5, position: 'relative' }}
      data-testid="share-messages"
    >
      <Stack spacing={2}>
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <ForumIcon color="primary" />
          <Typography variant="subtitle1" component="h2">
            {t('msgTitle')}
          </Typography>
          {identity !== null ? (
        <IdentityChip
          identity={identity}
          identityLocked={view?.identityLocked}
          openChooser={openChooser}
        />
          ) : null}
        </Stack>
        {panel}
      </Stack>
      {dropHint}
    </Paper>
  );
}
