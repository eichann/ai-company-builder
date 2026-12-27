#!/usr/bin/env node
// "Does the app do the same on Windows as on a Mac?", answered by the app's own tests (client/tests, client/src and the
// sync harness and those that open a real window), each test counted by its name.
//
//   node .github/scripts/os-parity.mjs run --group client|sync|window [--part 1/2] [--only a.test.ts,b.test.ts] --out <dir>
//       runs them, one file per process, and writes <dir>/results.json. Red only when it could not run them.
//   node .github/scripts/os-parity.mjs check --results <dir>
//       holds Windows' results against windows-parity.json: a test that did not pass and is not listed is red, and so
//       is a listed one that passes ("take it off the list") or that no longer exists, and a file that was not run.
//       A skipped test did not pass.
//   node .github/scripts/os-parity.mjs compare --mac <dir> --windows <dir>
//       of the tests that pass on the Mac, how many pass on Windows: one line.
//   node .github/scripts/os-parity.mjs shrinks --base <commit>
//       the list only shrinks: against `commit` nothing was added, but what a Windows computer cannot have and the tests
//       of a file that `commit` ran on Windows in no group (its own GROUPS say which); and no file stops being run.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientDir = path.join(here, '..', '..', 'client')
const LIST = path.join(here, 'windows-parity.json')
/** `app`: the app itself differs; `test`: only the test is written for a Mac; `not-needed`: Windows cannot or need not have it. */
const KINDS = ['app', 'test', 'not-needed']

const args = process.argv.slice(3)
const option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] }
const fail = text => { console.error(`os-parity: ${text}`); process.exit(2) }

// ---- the list ----

/** Stands for `count` tests of the file whose names are not written here. */
const UNNAMED = '(not named)'

/** file → test name → { kind, why }, and UNNAMED → { kind, why, count } */
export function readList(text) {
  const byFile = new Map()
  for (const [file, entries] of Object.entries(JSON.parse(text))) {
    const tests = new Map()
    for (const { kind, why, tests: names, count } of entries) {
      if (count > 0 && !names && why && KINDS.includes(kind) && !tests.has(UNNAMED)) { tests.set(UNNAMED, { kind, why, count }); continue }
      if (!KINDS.includes(kind) || !why || !Array.isArray(names) || names.length === 0) throw new Error(`${file}: each entry has a kind (${KINDS.join(', ')}), a why and its tests' names (one may have a count instead)`)
      for (const name of names) {
        if (tests.has(name)) throw new Error(`${file} lists a test twice: ${name}`)
        tests.set(name, { kind, why })
      }
    }
    byFile.set(file, tests)
  }
  return byFile
}

// ---- results ----

const readResults = files => files.flatMap(f => JSON.parse(fs.readFileSync(f, 'utf-8')))
/** The test names of one file's result → whether it passed (two tests of one name: both must). */
function outcomes({ tests }) {
  const passed = new Map()
  for (const t of tests) passed.set(t.name, (passed.get(t.name) ?? true) && t.status === 'passed')
  return passed
}

/** `new`: something does not pass that the list does not know; `not-run`: a file gave no result; `list`: only the list has to change. */
const KINDS_OF_PROBLEM = ['new', 'not-run', 'list']

/**
 * What is wrong between Windows' results and the list, `files` being all that had to run; [] when they agree.
 * Told in the order of KINDS_OF_PROBLEM: a name to look at is never below hundreds of files that did not run.
 */
export function problemsOf(results, list, exists, files) {
  const problems = []
  const tell = (kind, file, text, name = text) => problems.push({ kind, file, text: `${text}: ${file}${name === text ? '' : ` > ${name}`}`, name })
  const ran = new Set(results.map(r => r.file))
  for (const file of files) if (!ran.has(file)) tell('not-run', file, 'was not run on Windows')
  for (const file of list.keys()) if (!exists(file)) tell('list', file, 'is listed but is gone, take it off the list')
  for (const result of results) {
    const listed = list.get(result.file) ?? new Map()
    const passed = outcomes(result)
    const unlisted = [...passed].filter(([name, ok]) => !ok && !listed.has(name)).map(([name]) => name)
    const count = listed.get(UNNAMED)?.count ?? 0
    // Told whatever the list allows: what it would have run is not known.
    if (result.broke) tell('new', result.file, 'does not pass on Windows', `(the file itself) ${result.broke}`)
    if (count > 0 && (unlisted.length > count || (!result.broke && unlisted.length < count))) tell(unlisted.length > count ? 'new' : 'list', result.file, `${unlisted.length} tests not named in the list do not pass on Windows, and the list says ${count}`)
    for (const [name, ok] of passed) {
      if (!ok && count === 0 && !listed.has(name)) tell('new', result.file, 'does not pass on Windows and is not listed', name)
      if (ok && listed.has(name)) tell('list', result.file, 'passes on Windows now, take it off the list', name)
    }
    // A file that broke may have ended before the listed test: its break is told above.
    if (!result.broke) for (const name of listed.keys()) if (name !== UNNAMED && !passed.has(name)) tell('list', result.file, 'is listed but no test has that name', name)
  }
  return problems.sort((a, b) => KINDS_OF_PROBLEM.indexOf(a.kind) - KINDS_OF_PROBLEM.indexOf(b.kind))
}

