export interface ModuleInjector {
  /** Replace the cached CommonJS module that `spec` resolves to. */
  inject(spec: string, exports: unknown): void;
  /** Put every replaced cache entry back and clear the bookkeeping. */
  restore(): void;
}

/**
 * Bookkeeping for test files that stub modules through `require.cache`.
 *
 * A spec is saved the first time it is injected, so repeated injections keep
 * the original entry for `restore()` instead of overwriting it with a stub.
 */
export function createModuleInjector(require_: NodeRequire): ModuleInjector {
  const savedModules = new Map<string, NodeJS.Module | undefined>();

  return {
    inject(spec, exports) {
      const id = require_.resolve(spec);
      if (!savedModules.has(id)) savedModules.set(id, require_.cache[id]);
      require_.cache[id] = {
        id,
        filename: id,
        loaded: true,
        exports,
        children: [],
        paths: [],
      } as unknown as NodeJS.Module;
    },
    restore() {
      for (const [id, original] of savedModules) {
        if (original) require_.cache[id] = original;
        else delete require_.cache[id];
      }
      savedModules.clear();
    },
  };
}
