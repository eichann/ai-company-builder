#!/usr/bin/env node
// 「試し場」: a branch's app and server next to the installed app, without a release build
// (staging/README.md). Practice company and practice services of the staging kit; server from source,
// no Docker; everything under ~/acb-try.
//
//   pnpm try <branch> [--admin] [--fresh] [--keep-data] [--no-app]
//   pnpm try open | stop | reset | delete | status | sites open
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertKitHome, createLogger, ensurePrivateDir, kitPaths, loadAccounts, portalPractice, prepareSecrets, writePrivateFile } from '../lib/kit.mjs'
import {
  MIN_FREE_BYTES, PORTS, adminEnv, appArgs, appEnv, assertNoLinksOut, assertRoot, copyTool, fakesEnv, isOurs, needsFreshData,
  publicUrlOf, serverEnv, trialPaths, trialRoot, whySitesStayClosed, writeLaunchers,
} from './lib.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const root = trialRoot()
const p = kitPaths(root)
const t = trialPaths(root)
const nodeDir = path.dirname(process.execPath)
const logger = createLogger()
const say = (...a) => logger.log(...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const args = process.argv.slice(2)
const flags = new Set(args.filter(a => a.startsWith('--')))
const words = args.filter(a => !a.startsWith('--'))

// The seed's git (and the clone below) must not read the person's git settings, hooks or credential helpers.
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
}).trim()
const tryGit = (cwd, ...a) => { try { return git(cwd, ...a) } catch { return null } }

function run(cmd, a, cwd) {
  const r = spawnSync(cmd, a, { cwd, stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`${cmd} ${a.join(' ')} が失敗しました`)
}

const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback } }
const state = () => readJson(t.tryState, {})
const saveState = next => writePrivateFile(t.tryState, JSON.stringify(next, null, 2) + '\n')

// ------------------------------------------------------------------ processes

const ps = a => spawnSync('ps', a, { encoding: 'utf8', env: { ...process.env, LANG: 'C', LC_ALL: 'C' } }).stdout?.trim() ?? ''
const processOf = pid => {
  const started = ps(['-p', String(pid), '-o', 'lstart='])
  return started ? { started, command: ps(['-p', String(pid), '-o', 'command=']) } : null
}
const cwdOf = pid => /^n(.*)$/m.exec(spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' }).stdout ?? '')?.[1]
const membersOf = pgid => ps(['-axo', 'pid=,pgid=,command=']).split('\n')
  .map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
  .filter(m => m && Number(m[2]) === pgid)
  .map(m => ({ pid: Number(m[1]), command: m[3], cwd: cwdOf(Number(m[1])) }))

const recordFile = name => path.join(p.run, `${name}.json`)
const groupAlive = pid => { try { process.kill(-pid, 0); return true } catch { return false } }

function ours(name) {
  const record = readJson(recordFile(name), null)
  if (!record || !Number.isInteger(record.pid) || record.pid <= 1 || !groupAlive(record.pid)) return null
  const leader = processOf(record.pid)
  return isOurs(record, { root, leader, members: leader ? [] : membersOf(record.pid) }) ? record : null
}

/** Start in its own process group, so that stopping it takes its children and nothing else. */
function start(name, cmd, a, { cwd, env }) {
  fs.mkdirSync(p.logs, { recursive: true })
  const out = fs.openSync(path.join(p.logs, `${name}.log`), 'w', 0o600)
  const child = spawn(cmd, a, { cwd, env, detached: true, stdio: ['ignore', out, out] })
  child.unref()
  fs.closeSync(out)
  writePrivateFile(recordFile(name), JSON.stringify({ pid: child.pid, started: processOf(child.pid)?.started ?? null }))
  return child.pid
}

async function stop(name) {
  const record = ours(name)
  if (record) {
    try { process.kill(-record.pid, 'SIGTERM') } catch { /* gone */ }
    for (let i = 0; i < 30 && groupAlive(record.pid); i++) await sleep(500)
    if (groupAlive(record.pid) && ours(name)) { try { process.kill(-record.pid, 'SIGKILL') } catch { /* gone */ } }
  }
  fs.rmSync(recordFile(name), { force: true })
}

const PARTS = ['app', 'admin', 'server', 'fakes']
async function stopAll() {
  for (const name of PARTS) await stop(name)
}

const listening = port => new Promise(resolve => {
  const sock = net.connect({ host: '127.0.0.1', port })
  sock.once('connect', () => { sock.destroy(); resolve(true) })
  sock.once('error', () => resolve(false))
  sock.setTimeout(1000, () => { sock.destroy(); resolve(false) })
})

/** After stopAll: a port still answering is somebody else's, and the trial must not talk to it. */
async function assertPortsFree() {
  for (const port of Object.values(PORTS)) {
    if (await listening(port)) throw new Error(`ポート ${port} をほかのプログラムが使っているため、始めません（lsof -nP -iTCP:${port}）`)
  }
}

async function waitFor(check, name, seconds) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await check()) return
    if (!ours(name)) break
    await sleep(500)
  }
  throw new Error(`${name} が起動しませんでした（${path.join(p.logs, `${name}.log`)} を見てください）`)
}
const answers = url => async () => { try { return (await fetch(url, { signal: AbortSignal.timeout(20_000) })).ok } catch { return false } }

