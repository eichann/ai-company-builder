// 「試し場」 (`pnpm try`, staging/README.md) runs a working folder next to the installed app, behaving like
// it. These hold what keeps the two apart (the one folder, the app's folders and dialogs, the environment of
// each process), what stays across restarts and branches, and the door an AI operates the app through.
import { execFile, spawn, spawnSync } from 'child_process'
import fs from 'fs'
import http from 'http'
import https from 'https'
import { X509Certificate } from 'crypto'
import { createRequire } from 'module'
import net from 'net'
import path from 'path'
import { fileURLToPath } from 'url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// @ts-expect-error -- plain ESM modules without type declarations (staging/ is not a package)
import * as lib from '../../../staging/try/lib.mjs'
import * as practice from '../../../staging/try/practice.mjs'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const require = createRequire(import.meta.url)
const guards = require('../../../staging/try/guards.cjs')
const control = require('../../../staging/try/control.cjs')
const tryDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../staging/try')

let home: string
let root: string
beforeEach(() => {
  home = fs.realpathSync(makeTempDir('acb-try-test-'))
  root = path.join(home, 'acb-try')
  fs.mkdirSync(path.join(root, 'userdata'), { recursive: true })
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true })
})
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }) })

describe('the one folder', () => {
  it('is <home>/acb-try: another place, or a link standing there, is refused', () => {
    expect(() => guards.assertRoot(root, home)).not.toThrow()
    expect(() => guards.assertRoot(path.join(home, 'elsewhere'), home)).toThrow()
    fs.rmSync(root, { recursive: true })
    fs.mkdirSync(path.join(home, 'Documents'))
    fs.symlinkSync(path.join(home, 'Documents'), root)
    expect(() => guards.assertRoot(root, home)).toThrow()
  })

  it('holds no link that leads out of it, at any depth, also to nothing yet', () => {
    fs.mkdirSync(path.join(root, 'secrets'))
    expect(() => guards.assertNoLinksOut(root)).not.toThrow()
    fs.symlinkSync(path.join(home, 'not-there-yet'), path.join(root, 'secrets', 'auth-secret'))
    expect(() => guards.assertNoLinksOut(root)).toThrow()
  })

  it('accepts the links a running Electron keeps in its data folder, and no other', () => {
    for (const name of ['SingletonSocket', 'SingletonLock', 'SingletonCookie']) fs.symlinkSync(path.join(home, 'tmp', name), path.join(root, 'userdata', name))
    expect(() => guards.assertNoLinksOut(root)).not.toThrow()
    fs.mkdirSync(path.join(root, 'folders'))
    fs.symlinkSync(path.join(home, 'x'), path.join(root, 'folders', 'SingletonLock'))
    expect(() => guards.assertNoLinksOut(root)).toThrow()
  })

  it('knows a path through a link for where it really is', () => {
    fs.mkdirSync(path.join(home, 'real'))
    fs.symlinkSync(path.join(home, 'real'), path.join(root, 'door'))
    expect(guards.inside(root, path.join(root, 'door', 'file'))).toBe(false)
    expect(guards.inside(root, path.join(root, 'a', 'b'))).toBe(true)
    expect(guards.inside(root, `${root}-other`)).toBe(false)
    expect(guards.inside(root, path.join(root, '..'))).toBe(false)
  })
})

/** Stands in for Electron's modules, as far as the guards use them. */
function fakeApp(userData: string, picked: { open?: string[]; save?: string } = {}) {
  const set = new Map<string, string>([['userData', userData]])
  const switches: string[][] = []
  const told: unknown[] = []
  const app = {
    getPath: (name: string) => set.get(name) ?? path.join(home, name),
    setPath: (name: string, at: string) => void set.set(name, at),
    setAppLogsPath: () => {},
    setAsDefaultProtocolClient: () => true,
    removeAsDefaultProtocolClient: () => true,
    setLoginItemSettings: () => { throw new Error('the real login item was set') },
    commandLine: { appendSwitch: (...a: string[]) => void switches.push(a) },
    on: () => {},
    whenReady: () => new Promise(() => {}),
  }
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: picked.open ?? [] }),
    showOpenDialogSync: () => picked.open,
    showSaveDialog: async () => ({ canceled: false, filePath: picked.save ?? '' }),
    showSaveDialogSync: () => picked.save,
    showMessageBox: async (words: unknown) => { told.push(words) },
  }
  const openExternal = async () => {}
  const shell = { openExternal }
  return { app, dialog, shell, openExternal, set, switches, told }
}

