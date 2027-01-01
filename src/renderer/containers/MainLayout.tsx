import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Box,
  Button,
  Divider,
  IconButton,
  Tab,
  Tabs,
  Tooltip,
  useMediaQuery,
} from '@mui/material';
import CreateNewFolderIcon from '@mui/icons-material/CreateNewFolder';
import LanIcon from '@mui/icons-material/Lan';

import { useCurrentLocationContext } from '-/hooks/CurrentLocationContextProvider';
import { useDirectoryUI } from '-/hooks/DirectoryContentContextProvider';
import { addLocation } from '-/reducers/locations';
import Sidebar, { SidebarActionsBar } from '-/components/Sidebar';
import DirectoryTree from '-/components/DirectoryTree';
import FileToolbar from '-/components/FileToolbar';
import TitleBar from '-/components/TitleBar';
import MetadataRetryBar from '-/components/MetadataRetryBar';
import FileList from '-/components/FileList';
import WelcomePanel from '-/components/WelcomePanel';
import TipsBanner from '-/components/TipsBanner';
import GettingStartedStrip from '-/components/GettingStartedStrip';
import { CoachHighlightStyles } from '-/components/CoachHighlightStyles';
import AddLocationDialog from '-/components/AddLocationDialog';
import AddNetworkLocationDialog from '-/components/AddNetworkLocationDialog';
import ErrorBoundary from '-/components/ErrorBoundary';
import ExtensionTabBar from '-/components/ExtensionTabBar';
import { PeriodTagDialogProvider } from '-/components/PeriodTagDialog';
import { SettingsDialogProvider } from '-/components/SettingsDialogProvider';
import McpApprovalDialog from '-/components/McpApprovalDialog';
import FirstRunDialog from '-/components/FirstRunDialog';
import { useResolvedThemeMode } from '-/theme/useResolvedThemeMode';
import {
  useExtensionContext,
  useExtensionHasActiveView,
} from '-/hooks/ExtensionContextProvider';
import { RootState } from '-/reducers';

function loadExtensionViewPanel() {
  return import('-/components/ExtensionViewPanel');
}

/**
 * The extension editor stage: tab bar + lazy panel. Split from MainLayout so
 * MainLayout only subscribes to `hasActiveView` (a boolean) and isn't
 * re-rendered — along with FileList/Sidebar/DirectoryTree — on every tab
 * switch or content update.
 */
function ExtensionStage({ theme }: { theme: 'light' | 'dark' }) {
  const { t } = useTranslation();
  const { tabs, activeTabId, activateTab, closeTab, showFileBrowser } =
    useExtensionContext();
  const [extensionAttempt, setExtensionAttempt] = useState(0);
  const extensionFailedRef = useRef(false);
  // A rejected React.lazy stays rejected forever. Keep the same lazy component
  // during normal tab switches (iframe keepalive), recreating it only on retry.
  const ExtensionViewPanel = useMemo(
    () => lazy(loadExtensionViewPanel),
    // The attempt counter intentionally recreates a rejected React.lazy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [extensionAttempt]
  );
  const retryExtension = useCallback(() => {
    extensionFailedRef.current = false;
    setExtensionAttempt((attempt) => attempt + 1);
  }, []);
  useEffect(() => {
    // Switching between still-open tabs must not remount every healthy iframe
    // after a descendant render error. Leaving a failed editor for the
    // directory rearms it automatically.
    if (!activeTabId && extensionFailedRef.current) retryExtension();
  }, [activeTabId, retryExtension]);

  if (tabs.length === 0) return null;

  return (
    <>
      <ExtensionTabBar
        tabs={tabs}
        activeTabId={activeTabId}
        onShowFiles={showFileBrowser}
        onActivate={activateTab}
        onClose={(id) => void closeTab(id)}
      />
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          display: activeTabId ? 'flex' : 'none',
          flexDirection: 'column',
          bgcolor: 'background.default',
        }}
      >
        <ErrorBoundary
          resetKey={extensionAttempt}
          onError={() => {
            extensionFailedRef.current = true;
          }}
          fallback={
            <Alert
              severity="error"
              action={
                <Button color="inherit" size="small" onClick={retryExtension}>
                  {t('retry')}
                </Button>
              }
            >
              {t('errorOccurred')}
            </Alert>
          }
        >
          <Suspense fallback={null}>
            <ExtensionViewPanel theme={theme} />
          </Suspense>
        </ErrorBoundary>
      </Box>
    </>
  );
}

