import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Button,
  Chip,
  IconButton,
  Paper,
  Skeleton,
  Stack,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import BrokenImageOutlinedIcon from '@mui/icons-material/BrokenImageOutlined';
import CheckIcon from '@mui/icons-material/Check';
import DeleteOutlinedIcon from '@mui/icons-material/DeleteOutlined';
import ListAltIcon from '@mui/icons-material/ListAlt';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import StickyNote2OutlinedIcon from '@mui/icons-material/StickyNote2Outlined';

import type { DirEntry } from '../../shared/ipc-types';
import type { ShareMessage, ShareMessagesView } from '../../shared/share-messages';
import { isThumbnailable } from '../../shared/whale-meta';
import { errorMessage } from '-/services/errors';
import { parentDir } from '-/services/path-util';
import { formatSize } from '-/services/format';
import { ipcApi } from '-/services/ipc-api';
import { listFolder, peekFolder } from '-/services/share-listing-cache';
import ThumbIcon from './ThumbIcon';
import { fileInsideShare, splitMessageText } from '../domain/share-mentions';

export type FileLookup =
  | { state: 'loading' }
  | { state: 'found'; entry: DirEntry; folder: string }
  | { state: 'missing' }
  | { state: 'error'; message: string };

interface NoteSheet {
  sheet: string;
  /** The folded-over corner. */
  flap: string;
  ink: string;
  faint: string;
  /** The strip holding the sheet on the card. */
  tape: string;
}

/** The folded-over corner's sides, in pixels. */
const FOLD = 14;

/** Sticky-note paper: a warm sheet in light mode, a dim one on a dark theme. */
const noteSheet = (mode: string): NoteSheet =>
  mode === 'dark'
    ? {
        sheet: '#5d5321',
        flap: '#786d33',
        ink: '#f6efc9',
        faint: 'rgba(246, 239, 201, 0.85)',
        tape: 'rgba(255, 255, 255, 0.14)',
      }
    : {
        sheet: '#fff1a8',
        flap: '#e3d587',
        ink: '#3b3200',
        faint: 'rgba(59, 50, 0, 0.78)',
        tape: 'rgba(255, 255, 255, 0.45)',
      };

/**
 * A sheet of paper, its bottom right corner folded over. The paper is painted
 * in three pieces that leave that corner out, and the flap covers the upper
 * half of the cut: the lower half shows whatever lies under the sheet, be it
 * the card in a light theme or the page in a dark one.
 */
const sheetStyle = (sheet: NoteSheet) => ({
  position: 'relative',
  pt: 2,
  pb: 1.5,
  px: 1.5,
  color: sheet.ink,
  borderRadius: '2px',
  background: [
    `linear-gradient(135deg, ${sheet.flap} 50%, transparent 50.5%)`,
    `linear-gradient(${sheet.sheet}, ${sheet.sheet})`,
    `linear-gradient(${sheet.sheet}, ${sheet.sheet})`,
  ].join(','),
  backgroundSize: `${FOLD}px ${FOLD}px, ${FOLD}px calc(100% - ${FOLD}px), calc(100% - ${FOLD}px) 100%`,
  backgroundPosition: 'right bottom, right top, left top',
  backgroundRepeat: 'no-repeat',
  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.22)',
});

/**
 * Where the sheets of one card lie: side by side while they fit, then on the
 * next row. A sheet is as wide as its share of the row up to a sheet's size,
 * so one short note does not become a strip across the card.
 */
export const sheetGrid = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  gap: 2,
  pt: 0.5,
} as const;

/** A sheet's share of the row of sheets. */
const sheetPlace = { flex: '1 1 220px', maxWidth: 320 } as const;

/** Notes on a card before the rest are folded away behind a line. */
export const CARD_NOTES_SHOWN = 4;
/** Lines of a note before the rest of its text is folded away. */
export const NOTE_LINES_SHOWN = 6;
/** Cards laid out on the board at a time; the rest wait behind "show more". */
export const BOARD_CARDS_SHOWN = 20;
/**
 * The board is cut into rows this tall, and a card takes as many of them as
 * its content is tall. A short card thus leaves only a sliver of a row under
 * it, where the next card is laid — a row is not as tall as its tallest card,
 * and the board has no blank bands under short cards.
 */
export const BOARD_ROW_UNIT = 2;
/** Space between two cards of the board: the grid's gap, which every card counts in. */
export const BOARD_CARD_GAP = 16;
/** A card's padding, top and bottom. */
export const CARD_PAD = 12;