const envOf = (more: Record<string, string> = {}) => ({ ACB_TRY_ROOT: root, ACB_TRY_BRANCH: 'feat/x', ...more })
const setUp = (fake: ReturnType<typeof fakeApp>, env = envOf()) => guards.installAppGuards(fake, { env, home })

describe('the trial app', () => {
  it('does not start on a data folder outside the trial', () => {
    const outside = path.join(home, 'Library', 'Application Support', 'installed')
    expect(() => setUp(fakeApp(outside))).toThrow(/data folder/)
    expect(() => setUp(fakeApp(path.join(root, 'userdata')), envOf({ ACB_TRY_ROOT: home }))).toThrow(/ACB_TRY_ROOT/)
  })

  it('keeps home and documents inside the trial and leaves the invitation link and login item alone', () => {
    const fake = fakeApp(path.join(root, 'userdata'))
    setUp(fake)
    for (const name of ['home', 'documents', 'downloads', 'desktop']) expect(fake.set.get(name)).toBe(path.join(root, 'home'))
    expect(fake.app.setAsDefaultProtocolClient()).toBe(false)
    expect(fake.app.removeAsDefaultProtocolClient()).toBe(false)
    expect(() => fake.app.setLoginItemSettings()).not.toThrow()
  })

  it('never gets a folder or a save place outside the trial from a dialog', async () => {
    const real = path.join(home, 'AI Company Builder')
    const fake = fakeApp(path.join(root, 'userdata'), { open: [real], save: path.join(real, 'a.md') })
    setUp(fake)
    const folder = { properties: ['openDirectory'] }
    expect(await fake.dialog.showOpenDialog(folder)).toEqual({ canceled: true, filePaths: [] })
    expect(await fake.dialog.showOpenDialog({}, folder)).toEqual({ canceled: true, filePaths: [] })
    expect(fake.dialog.showOpenDialogSync(folder)).toBeUndefined()
    expect(await fake.dialog.showSaveDialog({})).toEqual({ canceled: true, filePath: '' })
    expect(fake.dialog.showSaveDialogSync({})).toBeUndefined()
    expect(fake.told).toHaveLength(5)
    // Picking a file to read is the person's own choice.
    expect((await fake.dialog.showOpenDialog({ properties: ['openFile'] })).canceled).toBe(false)
  })

  it('passes a pick inside the trial through', async () => {
    const fake = fakeApp(path.join(root, 'userdata'), { open: [path.join(root, 'folders')] })
    setUp(fake)
    expect((await fake.dialog.showOpenDialog({ properties: ['openDirectory'] })).filePaths).toEqual([path.join(root, 'folders')])
  })

  it('holds back nothing the app reaches or opens: sites behave as for members', () => {
    const fake = fakeApp(path.join(root, 'userdata'))
    const connect = net.Socket.prototype.connect
    setUp(fake)
    expect(fake.switches).toEqual([])
    expect(fake.shell.openExternal).toBe(fake.openExternal)
    expect(net.Socket.prototype.connect).toBe(connect)
  })

  it('ends the process when the preload cannot install the guards', () => {
    const ran = spawnSync(process.execPath, [path.join(tryDir, 'app-preload.cjs')], { env: { PATH: process.env.PATH ?? '', HOME: home }, encoding: 'utf8' })
    expect(ran.status).toBe(9)
  })
})

