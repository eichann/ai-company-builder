#!/usr/bin/env node
// Renderer bundle size budget (CI job "Renderer bundle size (Linux)"). Run after `vite build`: measures the
// renderer JavaScript the app loads at start (the main process goes to dist-electron and is not counted), prints
// `[perf]` lines and fails when it is over the budget.
//
// The renderer JS was ~1.92 MiB (2,012,203 bytes) on 2026-10-23 after #154.
// The budget leaves ~15% for growth; raise it deliberately, in the PR that
// needs it, rather than by habit.
// 2026-11-02: 2.2 → 2.3 MiB. Stage 2's task list, card, notices and AI turns (#404–#429) brought it
// to 2,303,266 bytes (99.8%); 「部署に出す」 and the title bar's meetings (#427) passed it. Nothing in
// the renderer is lazy-loaded yet; splitting the task list out is the next lever before raising again.
// 2026-11-02: 2.3 → 2.5 MiB (owner decision): the stage-2 screens keep growing it; code splitting is planned with the visual batch.
// 2026-11-03: 2.5 → 2.55 MiB. next/task-list stood at 2,615,921 bytes (99.8%); 「落とすと、つながります」 (drag
// to link records, consultations and folders, +7.6 KB) passed it. Lazy chunks counted here too then, so only
// removing code lowered it. Owner decision (option A).
// 2026-11-03: 2.55 → 3.0 MiB (owner decision: 「ちょっと上げて良い」). In exchange each pull request may
// grow the renderer JS by at most 50 KB over its base (`--base`, below): the absolute budget catches the
// total, the growth guard catches one change that adds a lot (a new dependency) while there is room.
// 2026-11-25: 3.0 → 3.2 MiB (owner's standing rule: take the recommendation). Browser operation's
// 「記録する」 (#846) and company site settings (#847) each passed alone but together left main at
// 3,146,245 bytes (517 over); the 50 KB growth guard per pull request stays.
// 2026-11-28: a reply's diagrams (mermaid, ~2.8 MB) are not in the renderer bundle: one file in dist/vendor/, loaded
// only when a reply has a mermaid diagram (src/features/chat/diagramRenderer.ts), never at start. It is measured here
// against its own budget (ON_DEMAND_VENDOR), and any other file there fails, so dist/vendor/ is no way around the
// budget above. Owner decision pending in the pull request that added it (the alternative: count it and raise the budget).
// 2026-11-29: 3.2 → 3.3 MiB (owner's standing rule: take the recommendation; asked in the pull request). next/ux-stage-4
// stood at 3,353,264 bytes (2 KB under); 「AI に直してもらう」 (UX check 9 PR5: the card, the request and its words to
// the AI, +15.1 KB) passed it; the 50 KB growth guard stays.
// 2026-11-30: 3.3 → 3.4 MiB (owner's standing rule: take the recommendation; asked in the pull request). next/tomari-stage-1
// stood at 3,453,555 bytes (6.6 KB under); とまり's settings card (T14: the four steps, the call key, the notes, +8.9 KB)
// passed it, and the stage's later screens (T10, T11) would too. The 50 KB growth guard per pull request stays.
// 2026-11-30 (owner decision): the budget is on what the app loads at start, no longer on every chunk. Until then a
// lazily loaded screen counted as much as one loaded at start, so splitting never lowered the number and nothing paid
// for it. Now the startup JS = the module scripts dist/index.html names (and its modulepreload links) plus every chunk
// they import statically, followed through each chunk's own static imports; an `import()` (React.lazy, a feature
// loaded on first use) is not followed. Every other chunk in dist/assets is lazy and has a looser ceiling of its own
// (LAZY_CHUNK_BUDGET_BYTES), so one huge lazy chunk (a new dependency) still fails. The 50 KB growth guard per pull
// request is on the startup JS too. next/tomari-stage-2 measured 3,521,930 bytes at start (3.36 MiB; the one lazy
// chunk, the plugin slots, 9,862 bytes) → budget 3.38 MiB, ~22 KB of room, so the ratchet stays tight: lazy-load a new
// screen, or raise the budget with a reason. Self-test: tests/check-bundle-size.test.ts.
// 2026-12-01: 3.38 → 3.5 MiB (3,670,016 bytes; owner approved 2026-12-01; new screens should still lazy-load by default).
// next/tomari-stage-2 stood 33 bytes over 3.38 MiB after #1061 (3,544,220), and #1062 (「AIへの相談」 FB 54–56) adds ~3 KB.
// 2026-12-17: 3.5 → 3.52 MiB (3,690,988 bytes; asked of the owner in PR #1256). main stood at 3,668,547 (1.5 KB under);
// the chat UI of 2026-12-16 (items 1–7) adds ~7 KB at start after its chips and ⌘F bar went lazy
// (what is left is drawn with every reply or tab: the folded work line, the long line, the sending keys, the report).
// 2026-12-23: 3.52 → 3.53 MiB (3,701,473 bytes; asked of the owner in PR #1510). main stood at 3,689,750 (1.2 KB under);
// the inbox's AI-turn row (「始めました」→「Nか所直しました」, opening the plugin's screen at the record) adds ~1.7 KB at
// start: it is drawn with the inbox's rows, which load at start.
// Within the same 3.53 MiB: the consultation's marks on a plugin screen (係 C2, +2.1 KB at start: the chat's reading of a
// mark and the per-frame store; asked in PR #1473). Loading the reading lazily did not help: the same module is already
// at start through the bridge's argument check (shared/plugin-bridge-ops.ts). The 50 KB growth guard stays.
// 2026-12-23: main stood at 3,717,750 bytes (~16 KB over) after the 12-22/23 merges (approval cards, browser waiting
// strip, job acceptance). Settings and the two Skill dialogs (new, copy) now load when opened (src/app/AppDialogs.tsx):
// 3,537,717 bytes at start (settings is a ~157 KB lazy chunk). Budget unchanged.
//
// Usage: node scripts/check-bundle-size.mjs [distDir] [--budget-mib N] [--base baseDistDir] [--max-growth-kb N]
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const options = new Map()
const positional = []
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) options.set(args[i], args[++i])
  else positional.push(args[i])
}
const budgetMiB = options.has('--budget-mib') ? Number(options.get('--budget-mib')) : 3.53
const maxGrowthKb = options.has('--max-growth-kb') ? Number(options.get('--max-growth-kb')) : 50
// One lazily loaded chunk (a screen loaded on first use). Looser than the startup budget: it costs only whoever opens
// that screen, but a chunk this big is a new dependency, which goes to the owner (as dist/vendor/ below).
const LAZY_CHUNK_BUDGET_BYTES = 300_000
const dist = positional[0] ?? 'dist'