/** Rows of the board taken by a card whose content is `contentHeight` tall. */
export function rowsForCard(contentHeight: number): number {
  const height = contentHeight + 2 * CARD_PAD;
  return Math.max(1, Math.ceil((height + BOARD_CARD_GAP) / (BOARD_ROW_UNIT + BOARD_CARD_GAP)));
}

/** A small line of text on a sheet, in the sheet's ink. */
const noteButton = { color: 'inherit', '&:hover': { bgcolor: 'rgba(0, 0, 0, 0.07)' } } as const;

export interface MessageNoteProps {
  message: ShareMessage;
  participants: ShareMessagesView['participants'];
  mine: boolean;
  /** Offered on the unread tab of the workbench; nowhere else. */
  onMarkRead: ((id: string) => void) | undefined;
  /** Offered where this account may delete the message; a small button in the sheet's corner. */
  onDelete?: (() => void) | undefined;
  /** Stacked under the others at the full width of the place, as in the properties tray. */
  fill?: boolean;
}

/** The note's delete button where this account may delete it; nothing otherwise. */
export function deleteFor(
  message: ShareMessage,
  deletable: (message: ShareMessage) => boolean,
  onDelete: ((message: ShareMessage) => void) | undefined
): (() => void) | undefined {
  return onDelete && deletable(message) ? () => void onDelete(message) : undefined;
}

/**
 * One message on a sheet of sticky paper: who wrote it, when, what, and who
 * it names, and — where this account may — a button to delete it in the top
 * corner. A text longer than a few lines is folded to them, with a line to
 * read the rest — a message may be as long as 2000 characters.
 */
export function MessageNote({
  message,
  participants,
  mine,
  onMarkRead,
  onDelete,
  fill = false,
}: MessageNoteProps) {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const sheet = noteSheet(theme.palette.mode);
  const observer = useRef<ResizeObserver | null>(null);
  const [open, setOpen] = useState(false);
  const [over, setOver] = useState(false);
  // Whether the text runs past its clamp, measured where it lies — by a
  // callback ref, which follows the element through its changes of size and
  // state. An opened note is not measured: its last finding is kept, so that
  // it can be closed again.
  const textRef = useCallback(
    (el: HTMLDivElement | null) => {
      observer.current?.disconnect();
      observer.current = null;
      if (el === null || open) return;
      const measure = (): void => setOver(el.scrollHeight > el.clientHeight + 1);
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const watching = new ResizeObserver(measure);
      watching.observe(el);
      observer.current = watching;
    },
    [open]
  );
  useEffect(() => () => observer.current?.disconnect(), []);
  return (
    <Box
      data-testid="share-message-item"
      sx={{
        ...(fill ? { flex: '0 0 auto', maxWidth: 'none' } : sheetPlace),
        ...sheetStyle(sheet),
      }}
    >
      <Box
        aria-hidden
        sx={{
          position: 'absolute',
          top: -7,
          left: '50%',
          width: 52,
          height: 14,
          ml: '-26px',
          bgcolor: sheet.tape,
          transform: 'rotate(-2deg)',
          boxShadow: '0 1px 1px rgba(0, 0, 0, 0.08)',
        }}
      />
      <Stack
        direction="row"
        spacing={0.75}
        sx={{ alignItems: 'baseline', flexWrap: 'wrap', pr: onDelete ? 2.5 : 0 }}
      >
        <Typography variant="caption" component="span" sx={{ fontWeight: 700 }}>
          {mine ? t('msgMe') : message.author}
        </Typography>
        <Typography
          variant="caption"
          component="span"
          sx={{ color: sheet.faint }}
          title={message.createdAt}
        >
         {new Date(message.createdAt).toLocaleString(i18n.language)}
       </Typography>
     </Stack>
      {onDelete ? (
        <Tooltip title={t('msgDelete')}>
          <IconButton
            size="small"
            aria-label={t('msgDelete')}
            data-testid="share-message-delete"
            onClick={onDelete}
            sx={{
              position: 'absolute',
              top: 2,
              right: 2,
              p: 0.25,
              color: 'inherit',
              opacity: 0.45,
              '&:hover': { opacity: 1, bgcolor: 'rgba(0, 0, 0, 0.08)' },
              '& .MuiSvgIcon-root': { fontSize: 16 },
            }}
          >
             <DeleteOutlinedIcon />
          </IconButton>
        </Tooltip>
      ) : null}
      <Typography
        ref={textRef}
        component="div"
        variant="body2"
        data-testid="share-message-text"
        data-clamped={open ? undefined : true}
        sx={{
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          mt: 0.25,
          ...(open
            ? null
            : {
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: NOTE_LINES_SHOWN,
                overflow: 'hidden',
              }),
        }}
      >
        {splitMessageText(message.text, participants).map((segment, i) =>
          segment.mention === null ? (
            <span key={i}>{segment.text}</span>
          ) : (
            <Chip
              key={i}
              component="span"
              size="small"
              color="primary"
              label={segment.text}
              sx={{ height: 20, fontSize: 12, verticalAlign: 'text-bottom' }}
            />
          )
        )}
      </Typography>
      {over || onMarkRead ? (
        <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', ml: -1, mt: 0.5 }}>
          {over ? (
            <Button
              size="small"
              onClick={() => setOpen((was) => !was)}
              data-testid="share-message-toggle"
              sx={noteButton}
            >
              {open ? t('msgNoteCollapse') : t('msgNoteExpand')}
            </Button>
          ) : null}
          {onMarkRead ? (
            <Button
              size="small"
              startIcon={<CheckIcon />}
              onClick={() => onMarkRead(message.id)}
              data-testid="share-message-read"
              sx={noteButton}
            >
              {t('msgMarkRead')}
            </Button>
          ) : null}
        </Stack>
      ) : null}
    </Box>
  );
}

