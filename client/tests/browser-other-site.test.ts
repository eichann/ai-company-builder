/**
 * A new window one company site asks for, to a page of another one (other-site.ts): refused in the asking window as ever,
 * opened once by the other site's own window, for the consultation that met it, under the AI's gate alone — never in a
 * window the person has, never said to the consultation's AI, and gone with its run. The shell's real code over a stand-in
 * for Electron; that the real window does it is browser-other-site-electron.test.ts's (macOS). Fictional hosts only.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { AgentPolicy } from '../../shared/types/agent-sandbox'
import type { BrowserSiteSetting } from '../../shared/core/browser-operation'
import { parseAgentPolicy } from '../electron/services/agent-policy-store'
import fs from 'node:fs'
import path from 'node:path'
import { BROWSER_BROWSE_WORDS, readBrowserPageSnapshot, type BrowserBrowseSurface } from '../shared/browser-browse'
import { wireBrowserBrowse } from '../electron/features/browser/browse'
import { createBrowserContext } from '../electron/features/browser/context'
import { createBrowserController, type BrowserWindowSpec } from '../electron/features/browser/controller'
import { browseAcrossSites, createOtherSiteAsks, otherSiteOf, readWindows, OTHER_SITE_LIMITS, OTHER_SITE_WORDS, type OtherSiteDoor, type OtherSiteRead } from '../electron/features/browser/other-site'
import { engine, opened, operated } from './browser-window-fake/window'

const PAY = 'pay.example.com'
const BILL = 'bill.example.net'
const MARK = 'https://bill.example.net/receipt/9?secret=MARK-77'
const SITES: BrowserSiteSetting[] = [{ host: PAY, level: 'write', assetHosts: [] }, { host: BILL, level: 'write', assetHosts: [] }]

test('only a page of another listed site, within its limit and not too long, is another site\'s', () => {
  assert.equal(otherSiteOf(SITES, PAY, MARK), BILL)
  assert.equal(otherSiteOf(SITES, BILL, MARK), null, 'the asking site\'s own')
  for (const url of ['https://elsewhere.example.org/x', 'http://bill.example.net/x', 'https://bill.example.net:8443/x', 'https://u:p@bill.example.net/x', 'mailto:a@bill.example.net', 'blob:https://bill.example.net/1', '',
    `https://bill.example.net/${'a'.repeat(OTHER_SITE_LIMITS.address)}`]) assert.equal(otherSiteOf(SITES, PAY, url), null, url.slice(0, 60))
  const limited = [SITES[0]!, { ...SITES[1]!, within: ['/receipt'] } as BrowserSiteSetting]
  assert.equal(otherSiteOf(limited, PAY, MARK), BILL)
  assert.equal(otherSiteOf(limited, PAY, 'https://bill.example.net/admin'), null)
})

test('an asked page is one consultation\'s, once, for a short time, and never another person\'s or company\'s', () => {
  let at = 1_000
  const asks = createOtherSiteAsks(() => at)
  asks.asked('u1', 'c1', PAY, BILL, MARK)
  assert.equal(asks.find('u1', 'c1', BILL, 'talk-1'), null, 'nobody\'s until the run that met it ended')
  assert.equal(asks.claim('u1', 'c1', PAY, 'talk-1', 2_000), null, 'met before this run began')
  assert.equal(asks.claim('u1', 'c1', BILL, 'talk-1', 0), null, 'met on another site')
  assert.equal(asks.claim('u1', 'c1', PAY, 'talk-1', 1_000)?.to, BILL)
  assert.equal(asks.claim('u1', 'c1', PAY, 'talk-2', 0), null, 'already one consultation\'s')
  for (const [user, company, talk] of [['u2', 'c1', 'talk-1'], ['u1', 'c2', 'talk-1'], ['u1', 'c1', 'talk-2']] as const) assert.equal(asks.take(user, company, BILL, talk), null)
  assert.deepEqual(asks.take('u1', 'c1', BILL, 'talk-1'), { from: PAY, url: MARK })
  assert.equal(asks.take('u1', 'c1', BILL, 'talk-1'), null, 'once')
  asks.asked('u1', 'c1', PAY, BILL, MARK)
  asks.claim('u1', 'c1', PAY, 'talk-1', 0)
  at += OTHER_SITE_LIMITS.keptMs
  assert.equal(asks.find('u1', 'c1', BILL, 'talk-1'), null, 'too old')
  asks.asked('u1', 'c1', PAY, BILL, MARK)
  asks.claim('u1', 'c1', PAY, 'talk-1', 0)
  asks.forget('u1', 'c1')
  assert.equal(asks.find('u1', 'c1', BILL, 'talk-1'), null)
})

test('the reading task tells the consultation the other site\'s name and never the address; the window it opened goes with the run', async () => {
  const events: string[] = []
  const door: OtherSiteDoor = { done: () => {}, lost: () => null, claim: () => ({ to: BILL, earlier: false }), inTheWay: () => false, close: (_company, host) => { events.push(`close ${host}`) } }
  const read = browseAcrossSites<{ companyId: string; conversationId: string | null; site: string; part?: unknown }>(async input => {
    events.push(`read ${input.site}`)
    return { kind: 'card', runId: 'r', words: '読みました。' }
  }, door)
  const got = await read({ companyId: 'c1', conversationId: 'talk-1', site: PAY })
  assert.equal(got.kind === 'card' && got.words, `読みました。\n${OTHER_SITE_WORDS.asked(BILL)}`)
  assert.ok(!JSON.stringify(got).includes('MARK-77') && !JSON.stringify(got).includes('/receipt'))
  assert.deepEqual(events, ['read pay.example.com', 'close pay.example.com'])

  const busy = browseAcrossSites<{ companyId: string; conversationId: string | null; site: string }>(
    async () => ({ kind: 'refused', words: BROWSER_BROWSE_WORDS.noWindow }), { ...door, claim: () => null, inTheWay: () => true, close: () => {} })
  assert.deepEqual(await busy({ companyId: 'c1', conversationId: 'talk-1', site: BILL }), { kind: 'refused', words: OTHER_SITE_WORDS.windowOpen(BILL) })

  // A stop or a setting says its own: no window to close would help.
  const stopped = browseAcrossSites<{ companyId: string; conversationId: string | null; site: string }>(
    async () => ({ kind: 'refused', words: BROWSER_BROWSE_WORDS.stopped }), { ...door, inTheWay: () => true })
  assert.deepEqual(await stopped({ companyId: 'c1', conversationId: 'talk-1', site: BILL }), { kind: 'refused', words: BROWSER_BROWSE_WORDS.stopped })
})

const policy = (sites: string[]) => parseAgentPolicy({
  version: 'v1',
  sandbox: { mode: 'off', allowedDomains: [], deniedReadPaths: [], onUnavailable: 'record-only', source: 'company' },
  browser: { mode: 'on', sites: sites.map(host => ({ host, level: 'write', assetHosts: [] })), source: 'company' },
}) as AgentPolicy

test('a read that is not the consultation\'s own call (a list\'s check) takes no asked page', async () => {
  const w = world()
  w.ask()
  const got = await w.browser.windowForRun('c1', BILL, new AbortController().signal)
  assert.equal(got.kind, 'opened')
  assert.equal(w.windows[1]!.spec.startAt, undefined)
})

/** The controller over a shell that only notes what it was asked; `left`: the AI's windows are left over. */
function world() {
  const windows: Array<{ spec: BrowserWindowSpec; closed: boolean }> = []
  const state = { left: false }
  let user: string | null = 'user-1'
  const browser = createBrowserController({
    shell: {
      open(spec) {
        const one = { spec, closed: false }
        windows.push(one)
        return { focus() {}, updateSite() {}, close() { one.closed = true; spec.onClosed() }, leftOver: () => state.left }
      },
      clearPartition: async () => {},
    },
    userId: () => user, log: { warn() {} },
  })
  browser.policyAnswered('c1', policy([PAY, BILL]))
  browser.open('c1', PAY)
  const pay = windows[0]!
  /** A press in the payment site's window asked for that address, and its run ended. */
  const ask = (url = MARK) => { pay.spec.onElsewhere!(url); return browser.otherSite.claim('c1', PAY, 'talk-1', 0)?.to ?? null }
  return { browser, windows, state, ask, signIn: (id: string | null) => { user = id } }
}

