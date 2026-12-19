import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';

const require_ = createRequire(__filename);

/** Load main.ts without starting Electron or any of its long-lived services. */
function loadMain(
  options: {
    singleInstanceLock?: boolean;
    onQuit?: () => void;
    onPrivilegedSchemes?: (list: unknown) => void;
  } = {}
): typeof import('./main') {
  const saved = new Map<string, NodeJS.Module | undefined>();
  const moduleNames = [
    'electron',
    'electron-window-state',
    './ipc',
    './index-worker-host',
    './dir-watcher',
    './thumb-worker-host',
      './mcp/mcp-server',
      './auto-update',
    './menu',
    './allowed-roots',
    './known-roots',
    './app-version',
    './log',
    '../shared/whale-file-url',
    './protocol-range',
    './extension-protocol',
    './crash-guard',
  ];
  const neverReady = new Promise<void>(() => {});
  const electron = {
    app: {
      setPath() {},
      setName() {},
      whenReady: () => neverReady,
      on() {},
      once() {},
      requestSingleInstanceLock: () => {
        // main.ts quits on its own when this returns false; recording the quit
        // lets one test assert the second instance never bootstraps.
        const granted = options.singleInstanceLock !== false;
        return granted;
      },
      quit: () => {
        options.onQuit?.();
      },
      exit() {},
    },
    BrowserWindow: class {},
    dialog: {},
    ipcMain: { handle() {}, on() {} },
    Menu: {},
    protocol: {
      registerSchemesAsPrivileged(list: unknown) {
        options.onPrivilegedSchemes?.(list);
      },
      handle() {},
    },
    session: { defaultSession: {} },
    shell: {},
  };

  try {
    for (const name of moduleNames) {
      const filename = require_.resolve(name);
      saved.set(filename, require_.cache[filename]);
      const existing = require_.cache[filename];
      require_.cache[filename] = {
        id: filename,
        filename,
        loaded: true,
        exports: name === 'electron' ? electron : {},
        children: existing?.children ?? [],
        paths: existing?.paths ?? [],
      } as NodeJS.Module;
    }

    const unhandledRejectionListeners = new Set<unknown>(
      process.listeners('unhandledRejection')
    );
    const uncaughtExceptionListeners = new Set<unknown>(
      process.listeners('uncaughtException')
    );
    const streamListeners = [process.stdout, process.stderr].map(
      (stream) => new Set(stream.listeners('error'))
    );
    const mainPath = require_.resolve('./main');
    delete require_.cache[mainPath];
    try {
      return require_('./main') as typeof import('./main');
    } finally {
      for (const listener of process.listeners('unhandledRejection')) {
        if (!unhandledRejectionListeners.has(listener)) {
          process.removeListener('unhandledRejection', listener);
        }
      }
      for (const listener of process.listeners('uncaughtException')) {
        if (!uncaughtExceptionListeners.has(listener)) {
          process.removeListener('uncaughtException', listener);
        }
      }
      [process.stdout, process.stderr].forEach((stream, index) => {
        for (const listener of stream.listeners('error')) {
          if (!streamListeners[index].has(listener)) {
            stream.removeListener('error', listener as (error: Error) => void);
          }
        }
      });
      delete require_.cache[mainPath];
    }
  } finally {
    for (const [filename, original] of saved) {
      if (original) require_.cache[filename] = original;
      else delete require_.cache[filename];
    }
  }
}


describe('custom schemes', () => {
  it('privileges both schemes at module scope, before the app is ready', () => {
    // Electron reads the privilege list once at startup; a scheme registered
    // later is served with an opaque origin and the extension iframes break.
    // The stub's `whenReady` never resolves, so reaching the hook here means
    // the call does not wait for bootstrap().
    let registered: unknown;
    loadMain({ onPrivilegedSchemes: (list) => (registered = list) });
    const schemes = (registered as { scheme: string }[]).map(
      (entry) => entry.scheme
    );
    assert.deepEqual(schemes, ['whale-extension', 'whale-file']);
  });
});

describe('single-instance lock', () => {
  it('quits without bootstrapping when another instance holds the lock', () => {
    let quits = 0;
    loadMain({
      singleInstanceLock: false,
      onQuit: () => {
        quits += 1;
      },
    });
    // Two instances on one userData would double-write index.db / wsd.json and
    // race the MCP port; the second launch must exit before bootstrap() runs
    // (bootstrap would register duplicate IPC handlers and open the same DBs).
    assert.equal(quits, 1);
  });
});