// ------------------------------------------------------------------ checkout and build

function refuseSecretsInCheckout() {
  for (const dir of ['', 'server', 'client', 'admin']) {
    const at = path.join(t.app, dir)
    const found = fs.existsSync(at) ? fs.readdirSync(at).find(n => /^\.env(\..+)?$/.test(n) && !n.endsWith('.example')) : null
    if (found) throw new Error(`${path.join(at, found)} があるため、止めました（試し場には本物の鍵を置きません）`)
  }
}

/** The branch's commit: this computer's branch or origin's, whichever is ahead. */
function commitOf(branch) {
  if (!/^[\p{L}\p{N}._/-]+$/u.test(branch) || branch.startsWith('-') || branch.includes('..')) throw new Error(`枝の名前ではありません: ${branch}`)
  tryGit(repo, 'fetch', '--quiet', 'origin', 'main')
  tryGit(repo, 'fetch', '--quiet', 'origin', branch)
  const at = ref => tryGit(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)
  const local = at(`refs/heads/${branch}`)
  const remote = at(`refs/remotes/origin/${branch}`)
  if (local && remote) return tryGit(repo, 'merge-base', '--is-ancestor', local, remote) === null ? local : remote
  const sha = local ?? remote ?? (/^[0-9a-f]{7,40}$/.test(branch) ? at(branch) : null)
  if (!sha) throw new Error(`枝が見つかりません: ${branch}`)
  return sha
}

/** One checkout for every branch (a local clone shares the objects, so it costs little). */
function checkout(sha) {
  if (!fs.existsSync(path.join(t.app, '.git'))) {
    const common = path.resolve(repo, git(repo, 'rev-parse', '--git-common-dir'))
    run('git', ['clone', '--quiet', '--no-checkout', common, t.app], root)
  }
  git(t.app, 'fetch', '--quiet', repo, '+refs/heads/*:refs/remotes/src/*', '+refs/remotes/origin/*:refs/remotes/up/*')
  git(t.app, '-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--force', '--detach', sha)
  git(t.app, 'clean', '-qfd')
  refuseSecretsInCheckout()
}