export interface MoreNotesProps {
  /** How many notes are folded away. */
  hidden: number;
  open: boolean;
  onToggle: () => void;
}

/** The line under a card's notes when more are folded away: how many, and to show them. */
export function MoreNotes({ hidden, open, onToggle }: MoreNotesProps) {
  const { t } = useTranslation();
  if (!open && hidden === 0) return null;
  return (
    <Button
      size="small"
      onClick={onToggle}
      data-testid="share-message-more-notes"
      sx={{ ...noteButton, alignSelf: 'flex-start', ml: -1, mt: 0.5 }}
    >
      {open ? t('msgNoteCollapse') : t('msgMoreNotes', { count: hidden })}
    </Button>
  );
}

export interface FileGroupProps {
  /** The file the messages are about, relative to the share; undefined for messages about none. */
  file: string | undefined;
  messages: ShareMessage[];
  participants: ShareMessagesView['participants'];
  mine: (message: ShareMessage) => boolean;
  /** Every message of the share about this file, on whichever tab it is listed. */
  about: number;
  lookup: FileLookup;
  thumbCache: Map<string, string>;
  shareRoot: string | undefined;
  onShowInList: ((absolutePath: string) => void) | undefined;
  onMarkRead: ((id: string) => void) | undefined;
  /** Whether this account may delete the message. */
  deletable: (message: ShareMessage) => boolean;
  onDelete: ((message: ShareMessage) => void) | undefined;
  /** A failed open lands in the panel's error line. */
  onError: (message: string) => void;
}

const iconBox = {
  width: 40,
  height: 40,
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
} as const;

/**
 * How many rows of the board this card takes: as many as its content is
 * tall. Measured after every layout of the card — before the browser paints
 * — and again whenever the content changes size on its own (a note opened,
 * a thumbnail arrived, the column narrowed), so that a card does not hang
 * over the card below it for longer than a frame.
 */
function useCardRows(): [RefObject<HTMLDivElement>, number] {
  const contentRef = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState(() => rowsForCard(0));
  const measure = useCallback((): void => {
    const el = contentRef.current;
    if (el !== null) setRows(rowsForCard(el.getBoundingClientRect().height));
  }, []);
  useLayoutEffect(measure);
  useEffect(() => {
    const el = contentRef.current;
    if (el === null || typeof ResizeObserver === 'undefined') return undefined;
    const watching = new ResizeObserver(measure);
    watching.observe(el);
    return () => watching.disconnect();
  }, [measure]);
  return [contentRef, rows];
}

/**
 * A card of the board: the file and the sticky notes about it together, as
 * many as there are messages about it — the first ones shown, the rest
 * folded behind a line, so that a file with dozens of messages does not
 * become a column across the board. The file is looked up in its folder
 * first, so one that was moved or deleted is said so here instead of
 * opening nothing. Messages about no file get a card of their own. A card
 * is laid over as many rows of the board as it is tall, so that cards pack
 * without blank bands under the short ones.
 */
