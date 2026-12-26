import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useWhaleBridge } from './useWhaleBridge';
import { getDrawioUrl, useDrawioBridge, type DrawioTheme } from './drawio-bridge';
import {
  decodeDrawioDiagram,
  nextDropPosition,
  rewriteDrawioLinksToAbsolute,
  rewriteDrawioLinksToRelative,
  uniqueCellId,
} from './drop-xml';
import { getMessages } from './locales';
import { isSaveAckCurrent } from '../../shared/extension-types';
import { useTransientNotice } from './useTransientNotice';

export default function App() {
  const {
    file,
    locale,
    readOnly,
    onRequestSave,
    externalDragRef,
    requestFileEmbed,
    clearExternalDrag,
  } = useWhaleBridge();
  const lastSavedRef = useRef<string>('');
  const pendingSaveRef = useRef(false);
  // Effect reruns are not unmounts: in-flight saves/inserts must survive fresh
  // file/callback identities, but must not continue after the iframe is gone.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  // External drag overlay (visible while a file/folder from the directory tree
  // is hovering over the drawio iframe). The overlay is a transparent `<div>`
  // on top of the inner drawio iframe — drawio's own drop handler lives in a
  // separate inner iframe and is invisible to outer-iframe listeners, so we
  // need this intercept layer to handle tree drops ourselves.
  const [isExternalDragging, setIsExternalDragging] = useState(false);
  // Transient messages inside the editor (a cancelled insert). The
  // extension iframe has no channel to the host's notice system, and a
  // blocking `alert()` would freeze the editor — see useTransientNotice.
  const { notice, show: showNotice, dismiss: dismissNotice } = useTransientNotice();
  // Drop index — incremented on each successful insert so consecutive drops
  // don't overlap. Lives in a ref so it survives re-renders / unmounts.
  const dropIndexRef = useRef(0);
  // Safety timer to clear a stale `externalDragRef` if no drop happens.
  const dragTimerRef = useRef<number | null>(null);
  // Guards the file-load useEffect so a re-render with the SAME document
  // (path + content) does not re-post the original `file.content` to drawio's
  // `load` action, wiping the cell the user just inserted via drag-drop
  // (every re-render may bring a fresh `bridge` identity). Switching from
  // file A → B re-loads B — a previous version used a separate "reset"
  // effect that ran AFTER the load check, leaving the new file un-loadable
  // on a switch.
  //
  // The key is path AND content, not the path alone: the host re-sends the
  // SAME path when the file changed on disk (fs.watch → external edit) or
  // with `force` after a revision restore. Keying on the path dropped those,
  // so the editor kept the stale diagram and the next save wrote it back
  // over the external change / the restored revision.
  const lastLoadedRef = useRef<{ path: string; content: string } | null>(null);
  const currentFilePathRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    currentFilePathRef.current = file?.path ?? null;
  }, [file?.path]);
  const messages = getMessages(locale);

  // Hardcoded to 'kennedy' (drawio's default light theme) regardless of
  // whale's overall theme — the user wants drawio to always render in
  // light mode. The drawio embed has no live `setTheme` action, so the
  // only way to switch is to re-create the iframe with a new `ui=` URL
  // param, which would interrupt in-progress edits. Re-enable dark
  // follow by restoring the `whaleTheme === 'dark' ? 'dark' : 'kennedy'`
  // expression and re-adding `theme: whaleTheme` to the destructure above.
  const drawioTheme: DrawioTheme = 'kennedy';

  const revisionRef = useRef(0);
  const readOnlyRef = useRef(readOnly);
  useLayoutEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);

  const postDirty = useCallback((dirty: boolean) => {
    if (!file?.path) return;
    window.whaleExt.postMessage({
      type: 'contentChangedInEditor',
      path: file.path,
      dirty,
      revision: revisionRef.current,
    });
  }, [file]);

  const handleChange = useCallback(() => {
    if (readOnlyRef.current) return;
    revisionRef.current += 1;
    postDirty(true);
  }, [postDirty]);

  const handleError = useCallback((message: string) => {
    setError(message);
    // Also notify host so it can fall back to native app if needed.
    if (file?.path) {
      window.whaleExt.postMessage({ type: 'error', message, path: file.path });
    }
  }, [file]);

  // Forward drawio's cell-link clicks to the host. `openLinkExternally`
  // routes `http(s)://` URLs to `window.open` and everything else (notably
  // `file://`) to `ipcApi.openNative` → `shell.openPath`, so the user can
  // click a thumbnail to open its source file/folder in Whale/OS.
  // docs/20: drawio keeps links ABSOLUTE (file://) at runtime — its embed
  // click path window.open's the link value, which breaks on relative URLs
  // (resolves against the iframe origin). So links are relative only on disk
  // (load rewrites rel→abs, save rewrites abs→rel); the editor shows absolute.
  const handleOpenLink = useCallback((href: string) => {
    window.whaleExt.postMessage({ type: 'openLinkExternally', url: href });
  }, []);

  const { iframeRef, bridge } = useDrawioBridge(
    handleChange,
    handleError,
    handleOpenLink
  );

  // `inert` blocks pointer AND keyboard focus inside the inner editor. The
  // transparent guard below also covers browsers/embedded frames that do not
  // fully honour inert. Do not encode readOnly in the iframe URL: changing src
  // would recreate drawio and reload an older document snapshot.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    iframe.inert = readOnly;
    iframe.toggleAttribute('inert', readOnly);
    if (readOnly) {
      iframe.blur();
    }
  }, [readOnly, iframeRef]);

  // Safety net: if drawio's embed never sends 'init' within 15s, show an
  // explicit error in the panel instead of an indefinite "Loading…".
  useEffect(() => {
    if (bridge.loaded || error) return;
    const t = window.setTimeout(() => setLoadTimedOut(true), 15000);
    return () => window.clearTimeout(t);
  }, [bridge.loaded, error]);

  // Load file content into draw.io when both draw.io is ready and file arrives.
  // `lastLoadedPathRef` guards against re-runs on subsequent re-renders —
  // without it, every re-render (where `bridge` ref may change) would
  // re-post the original `file.content` to drawio's `load` action, wiping
  // the cell the user just inserted via drag-drop. Keying on `file.path`
  // (not a boolean) means switching files A → B naturally re-loads B.
  useEffect(() => {
    if (!file || !bridge.loaded) return;
    const last = lastLoadedRef.current;
    if (
      last &&
      last.path === file.path &&
      last.content === file.content &&
      !file.force
    ) {
      return;
    }
    lastLoadedRef.current = { path: file.path, content: file.content };
    const raw = file.content || '<mxfile></mxfile>';
    // docs/20: stored cell links are relative to the .drawio file's directory
    // (so a folder move keeps links intact). Rewrite them back to absolute
    // `file://` URLs at runtime — drawio's embed click path window.open's the
    // link value, which breaks on relative URLs, so the runtime form must be
    // absolute (the editor shows absolute; only the disk copy is relative).
    // Decode first (old files are compressed, new saves are raw).
    const decoded = decodeDrawioDiagram(raw) ?? raw;
    const xml = rewriteDrawioLinksToAbsolute(decoded, file.path);
    bridge.loadXml(xml);
    lastSavedRef.current = xml;
    revisionRef.current = 0;
    postDirty(false);
  }, [file, bridge, postDirty]);

  // Theme is passed via `ui=...` in the URL when the iframe is created.
  // The drawio embed API has no `setTheme` action — calling it just
  // produces `unknownMessage` noise. Theme remains fixed for this editor;
  // useDrawioBridge owns listener/request cleanup when the iframe unmounts.
  // useEffect(() => { bridge.setTheme(drawioTheme); }, [bridge, drawioTheme]);

  // Handle host save request.
  useEffect(() => {
    const unregister = onRequestSave(async () => {
      if (!mountedRef.current || !file || pendingSaveRef.current) return;
      pendingSaveRef.current = true;
      try {
        // getXml() returns drawio's COMPRESSED wire format. Decode it to raw,
        // rewrite absolute `file://` links that live inside the diagram's
        // directory to relative `./…` paths (docs/20), and store the RAW
        // decoded document — no re-compression (see the note in drop-xml.ts:
        // the on-disk format is consumed only by our own decodeDrawioDiagram,
        // and raw is readable by the external drawio app too).
        const documentPath = file.path;
        // Capture before the asynchronous export: edits may arrive while
        // drawio is producing the snapshot. An older revision is conservative
        // (it can leave dirty set), whereas a newer one could falsely clean
        // edits that are not in the exported XML.
        const saveRevision = revisionRef.current;
        const compressed = await bridge.getXml();
        if (
          !mountedRef.current ||
          currentFilePathRef.current !== documentPath
        ) {
          return;
        }
        const decoded = decodeDrawioDiagram(compressed) ?? compressed;
        const xml = rewriteDrawioLinksToRelative(decoded, documentPath);
        lastSavedRef.current = xml;
        window.whaleExt.postMessage({
          type: 'parentSaveDocument',
          path: documentPath,
          content: xml,
          revision: saveRevision,
        });
      } catch (err) {
        // A failed save is not a failed load. `handleError` swaps the whole
        // panel for the error screen, which unmounts draw.io and the user's
        // unsaved edits with it — a slow export timing out on Ctrl+S threw the
        // diagram away. The host keeps the tab dirty either way; say what
        // happened and leave the editor standing so the save can be retried.
        if (mountedRef.current) {
          console.error('[drawio] save failed:', err);
          showNotice(messages.saveFailed);
        }
      } finally {
        pendingSaveRef.current = false;
      }
    });
    return unregister;
  }, [bridge, file, onRequestSave, showNotice, messages.saveFailed]);

  // Clear dirty only when the acknowledged write covers the latest edit.
  useEffect(() => {
    if (!file) return;
    const off = window.whaleExt.onMessage((msg) => {
      if (
        msg.type === 'savingFile' &&
        msg.path === file.path &&
        isSaveAckCurrent(msg.revision, revisionRef.current)
      ) {
        postDirty(false);
        bridge.setModified(false);
      }
    });
    return off;
  }, [bridge, file, postDirty]);

  // External-drag overlay lifecycle. The host fires `externalDrag {active:true}`
  // on dragstart. A matching `active:false` arrives from the host's window
  // dragend listener (ExtensionHost.tsx) — even if the drop landed on a
  // dead zone (toolbar, sidebar, wrapper edge) where the overlay's drop
  // handler never fired. Without that signal the overlay would only clear
  // via the safety timer, which is the freeze the user reported.
