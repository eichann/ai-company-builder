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
import { createBrowserController, type BrowserWindowSpec } from '../electron/features/browser/controller'
import { browseAcrossSites, createOtherSiteAsks, otherSiteOf, OTHER_SITE_LIMITS, OTHER_SITE_WORDS, type OtherSiteDoor } from '../electron/features/browser/other-site'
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
  assert.equal(asks.claim('u1', 'c1', PAY, 'talk-1', 1_000), BILL)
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
  const door: OtherSiteDoor = {
    claim: () => BILL,
    open: (_company, host) => (host === BILL ? { close: () => { events.push('closed') } } : null),
  }
  const read = browseAcrossSites<{ companyId: string; conversationId: string | null; site: string; part?: unknown }>(async input => {
    events.push(`read ${input.site}`)
    return { kind: 'card', runId: 'r', words: '読みました。' }
  }, door)
  const got = await read({ companyId: 'c1', conversationId: 'talk-1', site: PAY })
  assert.equal(got.kind === 'card' && got.words, `読みました。\n${OTHER_SITE_WORDS.asked(BILL)}`)
  assert.ok(!JSON.stringify(got).includes('MARK-77') && !JSON.stringify(got).includes('/receipt'))
  await read({ companyId: 'c1', conversationId: 'talk-1', site: BILL })
  assert.deepEqual(events.slice(1), ['read bill.example.net', 'closed'])

  const busy = browseAcrossSites<{ companyId: string; conversationId: string | null; site: string }>(
    async () => assert.fail('nothing is read'), { claim: () => null, open: () => 'window-open' })
  assert.deepEqual(await busy({ companyId: 'c1', conversationId: 'talk-1', site: BILL }), { kind: 'refused', words: OTHER_SITE_WORDS.windowOpen(BILL) })
})

const policy = (sites: string[]) => parseAgentPolicy({
  version: 'v1',
  sandbox: { mode: 'off', allowedDomains: [], deniedReadPaths: [], onUnavailable: 'record-only', source: 'company' },
  browser: { mode: 'on', sites: sites.map(host => ({ host, level: 'write', assetHosts: [] })), source: 'company' },
}) as AgentPolicy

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
  const ask = (url = MARK) => { pay.spec.onElsewhere!(url); return browser.otherSite.claim('c1', PAY, 'talk-1', 0) }
  return { browser, windows, state, ask, signIn: (id: string | null) => { user = id } }
}

test('the other site\'s window opens only for that consultation, gives the address out once, and is closed with the run', () => {
  const w = world()
  assert.equal(w.ask(), BILL)
  assert.equal(w.windows.length, 1, 'nothing is opened or loaded when it is asked')
  assert.equal(w.browser.otherSite.open('c1', BILL, 'talk-2'), null)
  const got = w.browser.otherSite.open('c1', BILL, 'talk-1')
  assert.ok(got && got !== 'window-open')
  const { spec } = w.windows[1]!
  assert.deepEqual([spec.site.host, spec.openedBy, spec.partition === w.windows[0]!.spec.partition], [BILL, 'ai', false])
  assert.equal(spec.startAt!(), MARK)
  assert.equal(spec.startAt!(), null, 'once')
  got.close()
  assert.equal(w.windows[1]!.closed, true)
  assert.equal(w.windows[0]!.closed, false)
})

test('the person\'s window of that site is left as it is; one left over gives way', () => {
  const w = world()
  w.ask()
  w.browser.open('c1', BILL)
  assert.equal(w.browser.otherSite.open('c1', BILL, 'talk-1'), 'window-open')
  assert.equal(w.windows[1]!.closed, false)
  w.state.left = true
  const got = w.browser.otherSite.open('c1', BILL, 'talk-1')
  assert.ok(got && got !== 'window-open', 'the page stayed asked for')
  assert.equal(w.windows[1]!.closed, true)
})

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
    assert.equal(w.browser.otherSite.open('c1', BILL, 'talk-1'), null)
  }
  const other = world()
  other.ask()
  const startAt = (() => { const got = other.browser.otherSite.open('c1', BILL, 'talk-1'); assert.ok(got && got !== 'window-open'); return other.windows[1]!.spec.startAt! })()
  other.signIn('user-2')
  assert.equal(startAt(), null, 'not for whoever is signed in when the run comes')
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

test('a site that is 「使わない」 for the member is neither kept as asked nor opened', () => {
  const w = world()
  w.browser.policyAnswered('c1', { ...policy([PAY, BILL]), browserLevels: [{ host: BILL, level: 'none' }] } as AgentPolicy)
  assert.equal(w.ask(), null)
  assert.equal(w.browser.otherSite.open('c1', BILL, 'talk-1'), null)
  const later = world()
  later.ask()
  later.browser.policyAnswered('c1', { ...policy([PAY, BILL]), browserLevels: [{ host: BILL, level: 'none' }] } as AgentPolicy)
  assert.equal(later.browser.otherSite.open('c1', BILL, 'talk-1'), null, 'also one asked for before')
})
