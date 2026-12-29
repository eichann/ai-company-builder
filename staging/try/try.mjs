#!/usr/bin/env node
// 「試し場」: the app, server and admin console of a working folder, next to the installed app, without a
// release build (staging/README.md). The files as they are now, uncommitted ones too: the screen changes
// as it is saved, and the app and the server restart by themselves. Everything it keeps is in ~/acb-try.
//
//   pnpm try [<branch or folder>] [--no-app]        (nothing named: this working folder)
//   pnpm try open | stop | reset | delete | status | practice (register the practice site)
//   pnpm try ui windows|shot|text|click|type|press|press-practice|js|ask|front … [--win <id or words>]   (the open app)
//   pnpm try logs [app|server|admin|renderer|ai|practice|refused] [--lines N]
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
  PORTS, PRACTICE, URL_OF_TRIAL, adminEnv, appEnv, assertNoLinksOut, assertRoot, copyTool, dataFor, electronStandIn, fakesEnv, isOurs, listening,
  isolatedGitEnv, practiceCert, serverEnv, setDataAside, shapeOf, takeLock, trialPaths, trialRoot, writeLaunchers,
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

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim()
const tryGit = (cwd, ...a) => { try { return git(cwd, ...a) } catch { return null } }
const appGit = (...a) => execFileSync('git', ['-C', t.checkout, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: isolatedGitEnv(process.env) }).trim()

function run(cmd, a, cwd, env = process.env) {
  const r = spawnSync(cmd, a, { cwd, env, stdio: 'inherit' })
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
  writePrivateFile(recordFile(name), JSON.stringify({ pid: child.pid, started: processOf(child.pid)?.started ?? null, cwd }))
}

async function stop(name) {
  const record = ours(name)
  if (record) {
    try { process.kill(-record.pid, 'SIGTERM') } catch { /* gone */ }
    for (let i = 0; i < 30 && groupAlive(record.pid); i++) await sleep(200)
    if (groupAlive(record.pid) && ours(name)) { try { process.kill(-record.pid, 'SIGKILL') } catch { /* gone */ } }
  }
  fs.rmSync(recordFile(name), { force: true })
}

const PARTS = ['app', 'admin', 'server', 'fakes', 'practice']
async function stopAll() {
  for (const name of PARTS) await stop(name)
}

/** After stopAll: a port still answering is somebody else's, and the trial must not talk to it. */
async function assertPortsFree() {
  for (const port of Object.values(PORTS)) {
    // The renderer's Vite may bind either loopback address.
    if (await listening(port)) throw new Error(`ポート ${port} をほかのプログラムが使っているため、始めません（lsof -nP -iTCP:${port}）`)
  }
}

async function waitFor(check, name, seconds) {
  for (let i = 0; i < seconds * 5; i++) {
    if (await check()) return
    if (!ours(name)) break
    await sleep(200)
  }
  throw new Error(`${name} が起動しませんでした（${path.join(p.logs, `${name}.log`)} を見てください）`)
}
const answers = url => async () => { try { return (await fetch(url, { signal: AbortSignal.timeout(20_000) })).ok } catch { return false } }

// ------------------------------------------------------------------ the working folder

const isWorkingFolder = dir => fs.existsSync(path.join(dir, 'client', 'electron', 'main.ts')) && fs.existsSync(path.join(dir, 'server', 'src', 'index.ts'))

/** The working folder to run: the one named, the one that has the branch checked out, else the tool's own checkout of it. */
function sourceFor(name) {
  if (!name) return repo
  if (isWorkingFolder(path.resolve(name))) return path.resolve(name)
  if (!/^[\p{L}\p{N}._/-]+$/u.test(name) || name.startsWith('-') || name.includes('..')) throw new Error(`枝の名前ではありません: ${name}`)
  for (const block of git(repo, 'worktree', 'list', '--porcelain').split('\n\n')) {
    const dir = /^worktree (.*)$/m.exec(block)?.[1]
    if (dir && block.split('\n').includes(`branch refs/heads/${name}`) && isWorkingFolder(dir)) return dir
  }
  return checkoutOf(name)
}

