#!/usr/bin/env node
// Checks that changed-areas.sh's path lists cover what each area's tests load.
//
//   node .github/scripts/check-areas.mjs
//
// For each area with test entry points, esbuild follows the static imports of
// those entry points; every repository file reached must be one that
// `changed-areas.sh --files <area>` lists (git's own pathspec matching), or a
// pull request that changes it would skip tests that load it. Fails with the
// missing files and the area to extend. Runs in the "Lint (changed files)" job.
//
// Not seen here: files read at run time instead of imported (the pre-receive
// hook template, fixtures). changed-areas.sh names those by hand.
//
// Area `model` has no imports to follow: the TLA+ models (browser plan, Drive view) cite the
// code they copy in their comments, and every cited file must be in that area.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const clientDir = path.join(root, 'client')
// esbuild comes with tsx (and vite); resolve it from the client's tsx.
const esbuild = createRequire(createRequire(path.join(clientDir, 'package.json')).resolve('tsx/package.json'))('esbuild')

const list = (dir, test) => fs.readdirSync(path.join(root, dir)).filter(test).map(f => `${dir}/${f}`)
const walk = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`])
const clientTests = os => execFileSync('node', ['.github/scripts/client-tests.mjs', os, '--list'], { cwd: root, encoding: 'utf-8' })
  .split('\n').slice(1).filter(Boolean).map(f => `client/${f}`)

const AREAS = {
  sync: [...list('client/tests/sync', f => f.endsWith('.test.ts')), 'server/src/lib/push-check/entry.ts'],
  client: clientTests('linux'),
  clientmac: clientTests('macos'),
  perf: list('client/tests/perf', f => f.endsWith('.ts')),
  ui: [
    ...list('client/tests', f => /-ui\.tsx$/.test(f)),
    ...walk('client/tests/ui').filter(f => f.endsWith('.ts')),
    'client/src/main.tsx',
  ],
  kit: [...list('plugin-kit/tests', f => f.endsWith('.test.ts')), 'plugin-kit/bin/acb-kit.mjs', 'plugin-kit/src/cli.ts', 'plugin-kit/ui-test/smoke.spec.ts'],
}

// Imports that are not source (styles, assets, Vite's `?raw` / `?url`) and
// packages stay outside the graph; a bare import that does not resolve is
// reported rather than ignored.
const notSource = {
  name: 'not-source',
  setup(build) {
    build.onResolve({ filter: /\?(raw|url|worker|inline)$/ }, args => ({ path: args.path, external: true }))
    build.onResolve({ filter: /\.(css|svg|png|jpe?g|gif|webp|woff2?|ttf|wasm|node)$/ }, args => ({ path: args.path, external: true }))
  },
}

let failed = false
for (const [area, entries] of Object.entries(AREAS)) {
  const result = await esbuild.build({
    entryPoints: entries.map(e => path.join(root, e)),
    bundle: true, write: false, metafile: true, platform: 'node', format: 'esm', outdir: path.join(root, '.check-areas-out'),
    packages: 'external', logLevel: 'error', plugins: [notSource],
    loader: { '.md': 'text', '.html': 'text', '.sh': 'text', '.txt': 'text' },
  })
  const loaded = Object.keys(result.metafile.inputs)
    .map(f => path.relative(root, path.resolve(root, f)))
    .filter(f => !f.startsWith('..') && !f.includes('node_modules'))
  const covered = new Set(execFileSync('bash', ['.github/scripts/changed-areas.sh', '--files', area], { cwd: root, encoding: 'utf-8' }).split('\n'))
  const uncovered = loaded.filter(f => !covered.has(f)).sort()
  console.log(`${area}: ${entries.length} entry points load ${loaded.length} files${uncovered.length ? `, ${uncovered.length} not in its list` : ''}`)
  if (uncovered.length > 0) {
    failed = true
    console.error(`::error::changed-areas.sh: area '${area}' does not list files its tests load; a PR changing them would skip those tests. Add them to the area's list:\n  ${uncovered.join('\n  ')}`)
  }
}
// The TLA+ models (model/browser-plan/, model/drive-view/) import nothing: they copy code by hand and each action
// names the file it copies. Every file a .tla cites must exist and be in area `model`, or a PR changing that code
// would not run the models (agent-browser.md "The plan model", google-drive.md "Streaming a picked video").
const modelCovered = new Set(execFileSync('bash', ['.github/scripts/changed-areas.sh', '--files', 'model'], { cwd: root, encoding: 'utf-8' }).split('\n'))
for (const modelDir of ['model/browser-plan', 'model/drive-view']) {
  const cited = new Set(walk(modelDir).filter(f => f.endsWith('.tla'))
    .flatMap(f => [...fs.readFileSync(path.join(root, f), 'utf-8').matchAll(/\b(?:client|server|shared)\/[A-Za-z0-9_./-]+\.ts\b/g)].map(m => m[0])))
  const missingCited = [...cited].filter(f => !fs.existsSync(path.join(root, f))).sort()
  const uncoveredCited = [...cited].filter(f => fs.existsSync(path.join(root, f)) && !modelCovered.has(f)).sort()
  console.log(`model: ${modelDir} cites ${cited.size} code files${uncoveredCited.length + missingCited.length ? `, ${uncoveredCited.length + missingCited.length} not covered` : ''}`)
  if (!modelCovered.has(`${modelDir}/check`)) {
    failed = true
    console.error(`::error::changed-areas.sh: area 'model' does not list ${modelDir}/ itself (a change of the model would not run it)`)
  }
  if (cited.size === 0) {
    failed = true
    console.error(`::error::${modelDir}: no .tla cites any code file (did the model move? update check-areas.mjs)`)
  }
  if (missingCited.length > 0) {
    failed = true
    console.error(`::error::${modelDir} cites files that do not exist (renamed? update the model's comments and MODEL in changed-areas.sh):\n  ${missingCited.join('\n  ')}`)
  }
  if (uncoveredCited.length > 0) {
    failed = true
    console.error(`::error::changed-areas.sh: area 'model' does not list files the model copies; a PR changing them would skip the model. Add them to MODEL:\n  ${uncoveredCited.join('\n  ')}`)
  }
}
// "Plugin kit" is a required check: it must run on every PR that touches a plugin contract or the bridge, not only on
// the files its tests happen to import today. Every tracked file named like one (the server's operations door and route,
// the app's bridge helpers, host and frame, the shared plugin declarations and bridge types) must be in area `kit`.
const kitCovered = new Set(execFileSync('bash', ['.github/scripts/changed-areas.sh', '--files', 'kit'], { cwd: root, encoding: 'utf-8' }).split('\n'))
const PLUGIN_CONTRACT = /(^|\/)(plugin-bridge[^/]*|bridge-host[^/]*|bridge-ipc[^/]*|PluginFrame[^/]*)\.tsx?$|^shared\/(core|types)\/plugins?[-.][^/]*\.ts$|^(server\/src|client\/(shared|src|electron))\/.*plugins?\/.*bridge[^/]*\.tsx?$|^server\/src\/services\/operations\/[^/]+\.ts$/
const contractFiles = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf-8' }).split('\n')
  .filter(f => PLUGIN_CONTRACT.test(f) && !/(^|\/)tests?\//.test(f) && !f.startsWith('plugin-kit/'))
const uncoveredContracts = contractFiles.filter(f => !kitCovered.has(f)).sort()
console.log(`kit: ${contractFiles.length} plugin contract / bridge files${uncoveredContracts.length ? `, ${uncoveredContracts.length} not covered` : ''}`)
if (contractFiles.length === 0 || !contractFiles.includes('server/src/services/operations/door.ts')) {
  failed = true
  console.error('::error::check-areas.mjs: no plugin contract files found (did the bridge move? update PLUGIN_CONTRACT)')
}
if (uncoveredContracts.length > 0) {
  failed = true
  console.error(`::error::changed-areas.sh: area 'kit' does not list plugin contract / bridge files; a PR changing them would skip the required "Plugin kit" check. Add them to KIT:\n  ${uncoveredContracts.join('\n  ')}`)
}
// A draft pull request's run checks nothing: changed-areas.sh says so (`draft=true`, every area false), and the
// Merge gate fails on it, so a PR cannot be merged on a draft's green run. A ready one is not a draft.
const areasOf = draft => Object.fromEntries(execFileSync('bash', ['.github/scripts/changed-areas.sh', 'pull_request', 'main'], {
  cwd: root, encoding: 'utf-8', env: { ...process.env, PR_DRAFT: draft, GITHUB_OUTPUT: '' }, stdio: ['ignore', 'pipe', 'ignore'],
}).split('\n').filter(l => /^[a-z]+=(true|false)$/.test(l)).map(l => l.split('=')))
const asDraft = areasOf('true')
const asReady = areasOf('false')
const draftWrong = asDraft.draft !== 'true' || Object.entries(asDraft).some(([k, v]) => k !== 'draft' && v !== 'false') || asReady.draft !== 'false'
console.log(`draft: ${asDraft.draft} (areas all false: ${Object.entries(asDraft).every(([k, v]) => k === 'draft' || v === 'false')}); ready: ${asReady.draft}`)
if (draftWrong) {
  failed = true
  console.error('::error::changed-areas.sh: a draft pull request must answer draft=true with every area false, and a ready one draft=false (the Merge gate reads it)')
}
process.exit(failed ? 1 : 0)