//
// We deliberately do NOT clear `externalDragRef` on `active:false`: a
// drop-on-overlay fires `active:false` immediately AFTER requestFileEmbed
// has been posted, and fileEmbed (which clears the ref) arrives later. If
// we cleared the ref here, the subsequent fileEmbed would early-return
// and the cell wouldn't be inserted. Stale refs are harmless — the next
// `active:true` overwrites them, and unmount drops them.
//
// 5 s safety timer is a backstop for the rare case where `active:false`
// never arrives (e.g. drag cancelled by Chromium before reaching window).
  useEffect(() => {
    const off = window.whaleExt.onMessage((msg) => {
      if (msg.type !== 'externalDrag') return;
      if (msg.active) {
        setIsExternalDragging(true);
        if (dragTimerRef.current) window.clearTimeout(dragTimerRef.current);
        dragTimerRef.current = window.setTimeout(() => {
          setIsExternalDragging(false);
          clearExternalDrag();
          dragTimerRef.current = null;
        }, 5000);
      } else {
        setIsExternalDragging(false);
        if (dragTimerRef.current) {
          window.clearTimeout(dragTimerRef.current);
          dragTimerRef.current = null;
        }
        // Intentionally NOT calling clearExternalDrag() here — see comment
        // above. The 5 s safety timer would have already cleared it.
      }
    });
    return () => {
      off();
      if (dragTimerRef.current) window.clearTimeout(dragTimerRef.current);
    };
  }, [clearExternalDrag, externalDragRef]);

  // Watcher: force-update the outer overlay's inline style as a
  // belt-and-suspenders fix for the rare case where React's reconciliation
  // hasn't applied the new style prop yet by the time the user takes a
  // screenshot. The inner-iframe drawio highlight (the real source of the
  // "residual orange frame" the user reported) is handled by the next
  // useEffect, not this one — see the comment there.
  const overlayRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = overlayRef.current;
    if (el) {
      // Use setProperty with explicit 'important' priority — inline style
      // with !important outranks external CSS !important, so this wins
      // even if the editor.css rule fails to load (e.g. cached iframe).
      el.style.setProperty(
        'display',
        isExternalDragging ? 'flex' : 'none',
        'important'
      );
      el.style.setProperty(
        'pointer-events',
        isExternalDragging ? 'auto' : 'none',
        'important'
      );
    }
  }, [isExternalDragging]);

  // Eject drawio's own drop highlight when our overlay is about to take
  // over. drawio's `EditorUi.prototype.highlightElement` (in
  // drawio-assets/js/app.min.js) creates a `3px dotted rgb(254, 137, 12)`
  // div on the FIRST `dragover` it sees and only removes it on
  // `dragleave` / `drop`. The flow that left a residual orange frame:
  //
  //   T1 user drags over the iframe → drawio's dragover handler appends
  //      the highlight div to the graph container
  //   T2 main renderer posts `externalDrag {active:true}` → React state
  //      flip → outer overlay becomes display:flex, pointer-events:auto
  //   T3 outer overlay now sits on top of the iframe; subsequent
  //      mouse-move / drop / dragleave events go to the overlay, never
  //      reach the iframe's content document
  //   T4 drawio's `var d` still points at the highlight div → never
  //      gets the dragleave that would call `d.parentNode.removeChild(d)`
  //
  // The previous watcher above only flipped the OUTER overlay's display,
  // not the iframe's contentDocument — so `display:none !important` on
  // the parent had no effect on the descendant iframe's children.
  //
  // Fix: on every isExternalDragging transition, walk the iframe's
  // document and remove any leftover highlight div. The selector matches
  // drawio's own inline-style string (`border:3px dotted rgb(254, 137, 12)`,
  // `position:absolute`, `pointer-events:none`). Runs on BOTH transitions:
  //   false→true: clears the highlight that drawio created during the
  //               brief window between T1 and T2
  //   true→false: safety net in case the user dropped on a dead zone
  //               (toolbar edge, etc.) and a new highlight slipped in
  useEffect(() => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc) return;
    const leftover = doc.querySelectorAll(
      'div[style*="dotted"][style*="254, 137, 12"]'
    );
    leftover.forEach((el) => {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
  }, [isExternalDragging, iframeRef]);

  // Apply the embedded thumbnail + link cell once the host answers with a
  // `fileEmbed` envelope. The bridge does a `getXml → append → loadXml`
  // round-trip internally (drawio's embed protocol has no per-cell insert
  // action), so all we need to do is hand it a unique cell id and the
  // drop position. `uniqueCellId` lives in `drop-xml.ts` so the format is
  // testable independently.
  //
  // Cell shape depends on whether the dragged item is an image (we have a
  // real bitmap thumbnail — render it as an mxImage cell) or a non-image
  // file/folder (the host still generated a thumbnail or generic icon, but
  // the user wants a labeled rectangle, not a tiny icon-as-image).
  //
  // Overlay clearing runs FIRST, unconditionally — if `drag` is null (e.g.
  // the active:false arrived before fileEmbed and didn't clear the ref,
  // but a previous fileEmbed did) we still want the overlay to disappear
  // when the host finishes talking to us. A previous version did this
  // AFTER the drag-null early-return, leaving the overlay stuck whenever
  // the ref was missing.
  // Read an image's natural pixel dimensions from its data URL. Async because
