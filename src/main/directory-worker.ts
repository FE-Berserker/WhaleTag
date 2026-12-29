import { existsSync, realpathSync } from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { parentPort } from 'worker_threads';
import { invalidateSelection } from './services/directory-selection';
import {
  readDirectorySnapshot, type DirectoryRequest, type DirectoryReply,
} from './services/directory-snapshot';
import type { ReadAttributes } from './services/fs-read';

const port = parentPort;
if (!port) throw new Error('Missing directory worker port');

function loadReader(): ReadAttributes | undefined {
  if (process.platform !== 'win32') return undefined;
  const file = path.join(__dirname, 'directory_attributes.node');
  if (!existsSync(file)) return undefined;
  try {
    const native = createRequire(__filename)(file) as ReadAttributes;
    return (prefix, names) => {
      try {
        return native(prefix, names);
      } catch (error) {
        console.warn('Falling back to file stats:', error);
        return null;
      }
    };
  } catch (error) {
    console.warn('Directory accelerator unavailable:', error);
    return undefined;
  }
}

const attributes = loadReader();
const send = (reply: DirectoryReply) => port.postMessage(reply);

async function scan(request: DirectoryRequest): Promise<void> {
  const { id, dir, real, options, preview } = request;
  // The main process validated this actual target. Reject a junction
  // replacement that occurred while the request was waiting to run.
  if (realpathSync(dir) !== real) throw new Error('Directory changed before enumeration');
  const result = await readDirectorySnapshot(dir, options,
    preview ? (progress) => send({ id, progress }) : undefined, attributes);
  send({ id, result });
}

port.on('message', (request: DirectoryRequest | { invalidate: string }) => {
  if ('invalidate' in request) {
    invalidateSelection(request.invalidate);
    return;
  }
  void scan(request).catch((error: unknown) => send({
    id: request.id, error: error instanceof Error ? error.message : String(error),
  }));
});