/** One checkout for every branch nobody is working on (a local clone shares the objects, so it costs little). */
function checkoutOf(branch) {
  tryGit(repo, 'fetch', '--quiet', 'origin', branch)
  const at = ref => tryGit(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)
  const sha = at(`refs/remotes/origin/${branch}`) ?? at(`refs/heads/${branch}`)
  if (!sha) throw new Error(`枝が見つかりません: ${branch}`)
  if (!fs.existsSync(path.join(t.checkout, '.git'))) run('git', ['clone', '--quiet', '--no-checkout', path.resolve(repo, git(repo, 'rev-parse', '--git-common-dir')), t.checkout], root, isolatedGitEnv(process.env))
  appGit('fetch', '--quiet', repo, '+refs/heads/*:refs/remotes/src/*', '+refs/remotes/origin/*:refs/remotes/up/*')
  appGit('-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--force', '--detach', sha)
  appGit('clean', '-qfd')
  saveState({ ...state(), checkoutBranch: branch })
  return t.checkout
}

function electronOf(source) {
  const client = path.join(source, 'client')
  const pkg = () => path.dirname(createRequire(path.join(client, 'package.json')).resolve('electron/package.json'))
  const bin = () => path.join(pkg(), 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
  if (!fs.existsSync(bin())) run('npx', ['install-electron'], client)
  return bin()
}

/** Only what is missing: a working folder that already runs is not installed or built again. */
function prepare(source) {
  const isCheckout = source === t.checkout
  const deps = isCheckout ? appGit('rev-parse', 'HEAD:pnpm-lock.yaml') : null
  if (!fs.existsSync(path.join(source, 'node_modules', '.modules.yaml')) || (isCheckout && state().deps !== deps)) {
    say('依存パッケージを入れています（この作業場所では最初の1回だけ）…')
    run('pnpm', ['install', '--frozen-lockfile'], source)
    if (isCheckout) saveState({ ...state(), deps })
  }
  const client = path.join(source, 'client')
  if (!fs.existsSync(path.join(client, 'native', 'bin', 'acb-speech'))) spawnSync(process.execPath, ['scripts/build-speech.mjs'], { cwd: client, stdio: 'ignore' }) // voice input; the app works without it
}

const labelOf = source => {
  const branch = tryGit(source, 'rev-parse', '--abbrev-ref', 'HEAD')
  return branch && branch !== 'HEAD' ? branch : (source === t.checkout && state().checkoutBranch) || path.basename(source)
}

// ------------------------------------------------------------------ services

async function startServices(source, data) {
  const made = prepareSecrets(
    { project: 'acb-staging-try', port: PORTS.server, fakeHubspotPort: PORTS.hubspot, fakeGooglePort: PORTS.google, fakeSlackPort: PORTS.slack, fakePortalPort: PORTS.portal },
    { ...p, data: data.dir, state: data.seedState }, logger,
  )
  const portal = portalPractice(p)
  const authSecret = fs.readFileSync(p.authSecret, 'utf8').trim()
  const server = path.join(source, 'server')

  start('fakes', process.execPath, ['--import', 'tsx', path.join(source, 'staging', 'fakes.ts')], { cwd: server, env: fakesEnv(process.env, { root, nodeDir, paths: p, portal }) })
  await waitFor(async () => (await Promise.all([PORTS.hubspot, PORTS.google, PORTS.slack, PORTS.portal].map(listening))).every(Boolean), 'fakes', 60)

  const cert = practiceCert(t.practice)
  start('practice', process.execPath, [path.join(t.tool, 'staging', 'try', 'practice.mjs'), cert.keyFile, cert.certFile, path.join(p.logs, 'practice.jsonl')], { cwd: t.tool, env: { PATH: process.env.PATH ?? '' } })
  await waitFor(() => listening(PORTS.practice), 'practice', 30)

  // --watch: a saved change under the server or shared/ restarts it.
  start('server', process.execPath, ['--watch', '--import', pathToFileURL(path.join(t.tool, 'staging', 'try', 'server-preload.mjs')).href, '--import', 'tsx', 'src/index.ts'], {
    cwd: server, env: serverEnv(process.env, { root, nodeDir, dataDir: data.dir, paths: p, portal, authSecret }),
  })
  const next = createRequire(path.join(source, 'admin', 'package.json')).resolve('next/dist/bin/next')
  start('admin', process.execPath, [next, 'dev', '-p', String(PORTS.admin), '-H', '127.0.0.1'], { cwd: path.join(source, 'admin'), env: adminEnv(process.env, { root, nodeDir }) })
  await waitFor(answers(`http://127.0.0.1:${PORTS.server}/api/config`), 'server', 120)
  await waitFor(answers(`http://127.0.0.1:${PORTS.admin}/api/config`), 'admin', 180)

  // The seed's git speaks only to this server, with no settings of the person's.
  const gitEnv = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }
  Object.assign(process.env, gitEnv)
  const { seedStaging } = await import(pathToFileURL(path.join(source, 'staging', 'seed.mjs')).href)
  const res = await seedStaging({ base: URL_OF_TRIAL, paths: { ...p, data: data.dir, state: data.seedState }, logger, hubspotKey: made.hubspotKey })
  for (const k of Object.keys(gitEnv)) delete process.env[k]
  for (const n of res.notes) say(`メモ: ${n}`)
}