/** The run's page: the new failures by name at the top, then what the list has to change for. Names stand in a block as they are. */
export function pageOf(problems, list) {
  const left = [...list.values()].flatMap(tests => [...tests.values()]).reduce((n, { count = 1 }) => n + count, 0)
  const oneLine = text => text.replace(/\s+/g, ' ')
  const block = lines => ['~~~~text', ...lines, '~~~~'].join('\n')
  const [news, notRun, others] = KINDS_OF_PROBLEM.map(kind => problems.filter(p => p.kind === kind))
  const files = [...new Set(news.map(p => p.file))]
  return [
    news.length === 0 ? '## 一覧に無い失敗は、流した中にはありません' : `## Windows で通らない、一覧に無い試験：${news.length} 件`,
    ...(news.length === 0 ? [] : [block(files.flatMap(file => [file, ...news.filter(p => p.file === file).map(p => `  - ${oneLine(p.name)}`)]))]),
    ...(notRun.length === 0 ? [] : [`### 結果が無いファイル：${notRun.length} 件（流しが途中で止まったかもしれません）`, block(notRun.map(p => p.file))]),
    ...(others.length === 0 ? [] : [`### 一覧（windows-parity.json）を直す所：${others.length} 件`, block(others.map(p => oneLine(p.text)))]),
    `一覧に載っている、まだ通らない試験：${left} 本`,
  ].join('\n\n')
}

/** Of the tests that pass on the Mac (`mac`), how many pass on Windows. */
export function comparison(mac, windows) {
  const onWindows = new Map(windows.map(r => [r.file, outcomes(r)]))
  let total = 0, same = 0
  for (const result of mac) {
    for (const [name, ok] of outcomes(result)) {
      if (!ok) continue
      total++
      if (onWindows.get(result.file)?.get(name)) same++
    }
  }
  return { total, same }
}

/**
 * What `after` lists that `before` did not, but what a Windows computer cannot or need not have, and the tests of a file
 * outside `ran`: `before`'s version never ran it on Windows, so what it says there was not known.
 */
export function added(before, after, ran) {
  return [...after].filter(([file]) => ran.has(file) || before.has(file)).flatMap(([file, tests]) => [...tests]
    .filter(([name, { kind, count = 1 }]) => kind !== 'not-needed' && !(count <= (before.get(file)?.has(name) ? before.get(file).get(name).count ?? 1 : 0))).map(([name]) => `${file} > ${name}`))
}

// ---- the files ----

const walk = dir => fs.readdirSync(path.join(clientDir, dir), { withFileTypes: true }).flatMap(e => {
  const rel = `${dir}/${e.name}`
  return e.isDirectory() ? walk(rel) : e.name.endsWith('.test.ts') ? [rel] : []
})
const inDir = dir => fs.readdirSync(path.join(clientDir, dir)).filter(f => f.endsWith('.test.ts')).map(f => `${dir}/${f}`)
const windowed = f => f.endsWith('-electron.test.ts')
const GROUPS = {
  client: () => [...inDir('tests'), ...walk('src')].filter(f => !windowed(f)).sort(),
  sync: () => inDir('tests/sync').sort(),
  /** One at a time: side by side, windows take the keyboard from each other. */
  window: () => inDir('tests').filter(windowed).sort(),
}
const filesOf = groups => new Set(Object.values(groups).flatMap(files => files()))
/**
 * The files another version of this script (`source`) runs, of those here now: its own GROUPS are asked, beside this
 * checkout's client/. A version that has none, or runs nothing, throws: never "nothing was run before".
 */
