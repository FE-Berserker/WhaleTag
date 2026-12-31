import { GlobalStyles } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';

/**
 * Publishes the "Show me" coach-spotlight colours as CSS variables for
 * `hooks/useCoachHighlight` (which injects only a plain `<style>` and cannot
 * read the MUI theme): ring + glow around the cut-out, the dimming outside
 * it (heavier in dark mode) and the callout card. Mounted once in
 * MainLayout; renders nothing visible.
 */
export function CoachHighlightStyles() {
  const theme = useTheme();
  return (
    <GlobalStyles
      styles={{
        ':root': {
          '--whale-coach-ring': theme.palette.primary.main,
          '--whale-coach-on-ring': theme.palette.primary.contrastText,
          '--whale-coach-glow': alpha(theme.palette.primary.main, 0.22),
          '--whale-coach-overlay':
            theme.palette.mode === 'dark' ? 'rgba(0, 0, 0, 0.72)' : 'rgba(15, 23, 42, 0.56)',
          '--whale-coach-paper': theme.palette.background.paper,
          '--whale-coach-text': theme.palette.text.primary,
          '--whale-coach-muted': theme.palette.text.secondary,
          '--whale-coach-border': theme.palette.divider,
        },
      }}
    />
  );
}
