import { Box, Button, CircularProgress, Typography } from '@mui/material';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import { useTranslation } from 'react-i18next';
import type { RefObject } from 'react';
import type { ExtensionManifest } from '../../../shared/extension-types';

export interface ExtensionFrameProps {
  iframeRef: RefObject<HTMLIFrameElement>;
  /** Bumped to remount the iframe (retry after a failed boot). */
  retryKey: number;
  manifest: ExtensionManifest;
  title: string;
  ready: boolean;
  loadFailed: boolean;
  /** Remounts the iframe for a fresh boot. */
  onRetry: () => void;
}

/**
 * The sandboxed extension iframe inside its drop-guard wrapper, with the
 * boot overlay (spinner, or a retry-able failure).
 */
export default function ExtensionFrame({
  iframeRef,
  retryKey,
  manifest,
  title,
  ready,
  loadFailed,
  onRetry,
}: ExtensionFrameProps) {
  const { t } = useTranslation();

  return (
    <Box
      sx={{ flex: 1, minHeight: 0, position: 'relative' }}
      // Wrapper-level drop guard: drops that land on the gap between the
      // toolbar and the iframe (or any pixel the iframe doesn't paint
      // over) would otherwise show Chromium's "no-drop" cursor and, worse,
      // fall through to the browser's default file-open navigation.
      // preventDefault on dragover+drop makes the wrapper a valid drop
      // target; the actual drop logic lives inside the extension's own
      // overlay (drawio-editor/app.tsx / excalidraw-editor/app.tsx) which
      // is positioned with `inset: 0` over the iframe.
      onDragOver={(e) => {
        e.preventDefault();
      }}
      onDrop={(e) => {
        e.preventDefault();
      }}
    >
      <iframe
        key={retryKey}
        ref={iframeRef}
        title={title}
        src={`whale-extension://${manifest.id}/${manifest.entryPoint}`}
        // Fullscreen plumbing. The legacy `allowFullScreen` boolean attribute
        // is intentionally NOT set: modern Chromium (89+) considers
        // Permissions-Policy `allow="fullscreen"` authoritative and prints
        // a dev warning when both are present (`Allow attribute will take
        // precedence over 'allowfullscreen'`). The `allow` token alone is
        // what unlocks image-viewer's F-key programmatic fullscreen call.
        // Note: `allow-fullscreen` is NOT a valid sandbox token (the HTML
        // sandbox grammar only lists the
        // allow-{downloads,forms,modals,orientation-lock,pointer-lock,
        // popups,popups-to-escape-sandbox,presentation,same-origin,
        // scripts,top-navigation,…} tokens). Including it makes Chromium
        // log `Error while parsing the 'sandbox' attribute: 'allow-fullscreen'
        // is an invalid sandbox flag.` and silently drop the whole
        // sandbox attribute — which would break scripts + same-origin
        // for every extension. Sandbox must stay clean.
        allow="fullscreen"
        sandbox="allow-same-origin allow-scripts allow-modals allow-downloads"
        style={{
          width: '100%',
          height: '100%',
          border: 'none',
        }}
      />
      {/* Boot-state overlay: spinner while the extension loads; retry-able
          failure when it never posts `ready` (crash / CSP block / protocol
          error). Removed once ready so it never intercepts interaction. */}
      {!ready ? (
        <Box
          sx={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 1.5,
            bgcolor: 'background.default',
          }}
        >
          {loadFailed ? (
            <>
              <ErrorOutlineIcon color="error" />
              <Typography variant="body2" color="text.secondary">
                {t('extLoadFailed')}
              </Typography>
              <Button
                size="small"
                variant="outlined"
                onClick={onRetry}
              >
                {t('extRetry')}
              </Button>
            </>
          ) : (
            <CircularProgress size={28} />
          )}
        </Box>
      ) : null}
    </Box>
  );
}