function electronBinary() {
  const pkg = createRequire(path.join(t.app, 'client', 'package.json')).resolve('electron/package.json')
  return path.join(path.dirname(pkg), 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
}

function build(sha) {
  const s = state()
  const deps = git(t.app, 'rev-parse', 'HEAD:pnpm-lock.yaml')
  if (s.deps !== deps || !fs.existsSync(path.join(t.app, 'node_modules'))) {
    say('依存パッケージを入れています…')
    run('pnpm', ['install', '--frozen-lockfile'], t.app)
    saveState({ ...state(), deps })
  }
  const client = path.join(t.app, 'client')
  if (!fs.existsSync(electronBinary())) run('npx', ['install-electron'], client)
  if (state().builtCommit !== sha || !fs.existsSync(path.join(client, 'dist-electron', 'main.js'))) {
    say('アプリを組み立てています…')
    saveState({ ...state(), builtCommit: null })
    spawnSync(process.execPath, ['scripts/build-speech.mjs'], { cwd: client, stdio: 'ignore' }) // voice input; the app works without it
    run('npx', ['vite', 'build'], client)
    saveState({ ...state(), builtCommit: sha })
  }
}

// ------------------------------------------------------------------ the practice company

function wipeData() {
  assertRoot(root)
  assertNoLinksOut(root)
  for (const x of [p.data, p.userdata, p.folders, p.state]) fs.rmSync(x, { recursive: true, force: true })
}

async function startServices({ admin }) {
  const url = publicUrlOf({ admin })
  const made = prepareSecrets(
    { project: 'acb-staging-try', port: PORTS.server, fakeHubspotPort: PORTS.hubspot, fakeGooglePort: PORTS.google, fakeSlackPort: PORTS.slack, fakePortalPort: PORTS.portal },
    p, logger,
  )
  for (const dir of [t.home, t.shelf, p.userdata]) ensurePrivateDir(dir)
  fs.writeFileSync(path.join(t.home, '.gitconfig'), '', { flag: 'a' })
  const portal = portalPractice(p)
  const authSecret = fs.readFileSync(p.authSecret, 'utf8').trim()
  const server = path.join(t.app, 'server')

  start('fakes', process.execPath, ['--import', 'tsx', path.join(t.app, 'staging', 'fakes.ts')], { cwd: server, env: fakesEnv(process.env, { root, nodeDir, url, paths: p, portal }) })
  await waitFor(async () => (await Promise.all([PORTS.hubspot, PORTS.google, PORTS.slack, PORTS.portal].map(listening))).every(Boolean), 'fakes', 60)

  start('server', process.execPath, ['--import', pathToFileURL(path.join(t.tool, 'staging', 'try', 'server-preload.mjs')).href, '--import', 'tsx', 'src/index.ts'], {
    cwd: server, env: serverEnv(process.env, { root, nodeDir, url, paths: p, portal, authSecret }),
  })
  await waitFor(answers(`http://127.0.0.1:${PORTS.server}/api/config`), 'server', 120)

  if (admin) {
    const next = createRequire(path.join(t.app, 'admin', 'package.json')).resolve('next/dist/bin/next')
    start('admin', process.execPath, [next, 'dev', '-p', String(PORTS.admin), '-H', '127.0.0.1'], { cwd: path.join(t.app, 'admin'), env: adminEnv(process.env, { root, nodeDir }) })
    await waitFor(answers(`http://127.0.0.1:${PORTS.admin}/api/config`), 'admin', 180)
  }

  // The seed and its git speak only to this server, with no settings of the person's.
  process.env.GIT_CONFIG_GLOBAL = path.join(t.home, '.gitconfig')
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  const { seedStaging } = await import(pathToFileURL(path.join(t.app, 'staging', 'seed.mjs')).href)
  const res = await seedStaging({ base: url, paths: p, logger, hubspotKey: made.hubspotKey })
  for (const n of res.notes) say(`メモ: ${n}`)
  return url
}

function launchApp(url, { sitesOpen = false } = {}) {
  writePrivateFile(path.join(p.userdata, 'config.json'), JSON.stringify({ ...readJson(path.join(p.userdata, 'config.json'), {}), serverUrl: url }, null, 2) + '\n')
  start('app', electronBinary(), appArgs({ root }), {
    cwd: path.join(t.app, 'client'),
    env: appEnv(process.env, { root, home: os.homedir(), nodeDir, url, branch: state().branch, sitesOpen }),
  })
}

/** Passwords of the made-up people, shown only to a person at a terminal (never into an agent's log). */
function showAccounts(url) {
  say(`\n試し場: ${url}（枝: ${state().branch}・版 ${state().commit.slice(0, 9)}）`)
  say(`会社のフォルダを聞かれたら ${p.folders} を選んでください。`)
  if (!process.stdout.isTTY) return say(`ログインは ${p.accounts}`)
  for (const [email, a] of loadAccounts(p.accounts)) process.stdout.write(`  ${email}\t${a.password}\t${a.role}\n`)
}

// ------------------------------------------------------------------ commands

/** One run at a time: two would switch the checkout and the data under each other. */
function lock() {
  fs.mkdirSync(p.run, { recursive: true })
  const file = path.join(p.run, 'lock')
  const holder = Number(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : NaN)
  if (Number.isInteger(holder) && processOf(holder)?.command.includes('try.mjs')) throw new Error(`ほかの pnpm try が動いています（pid ${holder}）`)
  fs.rmSync(file, { force: true })
  fs.writeFileSync(file, String(process.pid), { flag: 'wx' })
  process.on('exit', () => fs.rmSync(file, { force: true }))
}

async function confirm(word, message) {
  if (flags.has('--yes') && word !== 'open') return true
  if (!process.stdin.isTTY) { say(`${message}\n確認できないため止めました。`); return false }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(`${message}\nよろしければ ${word} と入力してください: `)
  rl.close()
  return answer.trim() === word
}

async function bring({ fresh = false, sitesOpen = false }) {
  const s = state()
  const fingerprint = git(t.app, 'rev-parse', 'HEAD:server/src/db', 'HEAD:server/package.json')
  await stopAll()
  await assertPortsFree()
  if (needsFreshData({ recorded: s.fingerprint, fingerprint, fresh, keep: flags.has('--keep-data') })) {
    if (s.fingerprint) say('練習用の会社を作り直します（アプリはもう一度ログインします）。')
    saveState({ ...state(), fingerprint: null, ready: false })
    wipeData()
  }
  let url
  try {
    url = await startServices({ admin: s.admin })
    saveState({ ...state(), fingerprint, ready: true })
    if (!flags.has('--no-app')) launchApp(url, { sitesOpen })
  } catch (err) {
    await stopAll()
    throw err
  }
  showAccounts(url)
  say(flags.has('--no-app') ? 'アプリは開いていません（--no-app）。' : 'アプリを開きました。')
}

async function tryBranch(branch) {
  const sha = commitOf(branch)
  await stopAll()
  checkout(sha)
  saveState({ ...state(), branch, commit: sha, ready: false, admin: flags.has('--admin') })
  build(sha)
  copyTool(repo, t.tool)
  writeLaunchers(root, process.execPath)
  await bring({ fresh: flags.has('--fresh') })
  say(`ダブルクリックで使う物: ${root}`)
}

function assertReady() {
  const s = state()
  if (!s.commit || s.builtCommit !== s.commit) throw new Error('まだ試し場ができていません（pnpm try <枝>）')
}

async function openSites() {
  assertReady()
  const s = state()
  const why = whySitesStayClosed({
    state: s,
    head: tryGit(t.app, 'rev-parse', 'HEAD'),
    dirty: git(t.app, 'status', '--porcelain', '--untracked-files=no') !== '',
    merged: tryGit(t.app, 'merge-base', '--is-ancestor', 'HEAD', 'refs/remotes/up/main') !== null,
  })
  if (why) throw new Error(`本物のサイトは開けません。${why}`)
  const ok = await confirm('open', '本物のサイトも開けるようにして開きます。そこで送った物は本物です（止めると閉じます）。')
  if (ok) await bring({ sitesOpen: true })
}

async function main() {
  const [cmd, sub] = words
  if (!cmd) return say('使い方: pnpm try <枝> [--admin] [--fresh] [--keep-data] [--no-app] / pnpm try open|stop|reset|delete|status|sites open')
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major < 22 || (major === 22 && minor < 12)) throw new Error('Node 22.12 以上が必要です')
  assertRoot(root)
  if (cmd === 'status') {
    const s = state()
    say(`場所: ${root}\n枝: ${s.branch ?? 'なし'} ${s.commit?.slice(0, 9) ?? ''}`)
    for (const name of PARTS) say(`${name}: ${ours(name) ? '動いています' : '止まっています'}`)
    return
  }
  ensurePrivateDir(root)
  assertNoLinksOut(root)
  lock()
  if (cmd === 'stop') { await stopAll(); return say('試し場を止めました（データは残っています）。') }
  if (cmd === 'open') { assertReady(); return bring({}) }
  if (cmd === 'reset') {
    assertReady()
    if (await confirm('reset', '練習用の会社と試しのアプリのログインを消して、作り直します。')) await bring({ fresh: true })
    return
  }
  if (cmd === 'sites' && sub === 'open') return openSites()
  if (cmd === 'delete') {
    if (!(await confirm('delete', `${root} をすべて消します。`))) return
    await stopAll()
    assertKitHome(p)
    assertNoLinksOut(root)
    fs.rmSync(root, { recursive: true, force: true })
    return say('試し場を消しました。')
  }
  const free = fs.statfsSync(root)
  if (free.bavail * free.bsize < MIN_FREE_BYTES) throw new Error('空きが 5GB 未満のため、止めました')
  // The kit's mark that this folder is the trial's: `delete` asks for it, also after a first run that failed.
  if (!fs.existsSync(p.built)) writePrivateFile(p.built, '{}\n')
  await tryBranch(cmd)
}

try {
  await main()
} catch (err) {
  console.error(logger.redact(err instanceof Error ? err.message : String(err)))
  process.exitCode = 1
}