function launchApp(source) {
  const config = path.join(p.userdata, 'config.json')
  writePrivateFile(config, JSON.stringify({ ...readJson(config, {}), serverUrl: URL_OF_TRIAL }, null, 2) + '\n')
  electronStandIn({ root, electronDir: t.electron, real: electronOf(source), spki: practiceCert(t.practice).spki })
  const client = path.join(source, 'client')
  const vite = path.join(path.dirname(createRequire(path.join(client, 'package.json')).resolve('vite/package.json')), 'bin', 'vite.js')
  start('app', process.execPath, [vite, '--port', String(PORTS.renderer), '--strictPort'], {
    cwd: client,
    env: appEnv(process.env, { root, home: os.homedir(), nodeDir, branch: labelOf(source), electronDir: t.electron, version: readJson(path.join(client, 'package.json'), {}).version }),
  })
}

/** Passwords of the made-up people, shown only to a person at a terminal (never into an agent's log). */
function showAccounts(source) {
  say(`\n試し場: ${labelOf(source)}（${source}）`)
  say(`管理画面: ${URL_OF_TRIAL}`)
  say(`会社のフォルダを聞かれたら ${p.folders} を選んでください。`)
  if (!process.stdout.isTTY) return say(`ログインは ${p.accounts}`)
  for (const [email, a] of loadAccounts(p.accounts)) process.stdout.write(`  ${email}\t${a.password}\t${a.role}\n`)
}

// ------------------------------------------------------------------ the open app (control.cjs)

const OPTION_NAMES = { '--win': 'win', '--nth': 'nth', '--timeout': 'timeout' }

/** One request over the socket file of the running app. */
function askApp(request, socket = path.join(p.run, 'control.sock')) {
  return new Promise((resolve, reject) => {
    const client = net.connect(socket)
    let out = ''
    client.setEncoding('utf8')
    client.on('connect', () => client.write(`${JSON.stringify(request)}\n`))
    client.on('data', d => { out += d })
    client.on('error', () => reject(new Error('試しのアプリが開いていません（pnpm try で開いてください）')))
    client.on('end', () => {
      let answer
      try { answer = JSON.parse(out) } catch { return reject(new Error('試しのアプリが返事の途中で閉じました（再起動中かもしれません）')) }
      if (answer.ok) resolve(answer.result)
      else reject(new Error(answer.error))
    })
  })
}

async function ui([cmd, ...rest]) {
  const request = { cmd, args: [] }
  for (let i = 0; i < rest.length; i++) {
    const name = OPTION_NAMES[rest[i]]
    if (name) request[name] = name === 'win' ? rest[++i] : Number(rest[++i])
    else request.args.push(rest[i])
  }
  const result = await askApp(request)
  process.stdout.write(`${cmd === 'text' ? result.text : JSON.stringify(result, null, 2)}\n`)
}

const LOGS = ['app', 'server', 'admin', 'renderer', 'ai', 'practice']