/**
 * Top-level layout: sidebar (locations) + main area (toolbar + file list, or a
 * welcome prompt when no location exists). Owns the "add location" dialog
 * and (via SettingsDialogProvider) the settings dialog.
 *
 * Rendered inside the provider stack in Root.tsx.
 */
export default function MainLayout() {
  const dispatch = useDispatch();
  const { currentLocation } = useCurrentLocationContext();
  // Feeds only the view-specific tips of the banner (board / calendar / graph).
  const { viewMode } = useDirectoryUI();
  const hasActiveView = useExtensionHasActiveView();
  const themeMode = useSelector((s: RootState) => s.settings.themeMode);
  // ExtensionViewPanel (and the extension iframe it hosts) only understand a
  // concrete 'light' | 'dark' — resolve 'system' before handing it down.
  const resolvedThemeMode = useResolvedThemeMode(themeMode);
  const [addOpen, setAddOpen] = useState(false);
  // "Add network location" (a folder another computer shares); see docs/22.
  const [addNetworkOpen, setAddNetworkOpen] = useState(false);
  const { t } = useTranslation();
  // Narrow viewport: collapse the Sidebar (locations) + DirectoryTree into one
  // tabbed panel so the left side takes a single column (~240px) instead of
  // two (~500px), giving the workspace room. Each renders "embedded" (no own
  // header — the tab bar below replaces it).
  const narrow = useMediaQuery('(max-width: 1400px)');
  const [leftTab, setLeftTab] = useState<'locations' | 'tree'>(
    currentLocation ? 'tree' : 'locations'
  );
  // If the location is deselected while the tree tab is active, fall back to
  // locations (the tree tab is also disabled then).
  const activeTab: 'locations' | 'tree' =
    leftTab === 'tree' && !currentLocation ? 'locations' : leftTab;

  const handleAdd = (name: string, path: string, readOnly: boolean) => {
    dispatch(addLocation(name, path, readOnly));
    setAddOpen(false);
  };

  const handleAddNetwork = (name: string, path: string) => {
    // Windows enforces the real right of the account; the location is not
    // flagged read-only here.
    dispatch(addLocation(name, path, false));
    setAddNetworkOpen(false);
  };

  return (
    <PeriodTagDialogProvider>
    {/* SettingsDialogProvider owns the `<SettingsDialog>` mount so any
        context menu (Sidebar / EntryContextMenu / KanbanEntryMenu /
        CalendarEntryMenu) can deep-link to a section via
        `useSettingsDialog().openDialog({ section })`. Sidebar's gear
        icon now goes through this hook too. */}
      <SettingsDialogProvider>
        {/* Colour for the "Show me" coach pulses (hooks/useCoachHighlight). */}
        <CoachHighlightStyles />
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            height: '100vh',
            overflow: 'hidden',
          }}
        >
          <TitleBar />
          <MetadataRetryBar />
          <Box
            sx={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              overflow: 'hidden',
            }}
          >
            {narrow ? (
              <Box
                sx={{
                  width: 240,
                  flexShrink: 0,
                  borderRight: 1,
                  borderColor: 'divider',
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                {/* Tab bar: Locations / Folders + an add-location glyph (the
                    Sidebar's own add button is hidden in embedded mode). */}
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    borderBottom: 1,
                    borderColor: 'divider',
                    flexShrink: 0,
                    pr: 0.5,
                  }}
                >
                  <Tabs
                    value={activeTab}
                    onChange={(_e, v: 'locations' | 'tree') => setLeftTab(v)}
                    variant="fullWidth"
                    sx={{ minHeight: 40, flex: 1 }}
                  >
                    <Tab
                      value="locations"
                      label={t('locations')}
                      sx={{ minHeight: 40, textTransform: 'none' }}
                    />
                    <Tab
                      value="tree"
                      label={t('folders')}
                      disabled={!currentLocation}
                      sx={{ minHeight: 40, textTransform: 'none' }}
                    />
                  </Tabs>
                  <Tooltip title={t('addLocation')}>
                    <IconButton size="small" onClick={() => setAddOpen(true)}>
                      <CreateNewFolderIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title={t('addNetworkLocation')}>
                    <IconButton size="small" onClick={() => setAddNetworkOpen(true)}>
                      <LanIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Box>
                {/* Both mounted, one shown via display — preserves the tree's
                    scroll / expand state across tab switches (unmounting the
                    DirectoryTree would reset it). Absolute fill avoids flex
                    sizing quirks between the two embedded components. */}
                <Box
                  sx={{
                    flex: 1,
                    minHeight: 0,
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  <Box
                    sx={{
                      position: 'absolute',
                      inset: 0,
                      display: activeTab === 'locations' ? 'flex' : 'none',
                    }}
                  >
                    <Sidebar
                      embedded
                      onAddLocation={() => setAddOpen(true)}
                      onAddNetworkLocation={() => setAddNetworkOpen(true)}
                    />
                  </Box>
                  <Box
                    sx={{
                      position: 'absolute',
                      inset: 0,
                      display: activeTab === 'tree' ? 'flex' : 'none',
                    }}
                  >
                    {currentLocation ? <DirectoryTree embedded visible={activeTab === 'tree'} /> : null}
                  </Box>
                </Box>
                {/* Actions bar pinned to the panel bottom, OUTSIDE the tab
                    content — otherwise the tree tab's absolute-fill content
                    covers it (the "tree occludes the buttons" regression).
                    The embedded Sidebar skips its own copy. */}
                <Divider />
                <SidebarActionsBar />
              </Box>
            ) : (
              <>
                <Sidebar
                  onAddLocation={() => setAddOpen(true)}
                  onAddNetworkLocation={() => setAddNetworkOpen(true)}
                />
                {currentLocation ? <DirectoryTree /> : null}
              </>
            )}
            <Box
              sx={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                minWidth: 0,
              }}
            >
              <Box
                sx={{
                  flex: 1,
                  minHeight: 0,
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                {currentLocation ? (
                  <>
                    <FileToolbar />
                    <GettingStartedStrip onAddLocation={() => setAddOpen(true)} />
                    <TipsBanner viewMode={viewMode} />
                    {/* Keep both surfaces mounted: FileList owns the lightbox
                        and editor iframes own unsaved buffers. The tab strip
                        stays reachable when search reveals a file. */}
                    <Box
                      sx={{
                        flex: 1,
                        minHeight: 0,
                        display: 'flex',
                        flexDirection: 'column',
                      }}
                    >
                      <ExtensionStage theme={resolvedThemeMode} />
                      <Box
                        sx={{
                          flex: 1,
                          minHeight: 0,
                          display: hasActiveView ? 'none' : 'flex',
                        }}
                      >
                        <FileList />
                      </Box>
                    </Box>
                  </>
                ) : (
                  <WelcomePanel onAddLocation={() => setAddOpen(true)} />
                )}
              </Box>
            </Box>
          </Box>
          <AddLocationDialog
            open={addOpen}
            onClose={() => setAddOpen(false)}
            onAdd={handleAdd}
          />
          <AddNetworkLocationDialog
            open={addNetworkOpen}
            onClose={() => setAddNetworkOpen(false)}
            onAdd={handleAddNetwork}
          />
          {/* MCP write-op approvals (external AI clients) — one at a time. */}
          <McpApprovalDialog />
          {/* One-time welcome for a profile without any location (docs/10 §18). */}
          <FirstRunDialog onAddLocation={() => setAddOpen(true)} />
        </Box>
    </SettingsDialogProvider>
    </PeriodTagDialogProvider>
  );
}
