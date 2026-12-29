// 「試し場」 (`pnpm try <branch>`, staging/README.md) runs a branch next to the installed app. These hold the
// lines that keep the two apart: the one folder, the app's folders and dialogs, what it may connect to
// and open, the environment of each process, when real sites may open and which processes it stops.
import { spawnSync } from 'child_process'
import fs from 'fs'
import { createRequire } from 'module'
import path from 'path'
import { fileURLToPath } from 'url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// @ts-expect-error -- plain ESM modules without type declarations (staging/ is not a package)
import * as lib from '../../../staging/try/lib.mjs'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const require = createRequire(import.meta.url)
const guards = require('../../../staging/try/guards.cjs')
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

/** Stands in for Electron's three modules and Node's `net`, as far as the guards use them. */
function fakeApp(userData: string, picked: { open?: string[]; save?: string } = {}) {
  const set = new Map<string, string>([['userData', userData]])
  const opened: string[] = []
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
  const shell = { openExternal: async (url: string) => void opened.push(url) }
  class Server { once() {} listen() { return this } }
  class Socket { connect() { return this } destroy() {} }
  return { app, dialog, shell, net: { Server, Socket }, set, opened, switches, told }
}

const URL_ = 'http://localhost:14101'
const envOf = (more: Record<string, string> = {}) => ({ ACB_TRY_ROOT: root, ACB_TRY_URL: URL_, ACB_TRY_PORTS: '14101,14102', ACB_TRY_BRANCH: 'feat/x', ...more })
function setUp(fake: ReturnType<typeof fakeApp>, env = envOf(), serverUrl = URL_) {
  fs.writeFileSync(path.join(root, 'userdata', 'config.json'), JSON.stringify({ serverUrl }))
  guards.installAppGuards(fake, { net: fake.net, env, home })
}

