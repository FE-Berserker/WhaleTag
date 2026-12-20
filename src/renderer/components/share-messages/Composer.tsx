import { useTranslation } from 'react-i18next';
import { Button, IconButton, Stack, TextField, Tooltip, Typography } from '@mui/material';
import AlternateEmailIcon from '@mui/icons-material/AlternateEmail';
import SendIcon from '@mui/icons-material/Send';

import { SHARE_MESSAGE_MAX_LENGTH, type ShareParticipant } from '../../../shared/share-messages';
import { isImeComposing } from '../ime-guard';
import type { useMentionComposer } from './useMentionComposer';

interface ComposerProps {
  /** The field with its @ list: what `useMentionComposer` holds. */
  composer: ReturnType<typeof useMentionComposer>;
  compact: boolean;
  /** A change is on its way: the field is off until it has landed. */
  busy: boolean;
  canSend: boolean;
  /** Whether a message reaches somebody: at least one @name that is not the sender's own. */
  addressed: boolean;
  /** The accounts a message may be sent to from here. */
  addressable: ShareParticipant[];
  /** The @names of the draft that are nobody on the share. */
  unknown: string[];
  /** The text without its ends, as it is sent. */
  body: string;
  /** Posts the message; the field is cleared once it has landed. */
  submit: () => Promise<void>;
}

/** The field a note is written in, with the button that offers the accounts and the one that sends. */
export function Composer({
  composer,
  compact,
  busy,
  canSend,
  addressed,
  addressable,
  unknown,
  body,
  submit,
}: ComposerProps) {
  const { t } = useTranslation();
  const {
    text,
    setText,
    inputRef,
    follow,
    dismissedAt,
    setQuery,
    listOpen,
    candidates,
    highlightedIndex,
    setActive,
    query,
    complete,
    setAnchor,
  } = composer;
  return (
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
          if (listOpen && query !== null) {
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
  );
}