describe('the trial server', () => {
  it('answers this computer only, and reads no .env file of the working folder', () => {
    fs.writeFileSync(path.join(home, '.env'), 'REAL_KEY=1')
    const script = `
      const http = require('node:http'), fs = require('node:fs')
      try { fs.readFileSync(${JSON.stringify(path.join(home, '.env'))}); console.log('read') } catch (e) { console.log(e.code) }
      const server = http.createServer()
      const byOptions = http.createServer()
      server.listen(0, undefined, () => byOptions.listen({ port: 0 }, () => { console.log('bound', server.address().address, byOptions.address().address); process.exit(0) }))
    `
    const ran = spawnSync(process.execPath, ['--import', path.join(tryDir, 'server-preload.mjs'), '-e', script], { encoding: 'utf8', timeout: 20_000 })
    expect(ran.stdout).toContain('ENOENT')
    expect(ran.stdout).toContain('bound 127.0.0.1 127.0.0.1')
  })
})

describe('what each process is given', () => {
  const shellEnv = { ANTHROPIC_API_KEY: 'k', AWS_SECRET_ACCESS_KEY: 's', ACB_FAKE_HUBSPOT_URL: 'https://x', BROKER_KEK_SOURCE: 'kms', PUBLIC_URL: 'https://acb.example.com', GH_TOKEN: 't', TMPDIR: '/tmp/t' }
  const paths = () => ({ data: path.join(root, 'data'), kek: path.join(root, 'secrets', 'kek'), fakeHubspotKey: 'h', fakePortalKey: 'p' })
  const portal = { host: 'portal.sample.example', basePath: '/api', service: 'sample-portal', aliases: [] }
  const dataDir = () => path.join(root, 'data', 'abc')

  it('nothing the shell exports reaches the server, the fakes, the admin console or the app', () => {
    const made = [
      lib.serverEnv(shellEnv, { root, nodeDir: '/n', dataDir: dataDir(), paths: paths(), portal, authSecret: 'a' }),
      lib.fakesEnv(shellEnv, { root, nodeDir: '/n', paths: paths(), portal }),
      lib.adminEnv(shellEnv, { root, nodeDir: '/n' }),
      lib.appEnv(shellEnv, { root, home, nodeDir: '/n', branch: 'b', electronDir: '/e', version: '1.0.0' }),
    ]
    for (const env of made) {
      for (const name of ['ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'BROKER_KEK_SOURCE', 'GH_TOKEN']) expect(env[name]).toBeUndefined()
      expect(JSON.stringify(env)).not.toContain('acb.example.com')
    }
    expect(made[3].HOME).toBe(home) // the AI's own login
  })

  it('the server’s data is inside the trial and its outside services are practice copies', () => {
    const env = lib.serverEnv({}, { root, nodeDir: '/n', dataDir: dataDir(), paths: paths(), portal, authSecret: 'a' })
    for (const name of ['HOME', 'DATA_DIR', 'REPOS_DIR', 'PLUGINS_DIR', 'BROKER_KEK_FILE']) expect(guards.inside(root, env[name])).toBe(true)
    for (const name of Object.keys(env).filter(n => /^ACB_FAKE_.*_URL$/.test(n))) expect(env[name]).toMatch(/^http:\/\/127\.0\.0\.1:141\d\d$/)
  })

  it('what the development run starts as Electron has the preload, the trial’s data folder, a mock keychain and the sandbox', () => {
    const real = path.join(home, 'real electron')
    fs.writeFileSync(real, '#!/bin/sh\nprintf \'%s\\n\' "$@"\n', { mode: 0o755 })
    const stand = lib.electronStandIn({ root, electronDir: path.join(root, 'run', 'electron'), real })
    const args = spawnSync(stand, ['.', '--no-sandbox'], { encoding: 'utf8' }).stdout.trim().split('\n')
    expect(args).toEqual(['-r', path.join(root, 'tool', 'staging', 'try', 'app-preload.cjs'), '.', `--user-data-dir=${path.join(root, 'userdata')}`, '--use-mock-keychain'])

    // With the practice site: that one name leads to this computer and that one key is accepted, nothing wider.
    lib.electronStandIn({ root, electronDir: path.join(root, 'run', 'electron'), real, spki: 'a+b/c=' })
    const withSite = spawnSync(stand, ['.'], { encoding: 'utf8' }).stdout.trim().split('\n')
    expect(withSite.slice(args.length)).toEqual(['--host-resolver-rules=MAP shinsei.practice.test 127.0.0.1:14120', '--ignore-certificate-errors-spki-list=a+b/c='])
  })

  it('a restart ends an old trial app that still holds the data folder, and nothing else', async () => {
    const userData = path.join(root, 'userdata')
    const hold = (arg: string) => spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)', '--', arg], { stdio: 'ignore' })
    const stand = lib.electronStandIn({ root, electronDir: path.join(root, 'run', 'electron'), real: '/usr/bin/true' })
    for (const [arg, ends] of [[`--user-data-dir=${userData}`, true], ['--user-data-dir=/elsewhere', false]] as const) {
      const old = hold(arg)
      const gone = new Promise<string | null>(done => old.once('exit', (_code, signal) => done(signal)))
      fs.rmSync(path.join(userData, 'SingletonLock'), { force: true })
      fs.symlinkSync(`this-mac-${old.pid}`, path.join(userData, 'SingletonLock'))
      expect(spawnSync(stand, ['.'], { timeout: 20_000 }).status).toBe(0)
      if (ends) expect(await gone).toBe('SIGKILL')
      else {
        expect(old.exitCode === null && old.signalCode === null).toBe(true)
        old.kill('SIGKILL')
      }
    }
  }, 40_000)

  it('the tool’s own copy holds everything it imports', () => {
    const tool = path.join(root, 'tool')
    lib.copyTool(path.join(tryDir, '../..'), tool)
    const ran = spawnSync(process.execPath, [path.join(tool, 'staging', 'try', 'try.mjs')], { env: { PATH: process.env.PATH ?? '', HOME: home }, encoding: 'utf8' })
    expect(ran.stderr).not.toContain('Cannot find')
    for (const file of ['staging/try/app-preload.cjs', 'staging/try/control.cjs', 'staging/try/server-preload.mjs', 'staging/try/press.cjs', 'staging/try/practice.mjs', 'staging/try/register.mjs']) expect(fs.existsSync(path.join(tool, file))).toBe(true)
  })

  it('is in no released app', () => {
    const client = path.join(tryDir, '../../client')
    const { build } = JSON.parse(fs.readFileSync(path.join(client, 'package.json'), 'utf8'))
    for (const entry of [...build.files, ...(build.extraResources ?? []).map((r: { from?: string } | string) => (typeof r === 'string' ? r : r.from))]) expect(String(entry)).not.toMatch(/\.\.|staging/)
    expect(spawnSync('git', ['grep', '-l', 'staging/try', '--', 'client/electron', 'client/src', 'client/shared'], { cwd: path.join(client, '..'), encoding: 'utf8' }).stdout).toBe('')
  })
})

describe('the trial’s own checkout', () => {
  it('runs none of the person’s git hooks', () => {
    const repo = path.join(home, 'repo')
    const hooks = path.join(home, 'hooks')
    const ran = path.join(home, 'hook-ran')
    fs.mkdirSync(hooks)
    fs.writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 })
    fs.writeFileSync(path.join(home, '.gitconfig'), `[core]\n\thooksPath = ${hooks}\n`)
    const env = lib.isolatedGitEnv({ PATH: process.env.PATH ?? '', HOME: home })
    const git = (...a: string[]) => expect(spawnSync('git', a, { env, encoding: 'utf8' }).status).toBe(0)
    git('init', '-q', repo)
    git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'one')
    git('-C', repo, 'checkout', '-q', '--detach')
    expect(fs.existsSync(ran)).toBe(false)
  })
})