const signal = () => new AbortController().signal
/** That consultation's read of the billing site, up to its window: the spec the shell was given, or null for no new one. */
async function reads(w: ReturnType<typeof world>, read: OtherSiteRead | undefined = { conversationId: 'talk-1' }, at = signal()) {
  const before = w.windows.length
  const found = await w.browser.windowForRun('c1', BILL, at, read)
  return { found, spec: w.windows[before]?.spec ?? null }
}

test('the other site\'s window opens for that consultation\'s read alone, gives the address out once, and is closed with it', async () => {
  const w = world()
  assert.equal(w.ask(), BILL)
  assert.equal(w.windows.length, 1, 'nothing is opened or loaded when it is asked')
  const mine = { conversationId: 'talk-1' }
  const { spec } = await reads(w, mine)
  assert.deepEqual([spec!.site.host, spec!.openedBy, spec!.partition === w.windows[0]!.spec.partition], [BILL, 'ai', false])
  // The same consultation's second call is another read.
  for (const other of [{ conversationId: 'talk-2' }, { conversationId: 'talk-1' }]) {
    assert.equal((await reads(w, other)).found.kind, 'none')
    w.browser.otherSite.close('c1', BILL, other)
  }
  assert.equal(w.windows[1]!.closed, false, 'a refused read closes nothing of the one at work')
  assert.equal(spec!.startAt!(), MARK)
  assert.equal(spec!.startAt!(), null, 'once')
  w.browser.otherSite.close('c1', BILL, mine)
  assert.equal(w.windows[1]!.closed, true)
  assert.equal(w.windows[0]!.closed, false)
})