const sum = list => list.reduce((n, f) => n + f.bytes, 0)
const bytesOf = file => fs.statSync(file).size

// A static import in Rollup's ES output: `import{a as b}from"./x.js"`, `import"./x.js"`, `export{a}from"./x.js"`.
// A dynamic `import("./x.js")` has a parenthesis before the quote, so it never matches.
const STATIC_IMPORT = /(?:\bfrom|\bimport)\s*["'](\.{1,2}\/[^"'\s]+?\.js)["']/g

/**
 * The JS the app loads at start: the module scripts and modulepreload links of `<dir>/index.html`, then every file
 * they import statically, recursively. Names are relative to `dir`.
 */
function startupOf(dir) {
  const html = path.join(dir, 'index.html')
  if (!fs.existsSync(html)) {
    console.error(`No ${html}: run \`vite build\` first.`)
    process.exit(2)
  }
  const text = fs.readFileSync(html, 'utf8')
  const roots = [
    ...[...text.matchAll(/<script\b[^>]*\btype=["']module["'][^>]*\bsrc=["']([^"']+)["']/g)].map(m => m[1]),
    ...[...text.matchAll(/<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+)["']/g)].map(m => m[1]),
  ]
  if (roots.length === 0) {
    console.error(`::error::${html} names no module script: the startup JS cannot be measured.`)
    process.exit(2)
  }
  const seen = new Set()
  const queue = roots.map(src => path.normalize(src.replace(/^\//, '')))
  while (queue.length > 0) {
    const rel = queue.shift()
    if (seen.has(rel) || rel.startsWith('..')) continue
    if (!fs.existsSync(path.join(dir, rel))) {
      console.error(`::error::${rel} is loaded at start but is not in ${dir}: the startup JS cannot be measured.`)
      process.exit(2)
    }
    seen.add(rel)
    for (const m of fs.readFileSync(path.join(dir, rel), 'utf8').matchAll(STATIC_IMPORT)) {
      queue.push(path.normalize(path.join(path.dirname(rel), m[1])))
    }
  }
  return [...seen].map(name => ({ name, bytes: bytesOf(path.join(dir, name)) }))
}

/** The JS and CSS Vite emitted into `<dir>/assets`, the JS split into what loads at start and what loads lazily. */
function assetsOf(dir) {
  const assets = path.join(dir, 'assets')
  if (!fs.existsSync(assets)) {
    console.error(`No ${assets}: run \`vite build\` first.`)
    process.exit(2)
  }
  const files = fs.readdirSync(assets).map(name => ({ name: path.join('assets', name), bytes: bytesOf(path.join(assets, name)) }))
  const startup = startupOf(dir)
  const atStart = new Set(startup.map(f => f.name))
  const js = files.filter(f => f.name.endsWith('.js'))
  return {
    startup,
    lazy: js.filter(f => !atStart.has(f.name)),
    allJs: js,
    css: files.filter(f => f.name.endsWith('.css')),
  }
}

const { startup, lazy, allJs, css } = assetsOf(dist)
const startupBytes = sum(startup)
const budgetBytes = Math.round(budgetMiB * 1024 * 1024)
let failed = false

for (const f of [...startup].sort((a, b) => b.bytes - a.bytes)) console.log(`  start  ${f.name}  ${f.bytes} bytes`)
for (const f of [...lazy].sort((a, b) => b.bytes - a.bytes)) console.log(`  lazy   ${f.name}  ${f.bytes} bytes`)
for (const f of css) console.log(`  css    ${f.name}  ${f.bytes} bytes`)
console.log(`[perf] bundle.rendererStartupJs=${startupBytes} bytes (budget ${budgetBytes} bytes = ${budgetMiB} MiB)`)
console.log(`[perf] bundle.rendererLazyJs=${sum(lazy)} bytes in ${lazy.length} chunk(s) (each at most ${LAZY_CHUNK_BUDGET_BYTES} bytes)`)
console.log(`[perf] bundle.rendererJs=${sum(allJs)} bytes (all of dist/assets; not budgeted)`)
console.log(`[perf] bundle.rendererCss=${sum(css)} bytes`)

if (startupBytes > budgetBytes) {
  console.error(`::error::The renderer JavaScript loaded at start is ${(startupBytes / 1024 / 1024).toFixed(3)} MiB, over the ${budgetMiB} MiB budget. Lazy-load the new screen or dependency (React.lazy / import()), or raise the budget in scripts/check-bundle-size.mjs with a reason.`)
  failed = true
}
for (const f of lazy) {
  if (f.bytes > LAZY_CHUNK_BUDGET_BYTES) {
    console.error(`::error::The lazily loaded chunk ${f.name} is ${f.bytes} bytes, over the ${LAZY_CHUNK_BUDGET_BYTES} bytes one lazy chunk may have. A dependency this big is the owner's decision (dist/vendor/ below, testing.md "Performance baselines").`)
    failed = true
  }
}

// Growth over the pull request's base (CI builds the base commit in the same job, same toolchain), on the startup JS.
if (options.has('--base')) {
  const base = assetsOf(options.get('--base'))
  const baseBytes = sum(base.startup)
  const growth = startupBytes - baseBytes
  const limit = maxGrowthKb * 1000
  console.log(`[perf] bundle.rendererStartupJsGrowth=${growth} bytes (base ${baseBytes} bytes; limit ${limit} bytes = ${maxGrowthKb} KB)`)
  console.log(`[perf] bundle.rendererJsGrowth=${sum(allJs) - sum(base.allJs)} bytes (all of dist/assets; not limited)`)
  if (growth > limit) {
    console.error(`::error::This change grows the renderer JavaScript loaded at start by ${(growth / 1000).toFixed(1)} KB, over the ${maxGrowthKb} KB a pull request may add. Lazy-load what is new, or split the change; the owner decides an exception (testing.md "Performance baselines").`)
    failed = true
  }
}

// Files loaded on demand only (dist/vendor/), each with its own budget; nothing else may be there.
// 2026-11-28: the in-place document editor (Milkdown 7.23.0 + the write-back, src/features/editor/milkdownSurface.ts,
// 358 KB / gzip 112 KB) is imported only when a Markdown document is first shown in place (files-and-editor.md
// "Editing a document in place"); ~20 % room for its next pull requests (the selection bubble, 「/」, images).
const ON_DEMAND_VENDOR = [
  { prefix: 'mermaid.tiny-', budgetBytes: 3_100_000, what: 'mermaid for a reply\'s diagrams (@mermaid-js/tiny)' },
  { prefix: 'milkdownSurface-', budgetBytes: 430_000, what: 'the in-place document editor (@milkdown/* 7.23.0)' },
]
const vendorDir = path.join(dist, 'vendor')
const vendorFiles = fs.existsSync(vendorDir) ? fs.readdirSync(vendorDir) : []
for (const name of vendorFiles) {
  const bytes = fs.statSync(path.join(vendorDir, name)).size
  const entry = ON_DEMAND_VENDOR.find(e => name.startsWith(e.prefix))
  if (!entry) {
    console.error(`::error::dist/vendor/${name} is not a listed on-demand file. The renderer's code belongs in dist/assets (counted above); list a file here only with the owner's agreement.`)
    failed = true
    continue
  }
  console.log(`[perf] bundle.onDemand.${entry.prefix.replace(/[-.]+$/, '')}=${bytes} bytes (budget ${entry.budgetBytes} bytes; ${entry.what})`)
  if (bytes > entry.budgetBytes) {
    console.error(`::error::dist/vendor/${name} is ${bytes} bytes, over its ${entry.budgetBytes} byte budget.`)
    failed = true
  }
}

if (failed) process.exit(1)