describe('what stays across restarts and branches', () => {
  const source = () => path.join(home, 'work')
  const writeShape = (text: string) => {
    fs.mkdirSync(path.join(source(), 'server', 'src', 'db'), { recursive: true })
    fs.writeFileSync(path.join(source(), 'server', 'src', 'db', 'schema.ts'), text)
  }

  it('one data folder per database shape: a new shape starts from a copy, the earlier one stays', () => {
    const data = path.join(root, 'data')
    writeShape('one')
    const first = lib.shapeOf(source())
    const a = lib.dataFor(data, first, null)
    expect(a.from).toBe('new')
    fs.writeFileSync(path.join(a.dir, 'acb.db'), 'registered sites')
    fs.writeFileSync(a.seedState, '{}')
    expect(lib.dataFor(data, first, first).from).toBe('same')
    writeShape('two') // not committed anywhere
    const second = lib.shapeOf(source())
    expect(second).not.toBe(first)
    const b = lib.dataFor(data, second, first)
    expect(b.from).toBe('copy')
    expect(fs.readFileSync(path.join(b.dir, 'acb.db'), 'utf8')).toBe('registered sites')
    expect(fs.existsSync(b.seedState)).toBe(true)
    fs.writeFileSync(path.join(b.dir, 'acb.db'), 'migrated')
    expect(fs.readFileSync(path.join(a.dir, 'acb.db'), 'utf8')).toBe('registered sites')
    // A copy the server cannot open is kept, not removed.
    lib.setDataAside(b, 'now')
    expect(fs.readFileSync(path.join(`${b.dir}.kept-now`, 'acb.db'), 'utf8')).toBe('migrated')
    expect(fs.readdirSync(b.dir)).toEqual([])
  })
})