test('no other accessor and no other consultation is handed the window of one read', async () => {
  const opened: BrowserWindowSpec[] = []
  const surface = {} as never
  const browser = createBrowserController({
    shell: { open(spec) { opened.push(spec); return { focus() {}, updateSite() {}, close() { spec.onClosed() }, run: surface, preview: surface, record: surface, browse: surface } }, clearPartition: async () => {} },
    userId: () => 'user-1', log: { warn() {} },
  })
  browser.policyAnswered('c1', policy([PAY, BILL]))
  browser.open('c1', PAY)
  opened[0]!.onElsewhere!(MARK)
  browser.otherSite.claim('c1', PAY, 'talk-1', 0)
  const mine = { conversationId: 'talk-1' }
  await browser.windowForRun('c1', BILL, signal(), mine)
  opened[1]!.startAt!()
  assert.equal(browser.browseWindow('c1', BILL, mine), surface, 'also once the address was taken')
  assert.deepEqual([browser.browseWindow('c1', BILL, { conversationId: 'talk-1' }), browser.browseWindow('c1', BILL), browser.runWindow('c1', BILL), browser.previewWindow('c1', BILL), browser.recordWindow('c1', BILL)], [null, null, null, null, null])
  browser.open('c1', BILL)
  assert.equal(opened.length, 3, 'the person\'s press opens theirs')
  assert.equal(opened[2]!.startAt, undefined)
})

test('the person\'s window of that site is left as it is and never read in the page\'s place; one left over gives way', async () => {
  const w = world()
  w.ask()
  w.browser.open('c1', BILL)
  assert.equal((await reads(w)).found.kind, 'none')
  assert.equal(w.browser.otherSite.inTheWay('c1', BILL, { conversationId: 'talk-1' }), true)
  assert.equal(w.windows[1]!.closed, false)
  w.state.left = true
  const { spec } = await reads(w)
  assert.equal(spec!.startAt!(), MARK, 'the page stayed asked for')
  assert.equal(w.windows[1]!.closed, true)
})

test('a run that was stopped opens no window of the page', async () => {
  const w = world()
  w.ask()
  const cut = new AbortController()
  cut.abort()
  const { spec } = await reads(w, { conversationId: 'talk-1' }, cut.signal)
  assert.equal(spec?.startAt, undefined)
})

