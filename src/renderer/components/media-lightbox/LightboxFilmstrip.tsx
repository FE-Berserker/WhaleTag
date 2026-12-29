import { thumbKey } from '-/services/thumb-key';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, IconButton } from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';

import type { DirEntry } from '../../../shared/ipc-types';
import { isVideoFile } from '../../../shared/whale-meta';

import { filmstripPage, filmstripWindow } from './filmstrip-window';

export interface LightboxFilmstripProps {
  playlist: DirEntry[];
  currentIndex: number;
  /**
   * Same thumbnail map GalleryView / the list rows use: entries by
   * `${path}|${modified}`. A cell without a cached thumb falls back to a
   * file-type glyph so the strip still gives a visual cue for every entry.
   */
  thumbCache?: Map<string, string>;
  onSelect: (index: number) => void;
}

/**
 * P2-4 subcomponent: horizontal filmstrip rendered at the bottom of the
 * lightbox. Each cell is a fixed-size thumbnail (48px) with a name label;
 * the current cell is highlighted with a primary outline so the user
 * always sees where they are in the playlist. The strip auto-scrolls
 * horizontally to keep the current item in view — implemented with
 * `scrollIntoView({ inline: 'center' })` on the active cell.
 *
 * We don't pull in the heavyweight `ThumbIcon` here (it owns an
 * IntersectionObserver + queue, overkill for a strip that's already
 * visible). For each cell we just look up the parent `thumbCache` by
 * `${path}|${modified}` (same key ThumbIcon uses) and render the data URL
 * as an `<img>`. If absent, fall back to a file-type icon so the strip
 * still gives a visual cue for every entry.
 */
export default function LightboxFilmstrip({
  playlist,
  currentIndex,
  thumbCache,
  onSelect,
}: LightboxFilmstripProps) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const cellRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const { t } = useTranslation();
  const [startOverride, setStartOverride] = useState<number | null>(null);
  const automaticWindow = filmstripWindow(playlist.length, currentIndex);
  const { start, end } =
    startOverride === null
      ? automaticWindow
      : filmstripPage(playlist.length, startOverride);
  const pageSize = Math.max(1, end - start);
  const visibleEntries = playlist.slice(start, end);

  // A manual page only browses the strip. Choosing a cell (or keyboard
  // navigation) returns the bounded window to the active item.
  useEffect(() => {
    setStartOverride(null);
  }, [currentIndex, playlist]);

  // Auto-scroll the active cell into view on index change. `inline: 'center'`
  // keeps the current item visually centered rather than hugging an edge,
  // which feels better when navigating via ←/→.
  useEffect(() => {
    const el = cellRefs.current[currentIndex];
    if (el)
      el.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
        inline: 'center',
      });
  }, [currentIndex, start]);

  return (
    <Box
      ref={stripRef}
      sx={{
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        height: 88,
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        padding: '8px 16px',
        overflowX: 'auto',
        overflowY: 'hidden',
        // Match the top bar's gradient for visual symmetry.
        background:
          'linear-gradient(to top, rgba(0,0,0,0.7) 0%, rgba(0,0,0,0.3) 70%, transparent 100%)',
        zIndex: 1,
        // Hide scrollbar visually but keep wheel-scroll accessible. The
        // MUI styled scrollbar would clash with the dark background.
        '&::-webkit-scrollbar': { height: 4 },
        '&::-webkit-scrollbar-thumb': {
          backgroundColor: 'rgba(255,255,255,0.3)',
          borderRadius: 2,
        },
      }}
    >
      <IconButton
        size="small"
        aria-label={t('previous')}
        title={t('previous')}
        data-testid="filmstrip-previous-window"
        disabled={start === 0}
        onClick={() =>
          setStartOverride(
            filmstripPage(playlist.length, start - pageSize).start
          )
        }
        sx={{
          flex: '0 0 auto',
          position: 'sticky',
          left: 0,
          zIndex: 2,
          width: 32,
          height: 48,
          color: 'common.white',
          background: 'rgba(0,0,0,0.55)',
        }}
      >
        <ChevronLeftIcon />
      </IconButton>
      {visibleEntries.map((entry, offset) => {
        const i = start + offset;
        const cacheKey = thumbKey(entry);
        const thumb = thumbCache?.get(cacheKey);
        const active = i === currentIndex;
        return (
          <Box
            key={entry.path}
            component="button"
            ref={(el: HTMLButtonElement | null) => {
              cellRefs.current[i] = el;
            }}
            type="button"
            onClick={() => {
              setStartOverride(null);
              onSelect(i);
            }}
            title={entry.name}
            sx={{
              flex: '0 0 auto',
              width: 48,
              height: 48,
              padding: 0,
              border: 'none',
              borderRadius: 0.5,
              cursor: 'pointer',
              background: 'rgba(255,255,255,0.06)',
              overflow: 'hidden',
              position: 'relative',
              // Active cell stands out with a 2px primary outline; hover
              // gives a subtler highlight so the user can preview click
              // targets before committing.
              outline: active ? '2px solid' : '2px solid transparent',
              outlineColor: active ? 'primary.main' : 'transparent',
              outlineOffset: 2,
              transition: 'outline-color 0.1s',
              '&:hover': { background: 'rgba(255,255,255,0.12)' },
            }}
          >
            {thumb ? (
              <img
                src={thumb}
                alt={entry.name}
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  display: 'block',
                }}
              />
            ) : (
              <Box
                sx={{
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'common.white',
                  fontSize: 18,
                  opacity: 0.7,
                }}
              >
                {isVideoFile(entry.name) ? '▶' : '🖼'}
              </Box>
            )}
          </Box>
        );
      })}
      <IconButton
        size="small"
        aria-label={t('next')}
        title={t('next')}
        data-testid="filmstrip-next-window"
        disabled={end >= playlist.length}
        onClick={() =>
          setStartOverride(
            filmstripPage(playlist.length, start + pageSize).start
          )
        }
        sx={{
          flex: '0 0 auto',
          position: 'sticky',
          right: 0,
          zIndex: 2,
          width: 32,
          height: 48,
          color: 'common.white',
          background: 'rgba(0,0,0,0.55)',
        }}
      >
        <ChevronRightIcon />
      </IconButton>
    </Box>
  );
}