/** A short folder: a socket file's path has a small limit on macOS. */
const shortDir = () => fs.realpathSync(fs.mkdtempSync('/tmp/at-'))

describe('the door an AI operates the trial app through', () => {
  const temporary: string[] = []
  afterEach(() => { for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

  it('is a socket file only its owner can open, and `pnpm try ui` speaks to it', async () => {
    const h = shortDir()
    temporary.push(h)
    const file = control.socketOf(path.join(h, 'acb-try'))
    const server = control.listen(net, file, { text: ({ win }: { win: string }) => ({ text: `画面の文 ${win}` }) })
    await new Promise(done => server.once('listening', done))
    await new Promise(done => setTimeout(done, 50))
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    const ui = (...a: string[]) => new Promise<string>(done => execFile(process.execPath, [path.join(tryDir, 'try.mjs'), 'ui', ...a], { env: { PATH: process.env.PATH ?? '', HOME: h } }, (_e, out, err) => done(out + err)))
    expect(await ui('text', '--win', '3')).toContain('画面の文 3')
    expect(await ui('constructor')).toContain('知らない操作')
    server.close()
    expect(await ui('text')).toContain('開いていません')
  })

  it('remembers the account signed in with, and forgets it on sign-out', async () => {
    const file = path.join(root, 'sign-in.json')
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()
    const ipcMain = { handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => Promise<unknown>) => void handlers.set(channel, listener) }
    control.rememberSignIn(ipcMain, file)
    ipcMain.handle('auth:signIn', async (_e, _email, password) => (password === 'right' ? { success: true } : { success: false }))
    ipcMain.handle('auth:signOut', async () => {})
    await handlers.get('auth:signIn')!(null, 'a@example.invalid', 'wrong')
    expect(fs.existsSync(file)).toBe(false)
    await handlers.get('auth:signIn')!(null, 'a@example.invalid', 'right')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ email: 'a@example.invalid', password: 'right' })
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    await handlers.get('auth:signOut')!(null)
    expect(fs.existsSync(file)).toBe(false)
  })

  /** As much of a page as `sendToChat` asks about: boxes with a 「送る」, hidden, covered or refusing. */
  function page(boxes: Array<{ hidden?: boolean; covered?: boolean; keeps?: boolean; deaf?: boolean }>, dialog?: string) {
    const sent: string[] = []
    let focused: { value: string; deaf?: boolean } | undefined
    const made = boxes.map((how, i) => {
      const base = { getClientRects: () => [1], scrollIntoView: () => {}, hidden: how.hidden }
      const field = { ...base, value: '', deaf: how.deaf, focus() { focused = how.hidden ? undefined : field }, select: () => {} }
      const box = { querySelectorAll: () => [field], parentElement: null }
      const button = {
        ...base, parentElement: box, disabled: false, covered: how.covered,
        contains: () => false,
        getBoundingClientRect: () => ({ left: i * 100, top: 0, width: 10, height: 10 }),
        click: () => { sent.push(`${i}:${field.value}`); if (!how.keeps) field.value = '' },
      }
      return { button, field }
    })
    const window_ = dialog ? [{ getClientRects: () => [1], innerText: dialog }] : []
    const globals = {
      document: {
        querySelectorAll: (selector: string) => (selector.startsWith('[aria-label') ? made.map(m => m.button) : window_),
        elementFromPoint: (x: number) => { const hit = made[Math.floor(x / 100)]!.button; return hit.covered ? {} : hit },
        execCommand: (_c: string, _ui: boolean, text: string) => { if (focused && !focused.deaf) focused.value = text },
      },
      getComputedStyle: (el: { hidden?: boolean }) => ({ visibility: el.hidden ? 'hidden' : 'visible' }),
      getSelection: () => null,
    }
    const send = new Function(...Object.keys(globals), `return (${control.sendToChat})`)(...Object.values(globals)) as (text: string) => Promise<{ ok: boolean; why?: string }>
    return { send, sent }
  }

  it('sends through the box in front, not one kept behind another tab', async () => {
    const behind = page([{ hidden: true }, {}])
    expect(await behind.send('こんにちは')).toEqual({ ok: true })
    expect(behind.sent).toEqual(['1:こんにちは'])
  })

  it('says at once why nothing was sent', async () => {
    const cases = [
      { boxes: [{ covered: true }], dialog: 'はじめの案内', why: '前に窓があります（「はじめの案内」）' },
      { boxes: [{ covered: true }], why: '下に隠れています' },
      { boxes: [{ hidden: true }], why: '画面にありません' },
      { boxes: [{ deaf: true }], why: '入りませんでした' },
      { boxes: [{ keeps: true }], why: '残ったままです' },
    ]
    for (const { boxes, dialog, why } of cases) {
      const made = page(boxes, dialog)
      const out = await made.send('こんにちは')
      expect(out.ok).toBe(false)
      expect(out.why).toContain(why)
    }
  }, 20_000)

  it('records what the AI called and got back, and why it was turned down', async () => {
    const h = shortDir()
    temporary.push(h)
    const file = path.join(h, 'ai.jsonl')
    const httpLike = { ServerResponse: class extends http.ServerResponse {} }
    const turns = control.recordAi(httpLike, file)
    const answered = new Promise<{ reply: string; tools: Array<{ tool: string; result: string; error: string }> }>(done => turns.addEventListener('turn', (e: Event & { turn?: never }) => done((e as { turn: never }).turn), { once: true }))
    const events = [
      { type: 'tool-input-available', toolCallId: '1', toolName: 'Write', input: { file_path: 'a.md' } },
      { type: 'tool-output-error', toolCallId: '1', errorText: '書けない場所です' },
      { type: 'text-delta', delta: '書けませんでした' },
    ]
    const server = http.createServer({ ServerResponse: httpLike.ServerResponse }, (_req, res) => {
      // Split in the middle of a line, as a stream may.
      const all = Buffer.from(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''))
      res.write(all.subarray(0, 40))
      res.end(all.subarray(40))
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as { port: number }
    await (await fetch(`http://127.0.0.1:${port}/api/chat`, { method: 'POST' })).text()
    const turn = await answered
    server.close()
    expect(turn.reply).toBe('書けませんでした')
    expect(turn.tools[0]).toMatchObject({ tool: 'Write', result: 'output-error', error: '書けない場所です' })
    const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(rows.map(r => r.kind)).toEqual(['call', 'output-error', 'reply'])
  })

  it('opens windows without taking the keyboard until `front` is asked for', () => {
    const calls: string[] = []
    class Window {
      static getAllWindows() { return [] }
      constructor(public options: { show?: boolean } = {}) {}
      show() { calls.push('show') }
      showInactive() { calls.push('showInactive') }
      focus() { calls.push('focus') }
    }
    const app = { focus: () => calls.push('app.focus') }
    const quiet = control.quietWindows({ app, BrowserWindow: Window })
    // Made as the app makes its main window (shown at once): created hidden, then shown inactive.
    const win = new quiet.Window()
    expect(win.options.show).toBe(false)
    win.show(); win.focus(); app.focus()
    expect(calls).toEqual(['showInactive', 'showInactive'])
    calls.length = 0
    expect(new quiet.Window({ show: false }) instanceof quiet.Window).toBe(true)
    expect(new Window() instanceof quiet.Window).toBe(true)
    expect(calls).toEqual([])
    quiet.bringFront()
    calls.length = 0
    expect(new quiet.Window().options.show).toBeUndefined()
    win.show(); win.focus()
    expect(calls).toEqual(['show', 'focus'])
  })
})