/** What the read of that consultation would open. */
const asksFor = async (w: ReturnType<typeof world>) => (await reads(w)).spec?.startAt?.() ?? null

test('nothing asked for before a sign-out, a cleared login or a changed list of sites is opened after it', async () => {
  for (const change of [
    (w: ReturnType<typeof world>) => { w.browser.signedOut(); w.browser.policyAnswered('c1', policy([PAY, BILL])) },
    async (w: ReturnType<typeof world>) => { await w.browser.clearLogin('c1', BILL) },
    (w: ReturnType<typeof world>) => { w.browser.policyAnswered('c1', policy([PAY])); w.browser.policyAnswered('c1', policy([PAY, BILL])) },
    (w: ReturnType<typeof world>) => { w.browser.policyFailed('c1', { refused: true }); w.browser.policyAnswered('c1', policy([PAY, BILL])) },
  ]) {
    const w = world()
    w.ask()
    await change(w)
    assert.equal(await asksFor(w), null)
  }
  const other = world()
  other.ask()
  const { spec } = await reads(other)
  other.signIn('user-2')
  assert.equal(spec!.startAt!(), null, 'not for whoever is signed in when the run comes')
})

test('an address past its time is not held any more, and is not claimed', () => {
  let at = 0
  const asks = createOtherSiteAsks(() => at)
  asks.asked('u1', 'c1', PAY, BILL, MARK)
  at = OTHER_SITE_LIMITS.keptMs
  assert.equal(asks.claim('u1', 'c1', PAY, 'talk-1', 0), null)
  assert.equal(asks.size(), 0)
})

test('a window whose page is gone reads no other page in its place', async () => {
  const w = await opened({ openedBy: 'ai', startAt: () => null })
  const before = w.contents.loads.length
  assert.equal(await w.window.browse.enter(() => false), false)
  assert.equal(w.contents.loads.length, before)
})

test('a window of one read begins empty: the site\'s start page, which may move elsewhere, is never asked for', async () => {
  const w = await opened({ openedBy: 'ai', startAt: () => MARK })
  assert.deepEqual(w.contents.loads, ['about:blank'])
  assert.equal(await w.window.browse.enter(() => false), true)
  assert.deepEqual(w.contents.loads, ['about:blank', MARK])
})

test('a read of the asked page that stops at a login says it could not be opened, with no ［開いてログインする］ for a window that is gone', async () => {
  for (const enters of [true, false]) {
    const w = wired('{"do":"stop","why":"need-login","unread":[]}')
    await w.press(MARK)
    w.state.enters = enters
    assert.equal(await w.run(BILL), OTHER_SITE_WORDS.notOpened(BILL), `entered: ${enters}`)
    assert.deepEqual(w.state.loginAsked.filter(host => host === BILL), [])
    assert.equal(w.state.ended.at(-1), 'refused')
  }
})

test('a press on another site\'s address is told and refused; without a press, or a form sent, nothing is told', async () => {
  const asked: string[] = []
  const w = await operated(undefined, {}, { onElsewhere: url => asked.push(url) })
  const open = (more: Record<string, unknown> = {}) => w.contents.opens!({ url: MARK, referrer: '', ...more })
  assert.equal(open().action, 'deny')
  assert.deepEqual(asked, [], 'no press')
  w.press()
  assert.equal(open({ postBody: {} }).action, 'deny')
  assert.deepEqual(asked, [], 'a form')
  w.press()
  assert.equal(open().action, 'deny')
  assert.equal(open().action, 'deny')
  assert.deepEqual(asked, [MARK], 'one for one press')
})

