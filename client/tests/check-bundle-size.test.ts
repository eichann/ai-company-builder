// The renderer bundle budget counts what the app loads at start (scripts/check-bundle-size.mjs, owner decision
// 2026-11-30, testing.md "Performance baselines"): a chunk only reached through `import()` must not count, or lazy-loading
// a screen would never lower the number; a chunk the entry imports statically must count, or a static import would be a
// way around the budget; and a huge lazy chunk still fails on its own ceiling.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-bundle-size.mjs')
const root = makeTempDir('acb-bundle-size-')
after(() => removeTempDir(root))

const KB = 1024
/** A file of exactly `bytes` bytes: `code`, padded with a comment. */
const sized = (code: string, bytes: number) => code + '/*' + 'x'.repeat(bytes - code.length - 4) + '*/'

/** A fake `vite build` output: index.html loading `assets/index.js`, plus the given chunks. */
function makeDist(name: string, entryCode: string, chunks: Record<string, string>, entryBytes = 100 * KB): string {
  const dist = path.join(root, name)
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(dist, 'index.html'),
    '<!DOCTYPE html><html><head><script type="module" crossorigin src="./assets/index.js"></script></head><body></body></html>')
  fs.writeFileSync(path.join(dist, 'assets', 'index.js'), sized(entryCode, entryBytes))
  for (const [file, content] of Object.entries(chunks)) fs.writeFileSync(path.join(dist, 'assets', file), content)
  return dist
}

function check(dist: string, ...args: string[]) {
  const run = spawnSync(process.execPath, [SCRIPT, dist, ...args], { encoding: 'utf8' })
  const startup = /bundle\.rendererStartupJs=(\d+)/.exec(run.stdout)
  return { status: run.status, startup: startup ? Number(startup[1]) : NaN, out: run.stdout + run.stderr }
}

// A budget just above the 100 KB entry: 0.1 MiB = 104,857 bytes.
const BUDGET = ['--budget-mib', '0.1']

test('a chunk loaded only through import() does not count toward the startup budget', () => {
  const dist = makeDist('lazy', 'const s=()=>import("./Screen.js");export{s};', {
    'Screen.js': sized('import{a}from"./index.js";export const S=1;', 200 * KB),
  })
  const r = check(dist, ...BUDGET)
  assert.equal(r.startup, 100 * KB, r.out)
  assert.equal(r.status, 0, r.out)
})

test('a chunk the entry imports statically (also through another chunk) counts toward the startup budget', () => {
  const dist = makeDist('static', 'import{v}from"./vendor.js";import"./side.js";', {
    'vendor.js': sized('export{w as v}from"./deep.js";', 2 * KB),
    'deep.js': sized('export const w=1;', 3 * KB),
    'side.js': sized('const x=1;', 1 * KB),
    'Screen.js': sized('export const S=1;', 50 * KB),
  })
  const r = check(dist, ...BUDGET)
  assert.equal(r.startup, 106 * KB, r.out)
  assert.equal(r.status, 1, r.out)
  assert.match(r.out, /loaded at start .* over the 0\.1 MiB budget/)
})

test('a lazy chunk over its own ceiling fails even though the startup JS is within budget', () => {
  const dist = makeDist('huge-lazy', 'const s=()=>import("./Huge.js");', { 'Huge.js': sized('export const H=1;', 400_000) })
  const r = check(dist, ...BUDGET)
  assert.equal(r.startup, 100 * KB, r.out)
  assert.equal(r.status, 1, r.out)
  assert.match(r.out, /lazily loaded chunk assets[\\/]Huge\.js .* over/)
})

test('the growth guard compares the startup JS: moving code behind import() is not growth, a static import is', () => {
  const base = makeDist('base', 'export const a=1;', {})
  const split = makeDist('split', 'const s=()=>import("./New.js");', { 'New.js': sized('export const N=1;', 80 * KB) })
  assert.equal(check(split, '--base', base, '--budget-mib', '1').status, 0)
  const joined = makeDist('joined', 'import{N}from"./New.js";', { 'New.js': sized('export const N=1;', 80 * KB) })
  const r = check(joined, '--base', base, '--budget-mib', '1')
  assert.equal(r.status, 1, r.out)
  assert.match(r.out, /grows the renderer JavaScript loaded at start by 81\.9 KB/)
})
