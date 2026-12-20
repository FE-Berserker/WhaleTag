import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SyntheticEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useDrop } from 'react-dnd';
import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  Menu,
  MenuItem,
  MenuList,
  Paper,
  Popper,
  Stack,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AlternateEmailIcon from '@mui/icons-material/AlternateEmail';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import ForumIcon from '@mui/icons-material/Forum';
import SendIcon from '@mui/icons-material/Send';

import type { WhaleLocation } from '../../shared/ipc-types';
import {
  SHARE_MESSAGE_MAX_LENGTH,
  canDeleteShareMessage,
  type ShareMessage,
  type ShareMessagesView,
} from '../../shared/share-messages';
import { useConfirmOptional } from '-/components/ConfirmDialogProvider';
import { errorMessage } from '-/services/errors';
import { ipcApi } from '-/services/ipc-api';
import { DND_TYPE_TAG, type TagDragItem } from '-/services/dnd';
import { isImeComposing } from './ime-guard';
import {
  BOARD_CARDS_SHOWN,
  BOARD_CARD_GAP,
  BOARD_ROW_UNIT,
  CARD_NOTES_SHOWN,
  FileGroup,
  MessageNote,
  MoreNotes,
  deleteFor,
  sheetGrid,
  useFileLookups,
} from './ShareMessageNotes';
import { SHARE_CHANGED_EVENT } from '../domain/share-network';
import {
  EMPTY_MESSAGE_TRAYS,
  completeMention,
  type FileMessageGroup,
  groupMessagesByFile,
  insertMention,
  mentionCandidates,
  mentionQueryAt,
  readMentions,
  splitMessages,
  isOwnMessage,
  type MentionQuery,
  userChipName,
} from '../domain/share-mentions';

/**
 * The share is read again this often while the panel is open: files written
 * under `.whale` raise no directory event (docs/22 §8).
 */
export const SHARE_MESSAGES_POLL_MS = 30_000;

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

type TabValue = 'unread' | 'read' | 'sent';

interface ErrorNote {
  /** A failed read clears away with the next good read; a failed change stays until the next change. */
  source: 'read' | 'write';
  message: string;
}

interface TrayNotesProps {
  messages: ShareMessage[];
  participants: ShareMessagesView['participants'];
  mine: (message: ShareMessage) => boolean;
  /** Whether this account may delete the message. */
  deletable: (message: ShareMessage) => boolean;
  onDelete: ((message: ShareMessage) => void) | undefined;
}