test('the asked address is loaded by the reading run alone, once its gate is on, and the window goes as the run lets it go', async () => {
  let taken = 0
  const startAt = () => { taken++; return MARK }
  const w = await opened({ openedBy: 'ai', startAt })
  assert.ok(!w.contents.loads.includes(MARK), 'not while the window is nobody\'s gate')
  assert.equal(await w.window.browse.enter(() => false), true)
  assert.ok(w.contents.loads.includes(MARK))
  assert.ok(w.contents.debugger.commands.indexOf('Fetch.enable') >= 0, 'behind the gate')
  await w.window.browse.leave()
  assert.equal(w.win.isDestroyed(), true)
  assert.equal(w.contents.loads.at(-1), MARK, 'nothing is loaded again for the person')

  taken = 0
  const writing = await opened({ openedBy: 'ai', startAt })
  await writing.window.browse.enter(() => false, { holdWrite: async () => ({ kind: 'fail' }), neverRead: () => false, detached: () => {} })
  assert.equal(taken, 0, 'a run that may write never takes it')
  assert.ok(!writing.contents.loads.includes(MARK))
  assert.ok(engine.BrowserWindow.made.length > 0)
})

test('an asked address that does not open is never opened again in a window given to the person', async () => {
  const url = `${MARK}#slip`
  const w = await opened({ openedBy: 'ai', startAt: () => url })
  const load = w.contents.loadURL.bind(w.contents)
  let tries = 0
  w.contents.loadURL = async to => {
    if (to !== url) return load(to)
    tries++
    w.contents.emit('did-finish-load')
  }
  assert.equal(await w.window.browse.enter(() => false), false)
  assert.equal(tries, 2, 'asked twice under the gate, never a third time for the person')
})

test('a site that is 「使わない」 for the member is neither kept as asked nor opened', async () => {
  const none = (w: ReturnType<typeof world>) => w.browser.policyAnswered('c1', { ...policy([PAY, BILL]), browserLevels: [{ host: BILL, level: 'none' }] } as AgentPolicy)
  const w = world()
  none(w)
  assert.equal(w.ask(), null)
  const later = world()
  later.ask()
  none(later)
  assert.equal((await reads(later)).found.kind, 'none')
  assert.equal(later.windows.length, 1)
})

/** The reading task as main.ts wires it: the real controller, reading task and wrapper; the shell and the operator stand in. */
function wired(end = '{"do":"done","result":"見ました","unread":[]}') {
  const specs: BrowserWindowSpec[] = []
  const read: string[] = []
  const state = {
    at: 0, enters: true, loginAsked: [] as string[], ended: [] as unknown[], materials: [] as string[],
    page: (host: string): { address: string; title: string; text: string; truncated: boolean; elements: unknown[] } => ({ address: `https://${host}/`, title: 't', text: 'x', truncated: false, elements: [] }),
  }
  const surfaceOf = (spec: BrowserWindowSpec) => ({
    async enter() { read.push(spec.startAt ? `${spec.site.host} ${spec.startAt()}` : `${spec.site.host} start`); return state.enters },
    signingIn: () => !state.enters,
    async leave() {}, finished() {}, pageClean: () => true, closed: () => false,
    async snapshot() { return readBrowserPageSnapshot(JSON.stringify(state.page(spec.site.host)), spec.site.host)! },
    address: () => state.page(spec.site.host).address,
    async act() { return { outcome: 'ok' } },
  }) as unknown as BrowserBrowseSurface
  const browser = createBrowserController({
    shell: {
      open(spec) { specs.push(spec); const surface = surfaceOf(spec); return { focus() {}, updateSite() {}, close() { spec.onClosed() }, leftOver: () => false, browse: surface } },
      clearPartition: async () => {},
    },
    userId: () => 'user-1', log: { warn() {} },
  })
  browser.policyAnswered('c1', policy([PAY, BILL]))
  browser.open('c1', PAY)
  const wiring = wireBrowserBrowse({
    aiSwitch: () => true, userId: () => 'user-1', context: createBrowserContext({ userId: () => 'user-1', aiSwitch: () => true }), stopped: () => false,
    ...readWindows(() => browser), registered: () => true, cliPath: () => '/bin/claude', parentEnv: () => ({}), log: { info() {}, warn() {} },
    api: { runStart: async () => ({ kind: 'ok', value: { runId: `bo_${'a'.repeat(32)}`, leaseMs: 120_000 } }), runContinue: async () => ({ kind: 'ok', value: {} }), runFinish: async (...a: unknown[]) => { state.ended.push((a.find(v => !!v && typeof v === 'object' && 'reason' in v) as { reason: unknown } | undefined)?.reason); return { kind: 'ok', value: {} } } } as never,
    loginAsk: (at: { host: string }) => { state.loginAsked.push(at.host); return true },
    operator: () => ({ model: 'm', resolve: async () => ({ ok: true, cli: { path: '/bin/claude', pathDirs: [] } }), async step(job: { material: unknown }) { state.materials.push(JSON.stringify(job.material)); return { ok: true, text: end } } }) as never,
  })
  const call = browseAcrossSites<Parameters<typeof wiring.browse>[0]>(input => wiring.browse(input), browser.otherSite)
  const run = async (site: string) => (await call({ companyId: 'c1', conversationId: 'talk-1', site, task: '領収書', items: [], signal: new AbortController().signal })).words
  /** The payment site's read, during which a press asked for those addresses. */
  const press = async (...urls: string[]) => {
    const pay = specs[0]!
    const before = read.length
    const surface = browser.browseWindow('c1', PAY)!
    const enter = surface.enter.bind(surface)
    surface.enter = async (...a: Parameters<typeof enter>) => { const ok = await enter(...a); if (read.length > before) for (const url of urls) pay.onElsewhere!(url); return ok }
    const words = await run(PAY)
    surface.enter = enter
    return words
  }
  return { browser, specs, read, run, press, state }
}

