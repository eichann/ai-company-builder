import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import guardrails from '../shared/guardrails/eslint-rule.mjs';
import { GUARDED_TYPES } from '../shared/guardrails/gates.mjs';

// Files new in this change (.github/scripts/lint-changed.sh passes them, one per line, relative to
// client/). They get the typed rules the existing code does not meet yet (2026-12-18: about 790
// promises left floating in 150 files, a few switches without every case) — new code from day one.
// Each is matched as written (glob characters escaped: `src/[id].ts` is that file).
const APP_CODE = /^(src|electron|shared|connectors|connector-maps|browser-lines)\/.*\.tsx?$/;
const NEW_FILES = (process.env.LINT_NEW_FILES ?? '').split('\n').map(f => f.trim())
  .filter(f => APP_CODE.test(f)).map(f => f.replace(/[\\[\]{}()*?!+@]/g, '\\$&'));
// Type information costs seconds and about 1 GB a file, so the app reads it only where a rule needs
// it: new files, and all app code once a checked type exists (shared/guardrails/gates.mjs).
const TYPED_EVERYWHERE = Object.keys(GUARDED_TYPES).length > 0;
const APP_FILES = '{src,electron,shared,connectors,connector-maps,browser-lines}/**/*.{ts,tsx}';
// The main process's other doors to stdout / stderr (#1278, the app's half): the console module and process's streams.
const NO_RAW_OUTPUT_IMPORTS = [
  ...['console', 'node:console'].map(name => ({ name })),
  ...['process', 'node:process'].map(name => ({ name, importNames: ['stdout', 'stderr'] })),
].map(p => ({ ...p, message: 'Log through electron/app-log.ts (logInfo / logWarn / logError, or appLog as a log dep).' }));

// The folders whose tagged loggers are a SafeLog (electron/app-log.ts), and the calls that are such a line:
// `log.warn(…)`, `deps.log.warn(…)`, `options.log?.warn(…)`, `safeLog.warn(…)`, `(deps.log ?? safeLog).warn(…)`.
const SAFE_LOG_FOLDERS = ['electron/sync/**/*.ts', 'electron/agents/**/*.ts', 'electron/features/**/*.ts'];
const SAFE_LOG_CALLEES = [
  "CallExpression[callee.property.name=/^(log|info|warn|error|debug)$/][callee.object.name=/^(log|logger|safeLog)$/]",
  "CallExpression[callee.property.name=/^(log|info|warn|error|debug)$/][callee.object.property.name=/^(log|logger)$/]",
  "CallExpression[callee.property.name=/^(log|info|warn|error|debug)$/][callee.object.type='LogicalExpression'][callee.object.right.name='safeLog']",
];
const NO_APP_LOG = [{ group: ['**/app-log', '**/app-log.js', '**/app-log.ts'], importNames: ['appLog'], message: 'Give a SafeLog (safeLog from electron/app-log.ts).' }];
const NO_ELECTRON = { name: 'electron', message: 'Feature modules take what they need from the shell through deps (electron/features/ports.ts).' };
const SAFE_LOG_MESSAGE = 'A log line\'s sentence is written in the code: put what changes in the fields (logId / logCode / logAmount / logErrorKind), never a path, a name, a prompt or an error\'s text.';