/** What an AI needs to find a cause, all from inside the trial's folder. */
function showLogs(which) {
  const count = Number(args[args.indexOf('--lines') + 1]) || 80
  const linesOf = name => {
    const file = path.join(p.logs, name === 'ai' || name === 'practice' ? `${name}.jsonl` : `${name}.log`)
    try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) } catch { return [] }
  }
  const out = which === 'refused'
    // Why something was turned down: the AI's failed or denied calls, and what each part logged as a refusal.
    ? LOGS.flatMap(name => linesOf(name).filter(l => (name === 'ai' ? /"(error|kind":"output-denied)/ : /refus|denied|DENIED|PROTECTED|error|warn|断り/i).test(l)).slice(-count).map(l => `${name}: ${l}`))
    : linesOf(which).slice(-count)
  say(out.join('\n') || '（まだ何もありません）')
}

// ------------------------------------------------------------------ commands

async function bring(source) {
  const started = Date.now()
  await stopAll()
  await assertPortsFree()
  fs.rmSync(path.join(p.run, 'control.sock'), { force: true })
  for (const dir of [t.home, t.shelf, p.userdata, p.folders]) ensurePrivateDir(dir)
  const s = state()
  const data = dataFor(t.data, shapeOf(source), s.dataKey)
  if (data.from === 'copy') say('データベースの形が違う版なので、データを写して使います（サイトの登録とログインは残ります）。')
  try {
    try {
      await startServices(source, data)
    } catch (err) {
      if (data.from !== 'copy') throw err
      await stopAll()
      setDataAside(data, new Date().toISOString().replace(/[:.]/g, '-'))
      say(`写したデータではこの版のサーバーが動かないため、控えに残して練習用の会社を作り直します（${t.data}）。`)
      await startServices(source, data)
    }
    saveState({ ...state(), source, dataKey: path.basename(data.dir) })
    if (!flags.has('--no-app')) {
      launchApp(source)
      const socket = path.join(p.run, 'control.sock')
      await waitFor(async () => Boolean(await askApp({ cmd: 'ping' }, socket).catch(() => null)), 'app', 300)
      if (flags.has('--front')) await askApp({ cmd: 'front' }, socket)
    }
  } catch (err) {
    await stopAll()
    throw err
  }
  showAccounts(source)
  say(`${flags.has('--no-app') ? 'アプリは開いていません（--no-app）' : 'アプリを開いています'}（${Math.round((Date.now() - started) / 1000)}秒）。`)
}

async function confirm(message) {
  if (flags.has('--yes')) return true
  if (!process.stdin.isTTY) { say(`${message}\n確認できないため止めました。`); return false }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(`${message}\nよろしければ y を押して Enter: `)
  rl.close()
  return answer.trim().toLowerCase() === 'y'
}

function lastSource() {
  const { source } = state()
  if (!source || !isWorkingFolder(source)) throw new Error('前に使った作業場所がありません。pnpm try で作り直してください。')
  return source
}

async function main() {
  const [cmd] = words
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (args[0] === 'ui') return ui(args.slice(1))
  if (cmd === 'logs') return showLogs(words[1] ?? 'app')
  if (cmd === 'help' || flags.has('--help')) return say('使い方: pnpm try [<枝かフォルダ>] [--no-app] / pnpm try open|stop|reset|delete|status|ui|logs（staging/README.md）')
  if (major < 22 || (major === 22 && minor < 12)) throw new Error('Node 22.12 以上が必要です')
  assertRoot(root)
  if (cmd === 'status') {
    say(`場所: ${root}\n作業場所: ${state().source ?? 'なし'}`)
    for (const name of PARTS) say(`${name}: ${ours(name) ? '動いています' : '止まっています'}`)
    return
  }
  ensurePrivateDir(root)
  await takeLock()
  // Stopping comes before every check of the folder: nothing may keep a running trial from being stopped.
  if (cmd === 'stop') { await stopAll(); return say('試し場を止めました（データは残っています）。') }
  assertNoLinksOut(root)
  // Registering talks to the running trial only, as its owner would in the admin console; nothing is restarted.
  if (cmd === 'practice') {
    if (!ours('server')) throw new Error('試し場が動いていません（pnpm try で開いてください）')
    const { registerPractice } = await import('./register.mjs')
    await registerPractice({ base: URL_OF_TRIAL, host: PRACTICE.host, accounts: loadAccounts(p.accounts) })
    return say(`練習用のサイトを登録しました: https://${PRACTICE.host}/`)
  }
  if (cmd === 'open') { const source = lastSource(); prepare(source); copyTool(repo, t.tool); return bring(source) }
  if (cmd === 'reset') {
    const source = lastSource()
    if (!(await confirm('練習用の会社、登録したサイト、試し場のログインをすべて消して、作り直します。'))) return
    await stopAll()
    for (const x of [t.data, p.userdata, p.folders, path.join(p.run, 'sign-in.json')]) fs.rmSync(x, { recursive: true, force: true })
    saveState({ ...state(), dataKey: null })
    return bring(source)
  }
  if (cmd === 'delete') {
    if (!(await confirm(`${root} をすべて消します。`))) return
    await stopAll()
    assertKitHome(p)
    fs.rmSync(root, { recursive: true, force: true })
    return say('試し場を消しました。')
  }
  // The kit's mark that this folder is the trial's: `delete` asks for it, also after a first run that failed.
  if (!fs.existsSync(p.built)) writePrivateFile(p.built, '{}\n')
  await stopAll()
  const source = sourceFor(cmd)
  prepare(source)
  copyTool(repo, t.tool)
  writeLaunchers(root, process.execPath)
  await bring(source)
  say(`ダブルクリックで使う物: ${root}`)
}

try {
  await main()
} catch (err) {
  console.error(logger.redact(err instanceof Error ? err.message : String(err)))
  process.exitCode = 1
}