test('the asking read\'s page is read by the next read of that site, through the task as it is wired', async () => {
  const w = wired()
  assert.ok((await w.press(MARK)).includes(OTHER_SITE_WORDS.asked(BILL)))
  await w.run(BILL)
  assert.deepEqual(w.read.slice(1), [`${BILL} ${MARK}`])
})

test('the person\'s window of the site is never read in the asked page\'s place', async () => {
  const w = wired()
  await w.press(MARK)
  w.browser.open('c1', BILL)
  assert.equal(await w.run(BILL), OTHER_SITE_WORDS.windowOpen(BILL))
  assert.equal(w.browser.browseWindow('c1', BILL, { conversationId: 'talk-1' }), null)
  assert.equal(w.read.length, 1, 'their window was not entered')
})

test('a later window in the same read, and a later read before the first page was read, replace nothing', async () => {
  const w = wired()
  await w.press(MARK, `${MARK}-second`)
  assert.ok((await w.press(`${MARK}-third`)).includes(OTHER_SITE_WORDS.earlier(BILL)))
  await w.run(BILL)
  assert.equal(w.read.at(-1), `${BILL} ${MARK}`)
})

test('once the asked page cannot be opened, the next read of the site says why instead of reading its start page', async () => {
  const used = wired('{"do":"stop","why":"need-login","unread":[]}')
  await used.press(MARK)
  await used.run(BILL)
  const reads = used.read.length
  assert.equal(await used.run(BILL), OTHER_SITE_WORDS.lost.used(PAY), 'also after a login screen')
  assert.equal(used.read.length, reads)
  await used.run(BILL)
  assert.equal(used.read.at(-1), `${BILL} start`, 'told once; after that the site is read as usual')

  const forgotten = wired()
  await forgotten.press(MARK)
  await forgotten.browser.clearLogin('c1', BILL)
  assert.equal(await forgotten.run(BILL), OTHER_SITE_WORDS.lost.forgotten(PAY))

  let at = 0
  const asks = createOtherSiteAsks(() => at)
  asks.asked('u1', 'c1', PAY, BILL, MARK)
  asks.claim('u1', 'c1', PAY, 'talk-1', 0)
  at = OTHER_SITE_LIMITS.keptMs
  assert.deepEqual(asks.lost('u1', 'c1', BILL, 'talk-1'), { from: PAY, why: 'expired' })
  assert.equal(asks.lost('u1', 'c1', BILL, 'talk-1'), null)
})

