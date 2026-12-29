import {
  createContext, lazy, Suspense, useCallback, useContext, useLayoutEffect, useMemo,
  useState, type ReactNode,
} from 'react';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import ErrorBoundary from '-/components/ErrorBoundary';
import type { RootState } from '-/reducers';
import {
  isCollectionBound, selectSmartCollections, type SmartCollection,
} from '-/reducers/savedsearches';
import { notifyApp } from '-/services/app-notice';
import { parentDir } from '-/services/path-util';
import type { DirEntry } from '../../shared/ipc-types';
import { useCurrentLocationContext } from './CurrentLocationContextProvider';
import { useShowFileBrowser } from './ExtensionContextProvider';
import { useTagMetaContext } from './TagMetaContextProvider';

type OpenCollection = (collection: SmartCollection) => void;
const OpenContext = createContext<OpenCollection>(() => undefined);

export function useOpenSmartCollection() {
  return useContext(OpenContext);
}

/** Only the open binding is transient. Read its latest display preferences
 * from the store without restarting the session on a list/gallery switch. */
export function SmartCollectionProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { currentLocation, openLocation } = useCurrentLocationContext();
  const locations = useSelector((s: RootState) => s.locations.items);
  const collections = useSelector(selectSmartCollections);
  const enabled = useSelector((s: RootState) => s.settings.smartCollectionsEnabled !== false);
  const [binding, setBinding] = useState<SmartCollection | null>(null);
  const close = useCallback(() => setBinding(null), []);
  const open = useCallback<OpenCollection>((collection) => {
    // The sidebar has just checked availability. Resolve the exact binding
    // again, never falling back to the current location or a matching name.
    const source = locations.find((loc) => isCollectionBound(collection, loc));
    if (!enabled || !source || !collections.includes(collection)) return;
    if (!isCollectionBound(collection, currentLocation)) openLocation(source);
    setBinding(collection);
  }, [locations, currentLocation, collections, enabled, openLocation]);

  const active = enabled && binding && isCollectionBound(binding, currentLocation)
    ? collections.find((c) => c.id === binding.id && isCollectionBound(c, currentLocation))
    : undefined;
  useLayoutEffect(() => {
    if (binding && !active) close();
  }, [binding, active, close]);

  return (
    <OpenContext.Provider value={open}>
      {children}
      {active && (
        <ErrorBoundary
          fallback={null}
          onError={() => {
            close();
            notifyApp(t('errorOccurred'));
          }}
        >
          <CollectionSession
            key={active.id}
            collection={active}
            onClose={close}
          />
        </ErrorBoundary>
      )}
    </OpenContext.Provider>
  );
}

function CollectionSession({ collection, onClose }: {
  collection: SmartCollection;
  onClose: () => void;
}) {
  // A failed chunk can be retried by opening the collection again.
  const Dialog = useMemo(() => lazy(() => import('-/components/collection/CollectionDialog')), []);
  const { currentLocation, navigateTo } = useCurrentLocationContext();
  const { setActiveTag } = useTagMetaContext();
  const showFileBrowser = useShowFileBrowser();
  const locate = useCallback((entry: DirEntry) => {
    // Reveal folders as entries in their parent too. A filter inherited
    // from the same folder must not hide the target of an explicit reveal.
    showFileBrowser();
    setActiveTag(null);
    navigateTo(parentDir(entry.path), entry.path);
    onClose();
  }, [navigateTo, onClose, setActiveTag, showFileBrowser]);
  return (
    <Suspense fallback={null}>
      <Dialog
        collection={collection}
        locationName={currentLocation?.name ?? collection.rootPath}
        readOnly={!currentLocation || currentLocation.isReadOnly || currentLocation.type !== 'local'}
        onClose={onClose}
        onLocate={locate}
      />
    </Suspense>
  );
}