describe('the practice site', () => {
  const get = (port: number, ca: string, method: string, at: string, body?: Record<string, string>) => new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path: at, method, ca, servername: 'shinsei.practice.test', agent: false }, res => {
      let text = ''
      res.on('data', d => { text += d })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    })
    req.on('error', reject)
    req.end(body ? new URLSearchParams(body).toString() : undefined)
  })

  it('has a certificate for its own name only, kept across starts, and logs what really arrived', async () => {
    const cert = lib.practiceCert(path.join(root, 'run', 'practice'))
    expect(lib.practiceCert(path.join(root, 'run', 'practice')).spki).toBe(cert.spki)
    const ca = fs.readFileSync(cert.certFile, 'utf8')
    expect(new X509Certificate(ca).subjectAltName).toBe('DNS:shinsei.practice.test')

    const logFile = path.join(root, 'logs', 'practice.jsonl')
    const server = await practice.startPracticeSite({ ...cert, logFile, port: 0 })
    const { port } = server.address() as { port: number; address: string }
    expect((server.address() as { address: string }).address).toBe('127.0.0.1')
    const form = await get(port, ca, 'GET', '/')
    for (const word of ['<dialog', '<select', 'type="radio"', '<textarea', '入力内容の確認', '>申請する</button>']) expect(form.text).toContain(word)
    expect(form.text).not.toContain('<form')

    const values = { subject: '名刺の印刷', amount: '3000', category: '備品', pay: '立替', reason: '名刺が足りないため\n2行目' }
    expect((await get(port, ca, 'POST', '/api/check', { ...values, amount: '' })).status).toBe(400)
    const { token } = JSON.parse((await get(port, ca, 'POST', '/api/check', values)).text)
    expect(JSON.parse((await get(port, ca, 'POST', '/api/apply', { ...values, token })).text)).toEqual({ number: 'R-0001' })
    expect((await get(port, ca, 'POST', '/api/apply', { ...values, token })).status).toBe(409)
    server.close()
    const rows = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(rows.filter(r => r.path === '/api/apply')[0].fields).toEqual({ ...values, token })
  }, 30_000)
})

