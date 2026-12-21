/**
 * The kit stays beside the core: no core package imports it, and the kit reaches the core only through its
 * public contracts (shared/core, shared/types, the app's pure bridge helpers in client/shared) — the server is
 * touched only by the contract test that checks the fake against it.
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

const ALLOWED = [/^\.\.?\//, /^node:/, /^@playwright\/test$/, /^tsx\/esm\/api$/, /^esbuild$/, /^quickjs-emscripten-core$/, /^@jitl\/quickjs-wasmfile-release-sync$/]
const CORE_ALLOWED = [
  'shared/core/', 'shared/types/', 'client/shared/plugin-bridge.ts', 'client/shared/plugin-bridge-ops.ts',
  // run-step gives the AI the app's own first message and tool ceiling, so neither is written twice. This one file only.
  'client/shared/ai-turn-steps/plugin.ts',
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
