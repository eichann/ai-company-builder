/**
 * The kit stays beside the core: no core package imports it, and the kit reaches the core only through its
 * public contracts (shared/core, shared/types, the app's pure bridge helpers in client/shared) — the server is
 * touched only by the contract test that checks the fake against it.
 *
 * It also keeps the list of the ways a type definition comes in, for the core and the kit alike: CI runs the kit's
 * tests when any of the trees walked here changes (.github/scripts/changed-areas.sh `KIT`), the server's only for some.
 */
import { strict as assert } from 'node:assert'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = resolve(KIT, '..')
const SKIP = new Set(['node_modules', 'dist', 'build', '.next', 'out', 'release', 'test-results', 'playwright-report', 'coverage'])

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* files(p)
    else if (/\.(?:ts|tsx|mts|mjs|js)$/.test(name)) yield p
  }
}
/** Import specifiers of code lines (a comment's example is not an import). */
const specifiers = (text: string) => [
  ...text.matchAll(/^\s*(?:import|export)\s[^'";()=]*?\bfrom\s*['"]([^'"]+)['"]/gm),
  ...text.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm),
  ...text.matchAll(/^(?!\s*(?:\/\/|\*)).*\bimport\s*\(\s*['"]([^'"]+)['"]/gm),
].map(m => m[1])

test('no core package imports the kit', () => {
  const bad: string[] = []
  for (const pkg of ['server/src', 'client/electron', 'client/shared', 'client/src', 'shared', 'admin/src', 'admin/app']) {
    const root = join(REPO, pkg)
    try { statSync(root) } catch { continue }
    for (const f of files(root)) {
      if (specifiers(readFileSync(f, 'utf8')).some(s => s.includes('plugin-kit'))) bad.push(relative(REPO, f))
    }
  }
  assert.deepEqual(bad, [])
})

const ALLOWED = [/^\.\.?\//, /^node:/, /^@playwright\/test$/, /^tsx\/esm\/api$/, /^esbuild$/, /^postcss$/, /^quickjs-emscripten-core$/, /^@jitl\/quickjs-wasmfile-release-sync$/]
const CORE_ALLOWED = [
  'shared/core/', 'shared/types/', 'client/shared/plugin-bridge.ts', 'client/shared/plugin-bridge-ops.ts',
  // run-step gives the AI the app's own first message and tool ceiling, so neither is written twice. This one file only.
  'client/shared/ai-turn-steps/plugin.ts',
  // Which run events the app sends today: the demo marks the others, by the app's own list.
  'client/shared/run-events-sent.ts',
  // The demo's consultation shows only what the app passes to a screen (the marks): one rule, read here.
  'client/shared/screen-events.ts',
  // A demo is tried under the rules of the app's HTML viewer, which it is opened in: the viewer's own, never a copy.
  'client/shared/doc-frame.ts',
  // An AI that only answers has no tool: the app's own list of what is switched off in Codex, never a copy that falls behind.
  'client/electron/agents/codex-overrides.ts',
  // A made document's paragraphs and version (`documents.read`): the practice company answers in the app's own split.
  'client/shared/document-paragraphs.ts',
  // The app's own AI tools in the app's own words, listed beside a connector's operations.
  'client/shared/acb-tool-displays.ts',
  // The practice site's card shows what the app's own card would (`pressCardItems`): one rule, never a copy (a copy once
  // showed 28 fields as empty). The rule goes to a small file of its own once the work on this large one has settled.
  'client/shared/browser-frame-writes.ts',
]

test('the kit imports only the core\'s public contracts', () => {
  const bad: string[] = []
  for (const dir of ['src', 'ui-test', 'bin']) {
    for (const f of files(join(KIT, dir))) {
      for (const s of specifiers(readFileSync(f, 'utf8'))) {
        if (!ALLOWED.some(re => re.test(s))) { bad.push(`${relative(KIT, f)}: ${s}`); continue }
        if (!s.startsWith('.')) continue
        const target = relative(REPO, resolve(dirname(f), s))
        if (target.startsWith('plugin-kit/')) continue
        if (!CORE_ALLOWED.some(a => target.startsWith(a) || `${target}.ts` === a)) bad.push(`${relative(KIT, f)}: ${s}`)
      }
    }
  }
  assert.deepEqual(bad, [])
})

test('型の定義が入ってくる道は、ここで確かめた道だけ（新しい道は、この一覧に足して承認の決まりを通す）', () => {
  // Every place that reads a type file or stores a type version, and what holds the core's machines there
  // (that each refuses a bad `approval`: server/tests/unit/approval-type-start.test.ts).
  const KNOWN: Record<string, string> = {
    'shared/core/record-types.ts': 'parseTypeFile / validateTypeDefinition themselves',
    'shared/core/core-types.ts': 'the core definitions, and checkTypeFile (parse + serviceMachineProblems)',
    'server/src/services/record-index.ts': 'company type files through checkTypeFile; the core types as shipped',
    'server/src/services/plugins/plugin-service-common.ts': 'plugin types, only from shelf packages validatePluginPackage accepted (no core type name; acb-kit runs the same check)',
    'shared/core/plugin-package.ts': 'a plugin package\'s types; a core type\'s name is refused first (plugin-business-declaration.ts)',
    'server/src/lib/push-check/check.ts': 'compares before / after for breaking changes only; the index decides what is stored',
    'server/src/adapters/sqlite/records.ts': 'the repository write itself, and the startup move to a core version (the core definition)',
    'server/src/ports/records.ts': 'the port',
    'plugin-kit/src/flow.ts': 'draws a type before its package is whole (acb-kit flow); nothing is stored',
    'plugin-kit/src/reference.ts': 'checks a made-up example to list what may be written (acb-kit reference); nothing is stored',
  }
  const PATTERN = /\b(parseTypeFile|validateTypeDefinition|insertTypeVersion)\s*\(|INSERT INTO record_types\b/
  const found: string[] = []
  for (const tree of ['server/src', 'shared', 'plugin-kit/src', 'admin/src', 'admin/app', 'client/electron', 'client/shared']) {
    try { statSync(join(REPO, tree)) } catch { continue }
    for (const f of files(join(REPO, tree))) {
      const at = relative(REPO, f)
      if (!/\.(?:ts|tsx|mjs)$/.test(f) || /\.test\.|\/tests\//.test(at)) continue
      if (PATTERN.test(readFileSync(f, 'utf8'))) found.push(at)
    }
  }
  assert.deepEqual(found.sort(), Object.keys(KNOWN).sort())
})