export function FileGroup({
  file,
  messages,
  participants,
  mine,
  about,
  lookup,
  thumbCache,
  shareRoot,
  onShowInList,
  onMarkRead,
  deletable,
  onDelete,
  onError,
}: FileGroupProps) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [contentRef, rows] = useCardRows();
  const shown = open ? messages : messages.slice(0, CARD_NOTES_SHOWN);
  const name = file === undefined ? '' : file.slice(file.lastIndexOf('\\') + 1);
  let icon: ReactNode;
  let detail: ReactNode = null;
  let folder: string | null = null;
  if (file === undefined) {
    icon = <StickyNote2OutlinedIcon color="action" />;
  } else if (lookup.state === 'loading') {
    icon = <Skeleton variant="rounded" width={40} height={40} />;
  } else if (lookup.state === 'missing') {
    icon = <BrokenImageOutlinedIcon color="disabled" />;
    detail = t('msgFileMissing');
  } else if (lookup.state === 'error') {
    icon = <BrokenImageOutlinedIcon color="error" />;
    detail = t('msgError', { message: lookup.message });
  } else {
    const { entry } = lookup;
    folder = lookup.folder;
    icon = (
      <ThumbIcon
        entry={entry}
        thumbCache={thumbCache}
        size={isThumbnailable(entry.name) ? 56 : 40}
        rounded={4}
        objectFit="contain"
      />
    );
    const size = entry.isDirectory || entry.size === 0 ? null : formatSize(entry.size);
    detail = [size, `${t('msgFileModified')} ${new Date(entry.modified).toLocaleString(i18n.language)}`]
      .filter(Boolean)
      .join(' · ');
  }
  // The path is what the message file says: it is acted on (opened, shown in
  // the list) only when it stays inside the shared folder.
  const absolute = file !== undefined && shareRoot !== undefined ? fileInsideShare(shareRoot, file) : null;

  return (
    <Box data-testid="share-message-group" sx={{ gridRowEnd: `span ${rows}`, minWidth: 0 }}>
      <Paper variant="outlined" sx={{ p: `${CARD_PAD}px`, height: '100%' }}>
        <Box ref={contentRef} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
          <Stack direction="row" spacing={1.25} sx={{ alignItems: 'flex-start', minWidth: 0 }}>
            <Box sx={iconBox}>{icon}</Box>
            <Stack spacing={0.25} sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="subtitle2" component="h3" noWrap title={name}>
                {file === undefined ? t('msgNoFileGroup') : name}
              </Typography>
              {detail === null ? null : (
                <Typography
                  variant="caption"
                  component="div"
                  noWrap
                  color={lookup.state === 'error' ? 'error' : 'text.secondary'}
                >
                  {detail}
                </Typography>
              )}
              {folder !== null ? (
                <Typography
                  variant="caption"
                  color="text.secondary"
                  component="div"
                  noWrap
                  title={folder}
                >
                  {t('msgFileFolder')}: {folder}
                </Typography>
              ) : null}
              {file !== undefined ? (
                <Typography variant="caption" color="text.secondary" component="div">
                  {t('msgFileMessages', { count: about })}
                </Typography>
              ) : null}
            </Stack>
            {lookup.state === 'found' && absolute !== null ? (
              <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
                <Tooltip title={t('open')}>
                  <IconButton
                    size="small"
                    aria-label={t('open')}
                    data-testid="share-message-open"
                    onClick={() => ipcApi.openNative(absolute).catch((e) => onError(errorMessage(e)))}
                  >
                    <OpenInNewIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                {onShowInList ? (
                  <Tooltip title={t('msgShowInList')}>
                    <IconButton
                      size="small"
                      aria-label={t('msgShowInList')}
                      data-testid="share-message-show"
                      onClick={() => onShowInList(absolute)}
                    >
                      <ListAltIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                ) : null}
              </Stack>
            ) : null}
          </Stack>
          <Box sx={sheetGrid}>
            {shown.map((message) => (
              <MessageNote
                key={message.id}
                message={message}
                participants={participants}
                mine={mine(message)}
                onMarkRead={onMarkRead}
                onDelete={deleteFor(message, deletable, onDelete)}
              />
            ))}
          </Box>
          <MoreNotes
            hidden={messages.length - shown.length}
            open={open}
            onToggle={() => setOpen((was) => !was)}
          />
        </Box>
      </Paper>
    </Box>
  );
}