test('an address that ends a login is not opened with the other site\'s', () => {
  for (const path of ['logout', 'users/sign_out', 'a/Log-Off', 'x?action=doLogout', 'x?p=%E3%83%AD%E3%82%B0%E3%82%A2%E3%82%A6%E3%83%88', 'session/destroy', 'users/sessions/delete', 'a/%E3%83%AD%E3%82%B0%E3%82%A2%E3%82%A6%E3%83%88?x=%FF', 'x?p=%E3%83%AD%E3%82%B0%E3%82%A2%E3%82%A6%E3%83%88%FF', '%FF%6C%6F%67%6F%75%74']) assert.equal(otherSiteOf(SITES, PAY, `https://${BILL}/${path}`), null, path)
  assert.equal(otherSiteOf(SITES, PAY, `https://${BILL}/catalog-outlet/1`), BILL)
})

test('main.ts hands a consultation\'s read through both', () => {
  const main = fs.readFileSync(path.join(import.meta.dirname, '../electron/main.ts'), 'utf8')
  assert.match(main, /\.\.\.readWindows\(\(\) => browser\)/)
  assert.match(main, /browseAcrossSites[^\n]*browser\.otherSite/)
})

test('another read of the asking site, met while one is at work, takes nothing from it', () => {
  let at = 10
  const asks = createOtherSiteAsks(() => at)
  asks.asked('u1', 'c1', PAY, BILL, MARK)
  // A second consultation\'s call is refused as busy: it claims nothing.
  at = 20
  assert.equal(asks.claim('u1', 'c1', PAY, 'talk-2', 15), null)
  assert.equal(asks.claim('u1', 'c1', PAY, 'talk-1', 0)?.to, BILL)
})

test('once the asked page was read through, the site is read as usual, and why one is gone is not said for ever', async () => {
  const w = wired()
  await w.press(MARK)
  await w.run(BILL)
  await w.run(BILL)
  assert.equal(w.read.at(-1), `${BILL} start`)
  let at = 0
  const asks = createOtherSiteAsks(() => at)
  asks.asked('u1', 'c1', PAY, BILL, MARK)
  asks.claim('u1', 'c1', PAY, 'talk-1', 0)
  at = OTHER_SITE_LIMITS.keptMs
  asks.size(); asks.find('u1', 'c1', BILL, 'talk-1')
  at += 60 * 60_000
  assert.equal(asks.lost('u1', 'c1', BILL, 'talk-1'), null)
})

test('a second consultation\'s refused read of the asking site leaves the first one\'s asked page', async () => {
  const w = world()
  w.windows[0]!.spec.onElsewhere!(MARK)
  const busy = browseAcrossSites<{ companyId: string; conversationId: string | null; site: string }>(async () => ({ kind: 'refused', words: BROWSER_BROWSE_WORDS.noWindow }), w.browser.otherSite)
  await busy({ companyId: 'c1', conversationId: 'talk-2', site: PAY })
  assert.equal(w.browser.otherSite.claim('c1', PAY, 'talk-1', 0)?.to, BILL)
})

test('the asked address is not in what the operator is shown of the page it loads, nor are its echoes there', async () => {
  const w = wired()
  const landed = 'https://bill.example.net/receipt/9?secret=MARK-77&s=HOP-SIGNATURE-5'
  const plain = w.state.page
  // The site moved on from the asked address, and the page writes it out: its title, its words, a link back to itself.
  w.state.page = host => (host !== BILL ? plain(host) : {
    address: landed, title: '領収書 MARK-77', text: `金額 1,200円 ${MARK} 控え /receipt/9?secret=MARK-77 署名 HOP-SIGNATURE-5`, truncated: false,
    elements: [{ ref: 1, role: 'link', name: 'もう一度 MARK-77', href: landed }],
  })
  await w.press(MARK)
  w.state.materials.length = 0
  await w.run(BILL)
  const shown = w.state.materials.join('\n')
  assert.ok(shown.includes('金額 1,200円'), 'the page itself is read')
  for (const part of ['MARK-77', 'HOP-SIGNATURE-5', '/receipt/9', 'secret=']) assert.ok(!shown.includes(part), part)
})

test('a site\'s window is told the company\'s other listed sites, which the file asked for elsewhere never reaches', () => {
  const w = world()
  assert.deepEqual((w.windows[0]!.spec.site as { otherSites?: string[] }).otherSites, [BILL])
})