describe('the trial app', () => {
  it('does not start on a data folder outside the trial, or set to another server', () => {
    const outside = path.join(home, 'Library', 'Application Support', 'installed')
    expect(() => setUp(fakeApp(outside))).toThrow(/data folder/)
    expect(() => setUp(fakeApp(path.join(root, 'userdata')), envOf(), 'https://acb.example.com')).toThrow(/trial server/)
    expect(() => setUp(fakeApp(path.join(root, 'userdata')), envOf({ ACB_TRY_URL: 'https://acb.example.com' }), 'https://acb.example.com')).toThrow(/trial server/)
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

  it('opens only the trial’s own pages in the real browser', async () => {
    const fake = fakeApp(path.join(root, 'userdata'))
    setUp(fake)
    for (const url of ['https://example.com/', 'http://localhost:3001/', 'mailto:a@example.com', `${URL_}/ok`]) await fake.shell.openExternal(url)
    expect(fake.opened).toEqual([`${URL_}/ok`])
  })

  it('limits its own connections to the trial’s ports from the start', () => {
    const fake = fakeApp(path.join(root, 'userdata'))
    const before = fake.net.Socket.prototype.connect
    setUp(fake)
    expect(fake.net.Socket.prototype.connect).not.toBe(before)
  })

  it('closes real sites unless this launch opened them', () => {
    const closed = fakeApp(path.join(root, 'userdata'))
    setUp(closed)
    expect(closed.switches).toEqual([['host-rules', guards.CLOSED_HOST_RULES]])
    const open = fakeApp(path.join(root, 'userdata'))
    setUp(open, envOf({ ACB_TRY_SITES: 'open' }))
    expect(open.switches).toEqual([])
  })

  it('ends the process when the preload cannot install the guards', () => {
    const ran = spawnSync(process.execPath, [path.join(tryDir, 'app-preload.cjs')], { env: { PATH: process.env.PATH ?? '', HOME: home }, encoding: 'utf8' })
    expect(ran.status).toBe(9)
  })
})

/** Run a script in its own Node: the guards patch `net` for the whole process. */
function node(script: string, extra: string[] = []) {
  const ran = spawnSync(process.execPath, [...extra, '-e', script], { encoding: 'utf8', timeout: 20_000 })
  return `${ran.stdout}${ran.stderr}`
}

describe('connections', () => {
  it('the app’s process reaches the trial’s ports and its own listeners, nothing else', () => {
    const out = node(`
      const net = require('node:net')
      const other = net.createServer(s => s.end()), trial = net.createServer(s => s.end())
      other.listen(0, '127.0.0.1', () => trial.listen(0, '127.0.0.1', () => {
        const ports = { other: other.address().port, trial: trial.address().port }
        require(${JSON.stringify(path.join(tryDir, 'guards.cjs'))}).guardConnections(net, [ports.trial])
        const own = net.createServer(s => s.end())
        const tryIt = (name, host, port) => new Promise(done => {
          const s = net.connect({ host, port })
          s.once('connect', () => { s.destroy(); done(console.log(name, 'connected')) })
          s.once('error', e => done(console.log(name, e.code, e.message)))
        })
        own.listen(0, '127.0.0.1', async () => {
          await tryIt('trial', 'localhost', ports.trial)
          await tryIt('own', '127.0.0.1', own.address().port)
          await tryIt('tunnel', '127.0.0.1', ports.other)
          await tryIt('outside', '203.0.113.7', 443)
          await fetch('https://acb.example.com/').then(() => console.log('fetch reached'), e => console.log('fetch refused', e.cause?.message))
          process.exit(0)
        })
      }))
    `)
    expect(out).toContain('trial connected')
    expect(out).toContain('own connected')
    expect(out).toMatch(/tunnel ECONNREFUSED trial:/)
    expect(out).toMatch(/outside ECONNREFUSED trial:/)
    expect(out).toContain('fetch refused trial: acb.example.com:443')
  })

  it('the trial server connects to this computer only and answers this computer only', () => {
    const out = node(`
      const http = require('node:http')
      const server = http.createServer()
      server.listen(0, undefined, async () => {
        console.log('bound', server.address().address)
        await fetch('https://acb.example.com/').then(() => console.log('reached'), e => console.log('refused', e.cause?.message))
        process.exit(0)
      })
    `, ['--import', path.join(tryDir, 'server-preload.mjs')])
    expect(out).toContain('bound 127.0.0.1')
    expect(out).toContain('refused outside-guard')
  })
})

describe('what each process is given', () => {
  const shellEnv = { ANTHROPIC_API_KEY: 'k', AWS_SECRET_ACCESS_KEY: 's', ACB_FAKE_HUBSPOT_URL: 'https://x', BROKER_KEK_SOURCE: 'kms', PUBLIC_URL: 'https://acb.example.com', GH_TOKEN: 't', TMPDIR: '/tmp/t' }
  const paths = () => ({ data: path.join(root, 'data'), kek: path.join(root, 'secrets', 'kek'), fakeHubspotKey: 'h', fakePortalKey: 'p' })
  const portal = { host: 'portal.sample.example', basePath: '/api', service: 'sample-portal', aliases: [] }

  it('nothing the shell exports reaches the server, the fakes, the admin console or the app', () => {
    const made = [
      lib.serverEnv(shellEnv, { root, nodeDir: '/n', url: URL_, paths: paths(), portal, authSecret: 'a' }),
      lib.fakesEnv(shellEnv, { root, nodeDir: '/n', url: URL_, paths: paths(), portal }),
      lib.adminEnv(shellEnv, { root, nodeDir: '/n' }),
      lib.appEnv(shellEnv, { root, home, nodeDir: '/n', url: URL_, branch: 'b', sitesOpen: false }),
    ]
    for (const env of made) {
      for (const name of ['ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'BROKER_KEK_SOURCE', 'GH_TOKEN']) expect(env[name]).toBeUndefined()
      expect(JSON.stringify(env)).not.toContain('acb.example.com')
      expect(env.ACB_TRY_SITES).toBeUndefined()
    }
    expect(made[3].HOME).toBe(home) // the AI's own login
  })

  it('the server’s data is inside the trial and its outside services are practice copies', () => {
    const env = lib.serverEnv({}, { root, nodeDir: '/n', url: URL_, paths: paths(), portal, authSecret: 'a' })
    for (const name of ['HOME', 'DATA_DIR', 'REPOS_DIR', 'PLUGINS_DIR', 'BROKER_KEK_FILE']) expect(guards.inside(root, env[name])).toBe(true)
    for (const name of Object.keys(env).filter(n => /^ACB_FAKE_.*_URL$/.test(n))) expect(env[name]).toMatch(/^http:\/\/127\.0\.0\.1:141\d\d$/)
  })

  it('the app starts with the preload, its own data folder and a mock keychain', () => {
    const args = lib.appArgs({ root })
    expect(args.slice(0, 2)).toEqual(['-r', path.join(root, 'tool', 'staging', 'try', 'app-preload.cjs')])
    expect(args).toContain(`--user-data-dir=${path.join(root, 'userdata')}`)
    expect(args).toContain('--use-mock-keychain')
  })

  it('the tool’s own copy holds everything it imports', () => {
    const tool = path.join(root, 'tool')
    lib.copyTool(path.join(tryDir, '../..'), tool)
    const ran = spawnSync(process.execPath, [path.join(tool, 'staging', 'try', 'try.mjs')], { env: { PATH: process.env.PATH ?? '', HOME: home }, encoding: 'utf8' })
    expect(ran.stdout).toContain('pnpm try')
    for (const file of ['staging/try/app-preload.cjs', 'staging/try/server-preload.mjs', 'plugin-kit/src/real/outside-guard.mjs']) expect(fs.existsSync(path.join(tool, file))).toBe(true)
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

describe('real sites', () => {
  const merged = { state: { ready: true, commit: 'aaa', builtCommit: 'aaa' }, head: 'aaa', dirty: false, merged: true }
  it('open only for exactly the merged code that is built and running', () => {
    expect(lib.whySitesStayClosed(merged)).toBeNull()
    for (const change of [{ merged: false }, { dirty: true }, { head: 'bbb' }, { state: { ...merged.state, builtCommit: 'old' } }, { state: { ...merged.state, ready: false } }]) {
      expect(lib.whySitesStayClosed({ ...merged, ...change })).toBeTruthy()
    }
  })
})

describe('the practice company', () => {
  it('is kept while the database’s shape is the same, and made again when it changes', () => {
    expect(lib.needsFreshData({ recorded: 'x', fingerprint: 'x' })).toBe(false)
    expect(lib.needsFreshData({ recorded: 'x', fingerprint: 'y' })).toBe(true)
    expect(lib.needsFreshData({ recorded: 'x', fingerprint: 'y', keep: true })).toBe(false)
    expect(lib.needsFreshData({ recorded: null, fingerprint: 'y', keep: true })).toBe(true)
    expect(lib.needsFreshData({ recorded: 'x', fingerprint: 'x', fresh: true })).toBe(true)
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
  const record = { pid: 50, started: 'Mon 1' }
  it('signals only the process that was started here', () => {
    const root_ = '/h/acb-try'
    const leader = { started: 'Mon 1', command: `${root_}/app/electron` }
    expect(lib.isOurs(record, { root: root_, leader, members: [] })).toBe(true)
    // The number was given to something else since.
    expect(lib.isOurs(record, { root: root_, leader: { ...leader, started: 'Tue 2' }, members: [] })).toBe(false)
    expect(lib.isOurs(record, { root: root_, leader: { ...leader, command: '/Applications/AICompanyBuilder.app' }, members: [] })).toBe(false)
    // The leader is gone and its children remain.
    expect(lib.isOurs(record, { root: root_, leader: null, members: [{ command: 'next-server', cwd: `${root_}/app/admin` }] })).toBe(true)
    expect(lib.isOurs(record, { root: root_, leader: null, members: [{ command: 'next-server', cwd: '/h/work' }] })).toBe(false)
  })
})
