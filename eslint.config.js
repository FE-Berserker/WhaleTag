'use strict';

/**
 * ESLint 9 flat config — the rule set of the former `.eslintrc.js`, carried
 * over one for one (ESLint 8 → 9, @typescript-eslint 6 → 8).
 *
 * Layout, in the order flat config resolves it (later entries win):
 *   1. ignores
 *   2. parser, plugins and settings for every file
 *   3. the plugin presets
 *   4. `eslint-config-prettier` (turns rules off only)
 *   5. the project's own rule decisions — after the presets, as `rules` in
 *      `.eslintrc.js` always were
 *   6. file-specific relaxations
 *
 * Unlike before, `.erb/configs/*.ts` (the webpack configs) is linted: it used
 * to be dropped by the `*.config.ts` ignore pattern and had no other gate
 * than `npm run build`.
 *
 * `npm run lint` runs this with `--max-warnings 0`.
 */
const js = require('@eslint/js');
const globals = require('globals');
const tsParser = require('@typescript-eslint/parser');
const tseslint = require('@typescript-eslint/eslint-plugin');
const react = require('eslint-plugin-react');
const reactHooks = require('eslint-plugin-react-hooks');
const importPlugin = require('eslint-plugin-import');
const prettier = require('eslint-config-prettier/flat');

module.exports = [
  {
    ignores: [
      'node_modules/',
      'release/',
      // Build artifacts (webpack bundles, hashed assets) — gitignored but ESLint
      // does not read .gitignore, so listed explicitly. Without this a lint
      // scan of `.` walks the 40 MB+ `dist/` bundle and reports thousands of
      // bogus errors on minified code.
      'dist/',
      // Vendored / non-source dirs (UI design export, samples, runtime tools).
      'WhaleTag_Page/',
      'UI_Design/',
      'LightWork/',
      'artifacts/',
      'build-cache/',
      'samples/',
      'tools/',
      'Test/',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx,jsx}'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser, ...globals.node, ...globals.es2022 },
    },
    plugins: {
      '@typescript-eslint': tseslint,
      react,
      'react-hooks': reactHooks,
      import: importPlugin,
    },
    settings: { react: { version: 'detect' } },
  },
  // v8 ships the flat presets under `configs.flat/*` (`configs.recommended` is
  // the legacy object form).
  ...tseslint.configs['flat/recommended'],
  react.configs.flat.recommended,
  ...reactHooks.configs.recommended,
  importPlugin.configs.typescript,
  // Only the rules: the flat preset's `languageOptions` (ecmaVersion 2018)
  // and `plugins` must not override the parser block above. This is what
  // actually switches the plugin on — `configs.typescript` carries settings
  // only, so until 2026-12 no `import/*` rule ran at all. The rules:
  // no-unresolved / named / namespace / default / export /
  // no-named-as-default(+member) / no-duplicates.
  { rules: importPlugin.flatConfigs.recommended.rules },
  {
    settings: {
      // Resolve through the tsconfig path aliases (`-/…` in the renderer) so
      // `no-unresolved` can tell an alias from a typo; everything else falls
      // back to node resolution with the TS extensions.
      'import/resolver': {
        typescript: {
          project: ['tsconfig.node.json', 'tsconfig.web.json'],
          alwaysTryTypes: true,
          noWarnOnMultipleProjects: true,
        },
        node: {
          extensions: ['.ts', '.cts', '.mts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'],
        },
      },
    },
  },
  prettier,
  {
    rules: {
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      // Warnings and errors are diagnostics users may need to see; `log` /
      // `info` / `debug` are the ones that leaked into production.
      // Informational lines go through `src/main/log.ts` so this rule catches
      // future strays.
      'no-console': ['error', { allow: ['warn', 'error'] }],
      // On for production sources since the 2026-11 audit round: every `any`
      // was either typed away or carries an explicit, reasoned disable comment.
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // `const x = require()` is idiomatic in this CommonJS build (preload,
      // test rigs); v8 folded `no-var-requires` (off before) into this rule.
      '@typescript-eslint/no-require-imports': 'off',
      // First run with the plugin on (2026-12): 38 findings, 36 of them the
      // deliberate `import i18next from 'i18next'; i18next.use(...)` instance
      // pattern in test rigs and i18n.ts, the other `opentype.parse` on
      // opentype.js's default export — the documented usage of both. The
      // import-site variant (`no-named-as-default`) stays on: it had none.
      'import/no-named-as-default-member': 'off',
      // Two blind spots of the resolvers, not of the code: style sheets are
      // bundled by webpack; and `@modelcontextprotocol/sdk` maps `./*` to
      // `./dist/esm/*.d.ts` for its `types` condition, so `…/server/mcp.js`
      // resolves to a `.d.ts` that does not exist and unrs-resolver stops
      // there (tsc and Node fall through to the `import`/`require` targets).
      'import/no-unresolved': ['error', { ignore: ['\\.css$', '^@modelcontextprotocol/sdk/'] }],
      // Measured on the first run (2026-12): zero cycles in the whole repo,
      // so it goes straight in as an error — `--max-warnings 0` would make a
      // warning just as blocking anyway.
      'import/no-cycle': 'error',
    },
  },
  {
    // Type-aware rules: they need the TypeScript program, so they run only on
    // production sources inside the two type-check projects (see
    // tsconfig.node.json / tsconfig.web.json). Tests are left out — their rigs
    // pass stubs and half-typed doubles around on purpose.
    files: ['src/**/*.{ts,tsx}', 'scripts/**/*.ts', '.erb/configs/**/*.ts'],
    ignores: ['**/*.test.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        project: ['tsconfig.node.json', 'tsconfig.web.json'],
        tsconfigRootDir: __dirname,
      },
    },
    rules: {
      // A method reference detached from its receiver (`const f = obj.m`)
      // loses `this` — the one class of bug the type checker cannot see.
      '@typescript-eslint/unbound-method': 'error',
      // A promise nobody handles or `void`s is either a forgotten `await` or
      // a rejection nobody will hear about. Fire-and-forget is fine when it
      // says so (`void`).
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: true }],
      // A promise in a condition (`if (awaitable)`, `promise && x`) is always
      // truthy. Async callbacks passed where `void` is expected are allowed
      // on purpose: React/Electron handlers are the dominant pattern here.
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksConditionals: true, checksVoidReturn: false, checksSpreads: false },
      ],
    },
  },
  {
    // CLI build / verification scripts print progress and PASS/FAIL summaries
    // to stdout by design; the app-level no-console policy covers src/ only.
    files: ['scripts/**/*.{js,cjs,ts}'],
    rules: { 'no-console': 'off' },
  },
  {
    // Test doubles and harness glue lean on `any` by nature (module stubs,
    // half-typed fixtures, internal fields of a module under test).
    files: ['**/*.test.{ts,tsx}'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
];