// it relies on `Image.onload` — the browser has to actually decode the bytes
// to know `naturalWidth` / `naturalHeight`. Used to size the inserted cell
// at the original image's aspect ratio (capped at MAX_SIDE px on the
// longer edge so a 6000×4000 photo doesn't blow up the drawio document).
async function getImageDataUrlDimensions(
  dataUrl: string
): Promise<{ width: number; height: number } | null> {
  if (!/^data:image\//.test(dataUrl)) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () =>
      resolve({
        width: img.naturalWidth || 0,
        height: img.naturalHeight || 0,
      });
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

useEffect(() => {
    let active = true;
    const off = window.whaleExt.onMessage(async (msg) => {
      if (!active || msg.type !== 'fileEmbed') return;
      // Always clear overlay state, regardless of whether we can insert.
      // (see isExternalDragging watcher above — we also force the DOM
      // update via overlayRef to bypass React reconciliation timing.)
      setIsExternalDragging(false);
      if (dragTimerRef.current) {
        window.clearTimeout(dragTimerRef.current);
        dragTimerRef.current = null;
      }
      if (readOnlyRef.current) {
        clearExternalDrag();
        return;
      }
      const drag = externalDragRef.current;
      if (!drag) {
        return;
      }
      const documentPath = currentFilePathRef.current;
      const cellKind: 'image' | 'labeled' = drag.isImage ? 'image' : 'labeled';
      const { x, y } = nextDropPosition(dropIndexRef.current);
      dropIndexRef.current += 1;
      clearExternalDrag();

      // For image cells, size the cell at the original image's aspect
      // ratio (capped at MAX_SIDE px on the longer edge). The cell style
      // has `aspect=fixed;imageAspect=0` so drawio letterboxes if the
      // cell aspect doesn't match the image's; matching them up front
      // avoids the black bars.
      let width: number | undefined;
      let height: number | undefined;
      const MAX_SIDE = 400;
      if (cellKind === 'image') {
        const dims = await getImageDataUrlDimensions(msg.thumbnailDataUrl);
        if (dims && dims.width > 0 && dims.height > 0) {
          const scale = Math.min(
            1,
            MAX_SIDE / Math.max(dims.width, dims.height)
          );
          width = Math.max(40, Math.round(dims.width * scale));
          height = Math.max(40, Math.round(dims.height * scale));
        }
      }

      // A file-content refresh must not cancel the insert, but switching from
      // document A to B must not write A's dragged cell into B's diagram.
      if (
        !mountedRef.current ||
        readOnlyRef.current ||
        currentFilePathRef.current !== documentPath
      ) return;
      void bridge
        .insertLinkedThumbnail({
          filePath: drag.path,
          name: drag.name || msg.name,
          thumbnailDataUrl: msg.thumbnailDataUrl,
          cellId: uniqueCellId(cellKind === 'image' ? 'img' : 'lbl'),
          x,
          y,
          cellKind,
          width,
          height,
        })
        .then(() => {
          // Mark dirty only once the cell actually landed. The bridge aborts
          // without touching the document when it cannot read the current
          // diagram, so a failed insert must not flag unsaved changes.
          if (mountedRef.current && currentFilePathRef.current === documentPath) {
            handleChange();
          }
        })
        .catch((err) => {
          // Do not gate this on the listener's `active` flag: clearing the
          // drag overlay (line 349) re-renders and restarts this effect, so
          // the in-flight insert's closure is already "inactive" by the time
          // the bridge rejects. Only a real unmount should silence the notice.
          if (!mountedRef.current) return;
          console.error('[drawio] insertLinkedThumbnail threw:', err);
          // The user's diagram is intact (the bridge aborts instead of
          // loading a replacement), so explain why nothing appeared.
          // `handleError` would swap the whole panel for the fatal-error
          // screen — a transient alert keeps the editor usable.
          // screen; a notice that goes away on its own keeps the editor
          // usable AND unblocked.
          showNotice(messages.insertFailed);
        });
    });
    return () => {
      active = false;
      off();
    };
  }, [
    bridge,
    clearExternalDrag,
    externalDragRef,
    messages.insertFailed,
    handleChange,
    showNotice,
  ]);

  const handleDropOverlay = useCallback(
    (e: React.DragEvent) => {
      // Always preventDefault on dragover so the browser allows the drop.
      // (Drops that don't carry a matching externalDrag are ignored — we
      // can't extract a path from a native OS drag inside the sandbox.)
      e.preventDefault();
      e.stopPropagation();
      const drag = externalDragRef.current;
      if (!drag) return;
      if (readOnlyRef.current) {
        clearExternalDrag();
        return;
      }
      // Ask the host for a thumbnail; the `fileEmbed` handler above does
      // the merge once the answer arrives.
      requestFileEmbed(drag.path, drag.isDirectory);
    },
    [clearExternalDrag, externalDragRef, requestFileEmbed]
  );

  const handleDragOverOverlay = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = readOnlyRef.current ? 'none' : 'copy';
  }, []);

  // NOTE: there used to be a window-level `dragend` listener here that tried
  // to clear the overlay if the user released outside the iframe. It was
  // dead code — `dragend` fires on the source element (in the main
  // renderer) and doesn't propagate to the extension's child document, so
  // the listener never fired. The real fix lives in ExtensionHost.tsx as
  // a window-level dragend listener in the MAIN renderer, which posts
  // `externalDrag {active:false}` to this iframe via postMessage. The
  // externalDrag listener above handles that signal.

  // Read-only is enforced locally without changing src; a new URL would
  // reload drawio and could discard unsaved in-memory edits.
  const url = getDrawioUrl(drawioTheme, false, locale);

  if (error) {
    return (
      <div className="drawio-wrapper" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div>{messages.loadError}</div>
        <div style={{ fontSize: 12, marginTop: 8, opacity: 0.7 }}>{error}</div>
      </div>
    );
  }

  return (
    <div className="drawio-wrapper">
      {!bridge.loaded && !loadTimedOut && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1,
          }}
        >
          {messages.loading}
        </div>
      )}
      {loadTimedOut && !error && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1,
            flexDirection: 'column',
            padding: 16,
            textAlign: 'center',
          }}
        >
          <div>{messages.loadError}</div>
        </div>
      )}
      <iframe
        ref={iframeRef as React.RefObject<HTMLIFrameElement>}
        className="drawio-iframe"
        title="Draw.io"
        src={url}
      />
      {/* Always-mounted drop overlay — toggles pointer-events instead of
          conditional rendering. React render delay between dragstart and
          overlay mount is what previously let fast drags land on drawio's
          inner iframe (triggering `EditorUi.importFile` on non-XML files
          and freezing the editor). With the container always present,
          pointer-events flips synchronously inside the dragstart handler's
          postMessage round-trip — drops that arrive before drawio's inner
          iframe is ready still hit this overlay. */}
      <div
        ref={overlayRef}
        className="drawio-drop-overlay"
        aria-hidden={!isExternalDragging}
        style={{
          position: 'absolute',
          inset: 0,
          zIndex: 2,
          border: '2px dashed rgba(240, 135, 5, 0.7)',
          borderRadius: 4,
          background: 'rgba(240, 135, 5, 0.06)',
          display: isExternalDragging ? 'flex' : 'none',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#f08705',
          fontWeight: 600,
          // pointerEvents: 'none' when not dragging so the overlay never
          // blocks drawio's click handlers. Toggled to 'auto' on dragstart.
          pointerEvents: isExternalDragging ? 'auto' : 'none',
        }}
        onDragOver={handleDragOverOverlay}
        onDrop={handleDropOverlay}
      >
        <span style={{ background: 'rgba(255,255,255,0.85)', padding: '6px 12px', borderRadius: 4 }}>
          {messages.dropHint}
        </span>
      </div>
      {readOnly && (
        <div
          data-testid="drawio-readonly-guard"
          aria-hidden="true"
          style={{ position: 'absolute', inset: 0, zIndex: 3 }}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => event.preventDefault()}
        />
      )}
      {/* A transient notice: never blocks input, gone after a click or on
          its own (useTransientNotice). */}
      {notice && (
        <button
          key={notice.id}
          type="button"
          role="alert"
          data-testid="drawio-notice"
          className="drawio-notice"
          onClick={dismissNotice}
        >
          {notice.text}
        </button>
      )}
    </div>
  );
}