export async function filesRunBy(source) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'os-parity-')))
  try {
    const file = path.join(dir, '.github', 'scripts', 'os-parity.mjs')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.symlinkSync(clientDir, path.join(dir, 'client'), 'junction')
    fs.writeFileSync(file, `${source}\nexport { GROUPS as groupsAsked }\n`)
    const files = filesOf((await import(pathToFileURL(file).href)).groupsAsked)
    if (files.size === 0) throw new Error('that version runs no file')
    return files
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
/** Minutes a file may take before it is stopped and told as not ended. */
const MINUTES = { client: 6, sync: 30, window: 25 }

// ---- run ----

const tsx = () => pathToFileURL(createRequire(path.join(clientDir, 'package.json')).resolve('tsx')).href
const reporter = pathToFileURL(path.join(here, 'test-lines-reporter.mjs')).href

function runFile(file, out, minutes) {
  return new Promise(resolve => {
    const lines = path.join(out, `${file.replaceAll('/', '__')}.jsonl`)
    const child = spawn(process.execPath, ['--import', tsx(), `--test-reporter=${reporter}`, `--test-reporter-destination=${lines}`, file],
      { cwd: clientDir, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    let log = '', late = false
    for (const stream of [child.stdout, child.stderr]) stream.on('data', d => { log = (log + d).slice(-20_000) })
    const started = Date.now()
    const timer = setTimeout(() => {
      late = true
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'])
      else try { process.kill(-child.pid, 'SIGKILL') } catch { /* it ended just now */ }
    }, minutes * 60_000)
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      // What the file left running may hold its output open: not waited for.
      setTimeout(() => {
        child.stdout.destroy(); child.stderr.destroy()
        const tests = fs.existsSync(lines) ? fs.readFileSync(lines, 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
        fs.rmSync(lines, { force: true })
        const broke = late ? `did not end in ${minutes} minutes`
          : code !== 0 && !tests.some(t => t.status === 'failed') ? `ended with ${code ?? signal}`
            : tests.length === 0 ? 'ran no test' : null
        resolve({ file, seconds: Math.round((Date.now() - started) / 1000), tests, ...(broke ? { broke, log } : {}) })
      }, 200)
    })
  })
}

async function run() {
  const group = option('--group')
  if (!GROUPS[group]) fail('run --group client|sync|window')
  const all = GROUPS[group]()
  const only = option('--only')?.split(',').filter(Boolean)
  const unknown = only?.filter(f => !all.includes(f)) ?? []
  if (unknown.length > 0) fail(`not in ${group}: ${unknown.join(', ')}`)
  const [n, of] = (option('--part') ?? '1/1').split('/').map(Number)
  const files = (only ?? all).filter((_, i) => i % of === n - 1)
  const out = path.resolve(option('--out') ?? fail('--out <dir>'))
  fs.mkdirSync(out, { recursive: true })
  const queue = [...files], results = []
  // Written as it goes: a job cut off half-way still says what it found.
  const save = () => fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results))
  await Promise.all(Array.from({ length: group === 'window' ? 1 : Math.min(files.length, os.availableParallelism()) }, async () => {
    for (let file; (file = queue.shift());) {
      const r = await runFile(file, out, MINUTES[group])
      results.push(r)
      const count = status => r.tests.filter(t => t.status === status).length
      console.log(`${file}: ${count('passed')} passed, ${count('failed')} failed, ${count('skipped')} skipped, ${r.seconds} s${r.broke ? `; ${r.broke}` : ''}`)
      save()
    }
  }))
  // A file that did other than expected runs once more, alone: a time limit missed on a busy computer is no difference.
  const list = process.platform === 'win32' ? readList(fs.readFileSync(LIST, 'utf-8')) : new Map()
  for (const [i, first] of results.entries()) {
    if (first.broke?.startsWith('did not end') || problemsOf([first], new Map([[first.file, list.get(first.file) ?? new Map()]]), () => true, []).length === 0) continue
    results[i] = await runFile(first.file, out, MINUTES[group])
    console.log(`${first.file}: ran once more, alone: ${results[i].tests.filter(t => t.status === 'failed').length} failed`)
    save()
  }
}

const resultFiles = dir => fs.readdirSync(dir, { recursive: true }).filter(f => path.basename(f) === 'results.json').map(f => path.join(dir, f))
const say = text => {
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n\n`)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const command = process.argv[2]
  if (command === 'run') await run()
  else if (command === 'check') {
    const list = readList(fs.readFileSync(LIST, 'utf-8'))
    const problems = problemsOf(readResults(resultFiles(option('--results'))), list,
      f => fs.existsSync(path.join(clientDir, f)), [...filesOf(GROUPS)])
    // GitHub shows ten of these above the page: the new failures are first.
    for (const p of problems) console.log(`::error::${p.text.replaceAll('%', '%25').replace(/\s+/g, ' ')}`)
    say(pageOf(problems, list))
    if (problems.length > 0) process.exit(1)
  } else if (command === 'compare') {
    const mac = readResults(resultFiles(option('--mac')))
    const { total, same } = comparison(mac, readResults(resultFiles(option('--windows'))))
    if (total === 0) fail('no test passed on the Mac: nothing to compare')
    say(`**Mac で通る試験 ${total} 本のうち、Windows で通る ${same} 本（${(Math.floor((same / total) * 1000) / 10).toFixed(1)}%）**`)
  } else if (command === 'shrinks') {
    const base = option('--base')
    const before = spawnSync('git', ['show', `${base}:.github/scripts/windows-parity.json`], { cwd: here, encoding: 'utf-8' })
    if (before.status !== 0) { console.log('No list before this change.'); process.exit(0) }
    const script = spawnSync('git', ['show', `${base}:.github/scripts/os-parity.mjs`], { cwd: here, encoding: 'utf-8' })
    if (script.status !== 0) fail(`${base} has a list, but no script that says what it ran`)
    const ran = await filesRunBy(script.stdout), runs = filesOf(GROUPS)
    const left = [...ran].filter(f => !runs.has(f))
    for (const f of left) console.log(`::error::ran on Windows before this change, and would not any more: ${f}`)
    const more = added(readList(before.stdout), readList(fs.readFileSync(LIST, 'utf-8')), ran)
    for (const a of more) console.log(`::error::the list only shrinks; make this one pass on Windows instead: ${a}`)
    if (more.length + left.length > 0) process.exit(1)
  } else fail('run, check, compare or shrinks')
}