/** The notes about the one file in the properties tray, one under the other; the rest folded behind a line. */
function TrayNotes({ messages, participants, mine, deletable, onDelete }: TrayNotesProps) {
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
function MessageBoard({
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
  const confirm = useConfirmOptional();
  const compact = file !== undefined;
  const [view, setView] = useState<ShareMessagesView | null>(null);
  const [error, setError] = useState<ErrorNote | null>(null);
  const [tab, setTab] = useState<TabValue>('unread');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [choice, setChoice] = useState('');
  // The @-mention being typed, and the account highlighted in the list under the field.
  const [query, setQuery] = useState<MentionQuery | null>(null);
  const [active, setActive] = useState(0);
  // The `@` whose list an Escape closed: it stays closed while the caret is in that word.
  const dismissedAt = useRef<number | null>(null);
  const highlighted = useRef<HTMLLIElement | null>(null);
  // On somebody else's share the account may be changed: the chip reopens the chooser.
  const [rechoose, setRechoose] = useState(false);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const caretAfter = useRef<number | null>(null);

  // A change on the share makes every read that started before it obsolete;
  // no read starts while a change is on its way (it would see the old state).
  const mutation = useRef(0);
  const inFlight = useRef(0);
  /**
   * Set when the view must be read afresh once the changes on their way have
   * landed: a read came up meanwhile, or an answer was passed over.
   */
  const reread = useRef(false);
  /** The number of the last change started, so an older answer landing later is known. */
  const lastChange = useRef(0);
  /** The read of the moment, for `change` to read again with. */
  const readNow = useRef<(() => void) | null>(null);
  /**
   * Where the panel stands — its location and file — once mounted there, and
   * null in between: the answer of a change counts only for the place it was
   * made for, and for none once the panel is gone.
   */
  const standing = useRef<string | null>(null);
  const place = `${location.path}\u0000${file ?? ''}`;

  useEffect(() => {
    standing.current = place;
    reread.current = false;
    return () => {
      standing.current = null;
    };
  }, [place]);

  useEffect(() => {
    let cancelled = false;
    const request = { locationPath: location.path, ...(file ? { file } : {}) };
    const read = (): void => {
      if (inFlight.current > 0) {
        // It would see the state from before the change: `change` reads anew
        // once the last change on its way has landed.
        reread.current = true;
        return;
      }
      const seen = mutation.current;
      const current = (): boolean => !cancelled && seen === mutation.current;
      void ipcApi
        .getShareMessages(request)
        .then((next) => {
          if (!current()) {
            // A change began since this read set out, so what it brought is
            // the state from before it: read again for the state after the
            // change (its own answer is that only when it went through) — at
            // once, or once the change has landed while it still is on its way.
            if (!cancelled) read();
            return;
          }
          setView(next);
          setError((note) => (note?.source === 'read' ? null : note));
        })
        .catch((e) => {
          if (current()) setError({ source: 'read', message: errorMessage(e) });
        });
    };
    read();
    readNow.current = read;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') read();
    }, SHARE_MESSAGES_POLL_MS);
    window.addEventListener(SHARE_CHANGED_EVENT, read);
    return () => {
      cancelled = true;
      readNow.current = null;
      window.clearInterval(timer);
      window.removeEventListener(SHARE_CHANGED_EVENT, read);
    };
  }, [location.path, file]);

  // The caret goes where the inserted @name ends, once the field shows it.
  useEffect(() => {
    const caret = caretAfter.current;
    if (caret === null) return;
    caretAfter.current = null;
    inputRef.current?.setSelectionRange(caret, caret);
  }, [text]);

  // After the button's menu is closed by a pick, the field takes the focus.
  // Not in the click itself: the menu is still open then and pulls the focus
  // back into itself. Closing it hands the focus to its button, as Escape
  // does — and that is right for Escape, so the menu keeps that behaviour.
  const focusAfterMenu = useRef(false);
  useEffect(() => {
    if (anchor !== null || !focusAfterMenu.current) return;
    focusAfterMenu.current = false;
    inputRef.current?.focus();
  }, [anchor]);

  // The highlighted account stays in view when the list is walked with the keyboard.
  useEffect(() => {
    const el = highlighted.current;
    if (query !== null && el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [active, query]);

  /**
   * One change on the share; its answer replaces the view — unless a later
   * change was started meanwhile (that answer is the newer state) or the
   * panel moved on to another location or file. An answer passed over is
   * made up for by a read once the last change on its way has landed.
   */
  const change = useCallback(
    async (call: () => Promise<ShareMessagesView>): Promise<boolean> => {
      const mine = (lastChange.current += 1);
      const madeFor = place;
      mutation.current += 1;
      inFlight.current += 1;
      setBusy(true);
      setError(null);
      try {
        const next = await call();
        if (standing.current !== null && standing.current === madeFor && mine === lastChange.current) {
          setView(next);
        } else {
          reread.current = true;
        }
        return true;
      } catch (e) {
        if (standing.current === madeFor) {
          setError({ source: 'write', message: errorMessage(e) });
        }
        return false;
      } finally {
        inFlight.current -= 1;
        setBusy(inFlight.current > 0);
        // A read passed over while changes were on their way, or an answer
        // passed over: read the state afresh once the last one has landed.
        if (inFlight.current === 0 && reread.current) {
          reread.current = false;
          readNow.current?.();
        }
      }
    },
    [place]
  );

  const participants = useMemo(() => view?.participants ?? [], [view]);
  const identity = view?.identity ?? null;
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
  const { unread, read, sent } = useMemo(
    () => (view ? splitMessages(view) : EMPTY_MESSAGE_TRAYS),
    [view]
  );
  // What this account is shown, on any tab: a card counts the notes about
  // its file among these — sent ones included — not the ones meant for somebody else.
  const about = useMemo(
    () => (file: string | undefined): number =>
      unread.filter((m) => m.file === file).length +
      read.filter((m) => m.file === file).length +
      sent.filter((m) => m.file === file).length,
    [unread, read, sent]
  );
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
  const mine = useCallback(
    (message: ShareMessage): boolean => identity !== null && isOwnMessage(message, identity),
    [identity]
  );

  // A note sent from here shows up on the sent tab only: the tab opens for
  // it, so that the sender sees it land.
  const submit = useCallback(async () => {
    if (!canSend) return;
    const posted = await change(() =>
      file
        ? ipcApi.postShareMessage({ locationPath: location.path, text: body, mentions, file })
        : ipcApi.postShareMessage({ locationPath: location.path, text: body, mentions })
    );
    if (posted) {
      setText('');
      if (!compact) setTab('sent');
    }
  }, [canSend, change, file, compact, location.path, body, mentions]);

  const markRead = useCallback(
    (id: string): void => {
      void change(() => ipcApi.readShareMessages({ locationPath: location.path, ids: [id] }));
    },
    [change, location.path]
  );

  /** Whether this account may delete a message; the main process checks again. */
  const deletable = useCallback(
    (message: ShareMessage): boolean =>
      view !== null &&
      canDeleteShareMessage(message, {
        identity: view.identity,
        ownShare: view.identityLocked,
        canWrite: view.canWrite,
      }),
    [view]
  );

  /** Asks first: the note goes for everybody on the share, for good. */
  const remove = useCallback(
    (message: ShareMessage): void => {
      void (async () => {
        const yes = await confirm({
          title: t('msgDelete'),
          message: t('msgDeleteConfirm'),
          confirmLabel: t('delete'),
          danger: true,
        });
        if (!yes) return;
        await change(() =>
          ipcApi.deleteShareMessage({
            locationPath: location.path,
            id: message.id,
            ...(file ? { file } : {}),
          })
        );
      })();
    },
    [change, confirm, file, location.path, t]
  );

  const choose = useCallback(async () => {
    if (choice === '') return;
    const chosen = await change(() =>
      ipcApi.setShareMessageIdentity({ locationPath: location.path, name: choice })
    );
    if (chosen) setRechoose(false);
  }, [choice, change, location.path]);

  const openChooser = (): void => {
    setChoice(identity ?? '');
    setRechoose(true);
  };

  /**
   * Puts a picked account at the caret — from the button's menu, or a chip
   * dropped here. The list of the @ being typed is over, as it is after a
   * keystroke: it was open for a text the insertion has moved, and completing
   * it would slice the new text at the old place.
   */
  const pick = useCallback((name: string): void => {
    if (anchor !== null) focusAfterMenu.current = true;
    else inputRef.current?.focus();
    setAnchor(null);
    dismissedAt.current = null;
    setQuery(null);
    setActive(0);
    const { text: next, caret } = insertMention(text, name, inputRef.current?.selectionStart ?? text.length);
    caretAfter.current = caret;
    setText(next);
  }, [text, anchor]);

  /** Who is offered for the mention being typed. */
  const candidates = useMemo(
    () => (query === null ? [] : mentionCandidates(query, participants, identity)),
    [query, participants, identity]
  );

  /** Looks for the mention being typed at the caret; the list of accounts follows it. */
  const follow = useCallback((value: string, caret: number): void => {
    const found = mentionQueryAt(value, caret);
    if (found === null) {
      dismissedAt.current = null;
      setQuery(null);
      return;
    }
    setActive(0);
    if (dismissedAt.current === found.at) return;
    setQuery(found);
  }, []);

  /** Puts the chosen account where the mention is being typed. */
  const complete = (name: string): void => {
    if (query === null) return;
    const { text: next, caret } = completeMention(text, query, name);
    const limit = Math.min(next.length, SHARE_MESSAGE_MAX_LENGTH);
    caretAfter.current = Math.min(caret, limit);
    setText(next.slice(0, limit));
    setQuery(null);
    inputRef.current?.focus();
  };

  const listOpen = query !== null && candidates.length > 0;
  // The list may shrink under the highlighted account — a change on the share
  // read while it is open — so the highlight is held inside it.
  const highlightedIndex = Math.min(active, candidates.length - 1);

  const onTabChange = (_event: SyntheticEvent, next: TabValue): void => setTab(next);

  // A share user's chip dragged here from the tag groups (docs/22 §8): the
  // panel says whose turn it is to be written to, and lets go into the field.
  // react-dnd keeps the spec it is given: without the dependencies the panel
  // would answer with the view of its first render, which is none.
  const canWriteMessages = view !== null && view.canWrite && identity !== null;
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
  const dropHint =
    chipOver && chipName !== null ? (
      <Box
        data-testid="share-message-drop-hint"
        aria-hidden
        sx={{
          position: 'absolute',
          inset: 0,
          zIndex: 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          bgcolor: 'rgba(25, 118, 210, 0.12)',
          border: '2px dashed',
          borderColor: 'primary.main',
          borderRadius: 1,
          pointerEvents: 'none',
        }}
      >
        <Paper sx={{ px: 2, py: 1 }}>
          <Typography color="primary" variant="subtitle2">
            {t('dropToMessage', { name: chipName })}
          </Typography>
        </Paper>
      </Box>
    ) : null;

  const composer =
    view && view.canWrite && identity !== null ? (
      <Stack spacing={0.5}>
        <TextField
          inputRef={inputRef}
          multiline
          fullWidth
          minRows={2}
          maxRows={6}
          size={compact ? 'small' : 'medium'}
          value={text}
          onChange={(e) => {
            const value = e.target.value.slice(0, SHARE_MESSAGE_MAX_LENGTH);
            setText(value);
            follow(value, e.target.selectionStart ?? value.length);
          }}
          onSelect={() => {
            // TextField hands this to its root, not to the field: the field is
            // asked itself.
            const field = inputRef.current;
            if (field !== null) follow(field.value, field.selectionStart ?? 0);
          }}
          onBlur={() => setQuery(null)}
          onKeyDown={(e) => {
            // The tray sits inside the list's keyboard container: keep its shortcuts away.
            e.stopPropagation();
            if (isImeComposing(e)) return;
            // The list of accounts under the field takes the keys while it is open.
            if (listOpen) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((highlightedIndex + 1) % candidates.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((highlightedIndex - 1 + candidates.length) % candidates.length);
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                dismissedAt.current = query.at;
                setQuery(null);
                return;
              }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                complete(candidates[highlightedIndex].name);
                return;
              }
            }
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void submit();
            }
          }}
          placeholder={t('msgPlaceholder')}
          disabled={busy}
          slotProps={{ htmlInput: { 'data-testid': 'share-message-input' } }}
        />
        <Stack
          direction="row"
          spacing={1}
          sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}
        >
          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', minWidth: 0 }}>
            <Tooltip title={t('msgMentionButton')}>
              <span>
                <IconButton
                  size="small"
                  aria-label={t('msgMentionButton')}
                  disabled={addressable.length === 0}
                  onClick={(e) => setAnchor(e.currentTarget)}
                  data-testid="share-message-mention"
                >
                  <AlternateEmailIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            {unknown.length > 0 ? (
              <Typography variant="caption" color="error" component="span">
                {t('msgUnknownMention', { names: unknown.join(', ') })}
              </Typography>
            ) : !addressed ? (
              <Typography variant="caption" color="text.secondary" component="span">
                {t('msgNeedMention')}
              </Typography>
            ) : (
              <Typography variant="caption" color="text.secondary" component="span">
                {body.length}/{SHARE_MESSAGE_MAX_LENGTH}
              </Typography>
            )}
          </Stack>
          <Button
            variant="contained"
            size="small"
            endIcon={<SendIcon />}
            disabled={!canSend}
            onClick={() => void submit()}
            data-testid="share-message-send"
          >
            {t('msgSend')}
          </Button>
        </Stack>
      </Stack>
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
      <Tabs
        value={tab}
        onChange={onTabChange}
        sx={{ borderBottom: 1, borderColor: 'divider' }}
        data-testid="share-message-tabs"
      >
        <Tab
          value="unread"
          label={
            <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}>
              {t('msgTabUnread')}
              {unread.length > 0 ? (
                <Chip size="small" label={unread.length} sx={{ height: 18, fontSize: 11 }} />
              ) : null}
            </Box>
          }
        />
        <Tab value="read" label={t('msgTabRead')} />
        <Tab value="sent" label={t('msgTabSent')} />
      </Tabs>
    ) : null;

  const panel = (
    <Stack spacing={compact ? 1.5 : 2}>
      {error ? <Alert severity="error">{t('msgError', { message: error.message })}</Alert> : null}

      {view && (identity === null || rechoose) ? (
        <Stack spacing={1}>
          <Typography variant="body2" color="text.secondary">
            {t('msgChooseHint')}
          </Typography>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <TextField
              select
              size="small"
              label={t('msgChooseLabel')}
              value={choice}
              onChange={(e) => setChoice(e.target.value)}
              sx={{ minWidth: 160 }}
              data-testid="share-message-identity"
            >
              {participants
                .filter((p) => p.role !== 'owner')
                .map((p) => (
                  <MenuItem key={p.name} value={p.name}>
                    {p.name}
                  </MenuItem>
                ))}
            </TextField>
            <Button
              variant="contained"
              size="small"
              disabled={choice === '' || busy}
              onClick={() => void choose()}
            >
              {t('msgChooseConfirm')}
            </Button>
            {identity !== null ? (
              <Button size="small" onClick={() => setRechoose(false)}>
                {t('cancel')}
              </Button>
            ) : null}
          </Stack>
        </Stack>
      ) : null}

      {composer}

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
            view?.identityLocked ? (
              <Chip
                size="small"
                variant="outlined"
                label={t('msgPostingAs', { name: identity })}
                data-testid="share-message-identity-chip"
              />
            ) : (
              <Tooltip title={t('msgChangeIdentity')}>
                <Chip
                  size="small"
                  variant="outlined"
                  label={t('msgPostingAs', { name: identity })}
                  onClick={openChooser}
                  onDelete={openChooser}
                  deleteIcon={<EditOutlinedIcon style={{ fontSize: 16 }} />}
                  data-testid="share-message-identity-chip"
                />
              </Tooltip>
            )
          ) : null}
        </Stack>
        {panel}
      </Stack>
      {dropHint}
    </Paper>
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
