import { cancelThumbLoad, enqueueThumbLoad } from './thumb-load-queue';

interface Subscriber {
  prefetch: boolean;
  receive: (url: string | null) => void;
}

interface Request {
  subscribers: Set<Subscriber>;
  running: boolean;
  prefetch?: boolean;
}

// Only queued and in-flight work lives here. ThumbIcon owns the result cache.
const requests = new Map<string, Request>();

/** One IPC per thumbnail even while a grid cell moves or a tray mounts.
 * Detaching one subscriber must never cancel another visible consumer. */
export function requestThumbnail(
  key: string,
  load: () => Promise<string | null>,
  receive: Subscriber['receive'],
  { image, prefetch }: { image: boolean; prefetch: boolean }
): () => void {
  const request: Request = requests.get(key) ?? { subscribers: new Set(), running: false };
  const subscriber = { prefetch, receive };
  request.subscribers.add(subscriber);
  requests.set(key, request);

  const run = async () => {
    request.running = true;
    let url: string | null;
    try {
      url = await load();
    } catch {
      // Unavailable files fall back to their glyph. A later visit can retry.
      url = null;
    }
    requests.delete(key);
    for (const target of request.subscribers) target.receive(url);
    request.subscribers.clear();
  };

  const schedule = () => {
    if (request.running) return;
    if (!request.subscribers.size) {
      requests.delete(key);
      cancelThumbLoad(key);
      return;
    }
    let speculative = true;
    for (const target of request.subscribers) {
      if (!target.prefetch) {
        speculative = false;
        break;
      }
    }
    if (request.prefetch === speculative) return;
    request.prefetch = speculative;
    enqueueThumbLoad(key, run, { image, prefetch: speculative });
  };
  schedule();
  return () => {
    if (request.subscribers.delete(subscriber)) schedule();
  };
}