describe('a port somebody else has', () => {
  it('is seen on either loopback address', async () => {
    for (const host of ['127.0.0.1', '::1']) {
      const other = net.createServer()
      await new Promise<void>(done => other.listen(0, host, done))
      const { port } = other.address() as { port: number }
      expect(await lib.listening(port)).toBe(true)
      await new Promise(done => other.close(done))
      expect(await lib.listening(port)).toBe(false)
    }
  })
})

describe('one run at a time', () => {
  it('refuses a second run while the first holds the lock, and frees it afterwards', async () => {
    const first = await lib.takeLock(0)
    const { port } = first.address() as { port: number }
    await expect(lib.takeLock(port)).rejects.toThrow()
    await new Promise(done => first.close(done))
    const again = await lib.takeLock(port)
    again.close()
  })
})

describe('stopping', () => {
  const record = { pid: 50, started: 'Mon 1', cwd: '/h/work/admin' }
  it('signals only the process that was started here', () => {
    const root_ = '/h/acb-try'
    const leader = { started: 'Mon 1', command: 'node next dev' }
    expect(lib.isOurs(record, { root: root_, leader, members: [] })).toBe(true)
    // The number was given to something else since.
    expect(lib.isOurs(record, { root: root_, leader: { ...leader, started: 'Tue 2' }, members: [] })).toBe(false)
    // The leader is gone and its children remain.
    expect(lib.isOurs(record, { root: root_, leader: null, members: [{ command: 'next-server', cwd: '/h/work/admin' }] })).toBe(true)
    expect(lib.isOurs(record, { root: root_, leader: null, members: [{ command: `${root_}/run/electron/x`, cwd: '/' }] })).toBe(true)
    expect(lib.isOurs(record, { root: root_, leader: null, members: [{ command: 'next-server', cwd: '/h/other' }] })).toBe(false)
  })
})
