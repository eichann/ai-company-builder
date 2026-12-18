import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import guardrails from '../shared/guardrails/eslint-rule.mjs';
import { GUARDED_TYPES } from '../shared/guardrails/gates.mjs';

// The shared log's other doors (#1278): the console module and process's streams, imported instead of reached as globals.
const NO_RAW_OUTPUT_IMPORTS = ['console', 'node:console', 'process', 'node:process'].map(name => ({
  name, message: 'Log through src/lib/error-log.ts (the process global is still there for env and exit).',
}))

export default tseslint.config(
  {
    ignores: ['dist', 'node_modules', '**/*.tsbuildinfo'],
  },

  // Base JS + TypeScript (type-information-free `recommended`; no
  // parserOptions.project needed, so it stays fast and robust).
  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    files: ['**/*.{ts,js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      // Node-only backend (Hono); no React / browser globals.
      globals: {
        ...globals.node,
      },
    },
  },

  // Typed lint for the server's code (type information from tsconfig.json; tests stay untyped):
  // - a switch over a union handles every member or has a default (a new state is never skipped
  //   silently; over a checked value a default does not count, every case is named), and a promise is awaited, returned or handed to .catch / `void` on purpose (a send or a
  //   write that fails is never lost silently). The code had none of either on 2026-12-18.
  // - checked values (shared/guardrails/gates.mjs): only a type's gate file may make one.
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { guardrails },
    rules: {
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true, requireDefaultForNonUnion: false }],
      '@typescript-eslint/no-floating-promises': 'error',
      'guardrails/no-cast-into-guarded-type': ['error', { types: GUARDED_TYPES }],
      'guardrails/exhaustive-switch-on-guarded-type': ['error', { types: GUARDED_TYPES }],
    },
  },

  // The shared log (#1278): stdout / stderr are every company's, so a line is written only through
  // src/lib/error-log.ts (logError / logInfo / logWarn: a fixed sentence and log-safe values, never an
  // error's text or what a member wrote). src/cli prints to the operator's own terminal.
  {
    files: ['src/**/*.ts'],
    ignores: ['src/lib/error-log.ts', 'src/cli/**'],
    rules: {
      'no-restricted-globals': ['error', { name: 'console', message: 'Log through src/lib/error-log.ts (logError / logInfo / logWarn, or safeLog as a dep).' }],
      'no-restricted-imports': ['error', { paths: NO_RAW_OUTPUT_IMPORTS }],
      'no-restricted-properties': ['error',
        { object: 'globalThis', property: 'console', message: 'Log through src/lib/error-log.ts.' },
        { object: 'global', property: 'console', message: 'Log through src/lib/error-log.ts.' },
        { object: 'process', property: 'stdout', message: 'Log through src/lib/error-log.ts.' },
        { object: 'process', property: 'stderr', message: 'Log through src/lib/error-log.ts.' },
        { object: 'process', property: 'emitWarning', message: 'Log through src/lib/error-log.ts.' },
      ],
    },
  },
  // The push checker runs as git's pre-receive hook: its stderr goes back to the member who pushed, not to the log.
  {
    files: ['src/lib/push-check/entry.ts'],
    rules: { 'no-restricted-properties': 'off' },
  },

  // Route guards (server.md "Route guards"): a route's handler gets the
  // signed-in user / company member from src/routes/guards.ts and its input
  // from body() / query() / serviceBody, never by hand.
  {
    files: ['src/routes/**/*.ts'],
    ignores: [
      'src/routes/guards.ts',
      // app-wide middleware (not a route): notes the app build of whoever is signed in, refuses nothing
      'src/routes/client-activity-middleware.ts',
    ],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [...NO_RAW_OUTPUT_IMPORTS, {
          name: '../lib/auth',
          importNames: ['getUserFromRequest'],
          message: 'Use a guard from ./guards (companyMember, signedIn, publicRoute) as the first handler.',
        }],
      }],
      'no-restricted-syntax': ['error',
        {
          selector: "CallExpression[callee.property.name='json'][callee.object.property.name='req']",
          message: 'Read the body with body(schema) or serviceBody from ./guards (c.var.body).',
        },
        {
          selector: "CallExpression[callee.property.name='param'][callee.object.property.name='req'][arguments.0.value='companyId']",
          message: 'Use companyMember from ./guards and c.var.member.companyId (checked membership), not the URL.',
        },
      ],
    },
  },
);