/** What a lookup tells its card; two with the same word tell it the same thing. */
const fingerprint = (lookup: FileLookup | undefined): string => {
  if (lookup === undefined || lookup.state === 'loading') return 'loading';
  if (lookup.state === 'missing') return 'missing';
  if (lookup.state === 'error') return `error|${lookup.message}`;
  const { entry } = lookup;
  return `found|${entry.path}|${entry.modified}|${entry.size}|${entry.isDirectory}`;
};

const NO_LOOKUPS: ReadonlyMap<string, FileLookup> = new Map();

/** A file's place in the listing of its folder. */
function inListing(entries: DirEntry[], absolute: string, folder: string): FileLookup {
  const entry = entries.find((e) => e.path.toLowerCase() === absolute.toLowerCase());
  return entry ? { state: 'found', entry, folder } : { state: 'missing' };
}

/**
 * The files the listed messages are about, each looked up in the listing
 * of its folder, so a card can show the file's name, size and date, and say
 * when it is gone.
 *
 * The listings are held (`share-listing-cache.ts`): a folder is read once,
 * all of them at once, and again only when the board comes across them after
 * `revision` changed with a listing older than a moment — the cards keep
 * what they show meanwhile. A card laid out since the last read, or a board
 * mounted again, shows its file off the held listing at once instead of a
 * placeholder. Nothing is asked for without `shareRoot`.
 *
 * A file stored with a path that leaves the share is not looked up at all:
 * it counts as missing, and its card offers nothing to open.
 */
export function useFileLookups(
  shareRoot: string | undefined,
  relatives: readonly string[],
  /** Changes whenever the share was read again. */
  revision: unknown
): ReadonlyMap<string, FileLookup> {
  const key = relatives.join('\n');
  // Files are known under their share: another share starts with nothing known.
  const [settled, setSettled] = useState<{
    root: string | undefined;
    files: ReadonlyMap<string, FileLookup>;
  }>({ root: undefined, files: NO_LOOKUPS });
  const known = settled.root === shareRoot ? settled.files : NO_LOOKUPS;
  const lookups = useMemo(() => {
    if (shareRoot === undefined || key === '') return known;
    let filled: Map<string, FileLookup> | null = null;
    for (const relative of key.split('\n')) {
      if (known.has(relative)) continue;
      const absolute = fileInsideShare(shareRoot, relative);
      if (absolute === null) continue;
      const folder = parentDir(absolute);
      const entries = peekFolder(folder);
      if (entries === undefined) continue;
      filled ??= new Map(known);
      filled.set(relative, inListing(entries, absolute, folder));
    }
    return filled ?? known;
  }, [known, shareRoot, key]);

  useEffect(() => {
    if (shareRoot === undefined || key === '') return undefined;
    let cancelled = false;
    const folders = new Map<string, [string, string][]>();
    const outside: [string, FileLookup][] = [];
    for (const relative of key.split('\n')) {
      const absolute = fileInsideShare(shareRoot, relative);
      if (absolute === null) {
        outside.push([relative, { state: 'missing' }]);
        continue;
      }
      const folder = parentDir(absolute);
      const group = folders.get(folder);
      if (group === undefined) folders.set(folder, [[relative, absolute]]);
      else group.push([relative, absolute]);
    }
    // A card is drawn again only when its file's lookup says something new.
    const settle = (found: [string, FileLookup][]): void => {
      if (cancelled) return;
      setSettled((prev) => {
        const base = prev.root === shareRoot ? prev.files : NO_LOOKUPS;
        let next: Map<string, FileLookup> | null = null;
        for (const [relative, lookup] of found) {
          if (fingerprint(base.get(relative)) === fingerprint(lookup)) continue;
          next ??= new Map(base);
          next.set(relative, lookup);
        }
        return { root: shareRoot, files: next ?? base };
      });
    };
    settle(outside);
    // Every folder at once; each settles its files when its listing is in.
    void Promise.all(
      [...folders].map(async ([folder, group]) => {
        const found: [string, FileLookup][] = [];
        try {
          const entries = await listFolder(folder);
          for (const [relative, absolute] of group) {
            found.push([relative, inListing(entries, absolute, folder)]);
          }
        } catch (e) {
          for (const [relative] of group) {
            found.push([relative, { state: 'error', message: errorMessage(e) }]);
          }
        }
        settle(found);
      })
    );
    return () => {
      cancelled = true;
    };
  }, [shareRoot, key, revision]);
  return lookups;
}