export default tseslint.config(
  // Build output / vendored artifacts are never linted.
  {
    ignores: [
      'dist',
      'dist-electron',
      'release',
      'out',
      'node_modules',
      'test-results',
      'playwright-report',
      '**/*.tsbuildinfo',
    ],
  },

  // Base JS + TypeScript (type-information-free `recommended`; no
  // parserOptions.project needed, so it stays fast and robust).
  js.configs.recommended,
  ...tseslint.configs.recommended,

  // React Hooks: rules-of-hooks stays at error (this is what catches the
  // early-return-then-useState / stale-closure ordering violations we want
  // surfaced). exhaustive-deps is downgraded to warn because the existing
  // codebase has many pre-existing violations we are not fixing in this WP.
  reactHooks.configs['recommended-latest'],
  reactRefresh.configs.vite,

  {
    files: ['**/*.{ts,tsx,js,jsx,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      // src/ runs in the browser (renderer); electron/ runs in Node.
      // Enable both global sets so neither side produces no-undef noise.
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      'react-hooks/exhaustive-deps': 'warn',
    },
  },

  // A `const` read before its declaration line runs throws a TDZ
  // ReferenceError. In a React component that means a crash on the render
  // that reaches it — production once died with "Cannot access 'ge' before
  // initialization" from a ref read in a callback run during render, ~90
  // lines above `useRef`. `variables: true` reports references from nested
  // functions too, because a closure called synchronously (render, module
  // evaluation, a Promise executor) hits the TDZ just the same. Function
  // declarations are hoisted (no TDZ) and types are erased, so those stay
  // allowed. Mutually referencing locals (a `finish` that clears a timer
  // whose callback calls `finish`) declare `let timer` first and assign it
  // later; prefer-const's ignoreReadBeforeAssign accepts that shape.
  {
    files: ['src/**/*.{ts,tsx}', 'electron/**/*.ts'],
    rules: {
      '@typescript-eslint/no-use-before-define': ['error', {
        functions: false,
        classes: true,
        variables: true,
        typedefs: false,
        ignoreTypeReferences: true,
      }],
      'prefer-const': ['error', { ignoreReadBeforeAssign: true }],
    },
  },

  // Main-process feature modules and services depend on interfaces
  // (electron/features/ports.ts, electron/ipc/registrar.ts), never on
  // Electron: only the shell (main.ts, preload.ts, electron-adapter.ts,
  // voice-input.ts, browser-window.ts, browser-window-guards.ts, doc-view.ts) imports it, so another desktop shell replaces that layer
  // only. .claude/rules/ipc-and-main-process.md "Layout".
  {
    files: ['electron/features/**/*.ts', 'electron/services/**/*.ts', 'electron/ipc/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [...NO_RAW_OUTPUT_IMPORTS, NO_ELECTRON],
      }],
    },
  },

  // The main process's log (#1278, the app's half): a line is written only through electron/app-log.ts
  // (a fixed tag and sentence and log-safe values, never an error's text, a path, a prompt or a token),
  // or a console-shaped `log` dep that defaults to its appLog.
  {
    files: ['electron/**/*.ts'],
    ignores: ['electron/app-log.ts'],
    rules: {
      'no-restricted-globals': ['error', { name: 'console', message: 'Log through electron/app-log.ts (logInfo / logWarn / logError, or appLog as a log dep).' }],
      'no-restricted-properties': ['error',
        { object: 'globalThis', property: 'console', message: 'Log through electron/app-log.ts.' },
        { object: 'global', property: 'console', message: 'Log through electron/app-log.ts.' },
        { object: 'process', property: 'stdout', message: 'Log through electron/app-log.ts.' },
        { object: 'process', property: 'stderr', message: 'Log through electron/app-log.ts.' },
      ],
    },
  },
  {
    files: ['electron/**/*.ts'],
    ignores: ['electron/app-log.ts', 'electron/features/**/*.ts', 'electron/services/**/*.ts', 'electron/ipc/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: NO_RAW_OUTPUT_IMPORTS }] },
  },

  // The tagged loggers (`log.warn('Git sync: …')`) of the folders converted to SafeLog (electron/app-log.ts): the
  // sentence is written in the code, what changes goes in the fields. A value spliced into the sentence (a template
  // with a hole, a `+`) is how a private folder's name, a path or git's words reached the log; the types refuse it
  // too (`Fixed`), this names it where it is written. Their logs are a SafeLog, never appLog (it prints strings as written).
  {
    files: SAFE_LOG_FOLDERS,
    rules: {
      'no-restricted-syntax': ['error',
        ...SAFE_LOG_CALLEES.flatMap(callee => [
          { selector: `${callee}[arguments.0.type='TemplateLiteral'][arguments.0.expressions.length>0]`, message: SAFE_LOG_MESSAGE },
          { selector: `${callee}[arguments.0.type='BinaryExpression']`, message: SAFE_LOG_MESSAGE },
          // A cast is how a built sentence would get past `Fixed`.
          { selector: `${callee}[arguments.0.type=/^(TSAsExpression|TSTypeAssertion|TSNonNullExpression)$/]`, message: SAFE_LOG_MESSAGE },
          // The fields are written where the line is (`{ files: n, error: logErrorKind(e) }`): an object from elsewhere
          // (a parsed answer, an `any`) would print its strings unchecked by type.
          { selector: `${callee}[arguments.1][arguments.1.type!='ObjectExpression']`, message: SAFE_LOG_MESSAGE },
          { selector: `${callee}[arguments.length>2]`, message: SAFE_LOG_MESSAGE },
          { selector: `${callee} > ObjectExpression > SpreadElement`, message: SAFE_LOG_MESSAGE },
        ]),
      ],
      'no-restricted-imports': ['error', { paths: NO_RAW_OUTPUT_IMPORTS, patterns: NO_APP_LOG }],
    },
  },
  // (features/ keeps its shell rule above: one `no-restricted-imports` per file, the last block's.)
  {
    files: ['electron/features/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: [...NO_RAW_OUTPUT_IMPORTS, NO_ELECTRON], patterns: NO_APP_LOG }] },
  },

  // Checked values (shared/guardrails/gates.mjs): only a type's gate file may make one.
  {
    files: [APP_FILES],
    plugins: { guardrails },
    rules: {
      'guardrails/no-cast-into-guarded-type': ['error', { types: GUARDED_TYPES }],
      // A switch over a checked value names every case; a default does not count (typed: runs once a checked type exists).
      'guardrails/exhaustive-switch-on-guarded-type': ['error', { types: GUARDED_TYPES }],
    },
  },
  ...(TYPED_EVERYWHERE ? [{
    files: [APP_FILES],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  }] : []),

  // New files only (NEW_FILES above), with type information: a switch over a union handles every
  // member or has a default, and a promise is awaited, returned or handed to .catch / `void` on purpose.
  ...(NEW_FILES.length ? [{
    files: NEW_FILES,
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true, requireDefaultForNonUnion: false }],
      '@typescript-eslint/no-floating-promises': 'error',
    },
  }] : []),
);
