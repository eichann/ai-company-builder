/**
 * 「サイトを使えるようにする」 from end to end without a window: the app's own main-process code (its AI tool, the asker's card, the
 * notices, the decision, the policy the next reply reads) against the real routes, services and database, for two people on
 * two PCs. Only the sign-in, the windows and the AI are stood in for.
 *
 * Guards that the pieces fit, which each side's own tests cannot: what the AI's card holds is what the press sends; the
 * notice names the request the admin's card opens; and after the one yes the asker's next reply has the site, on their PC,
 * without restarting the app — and not before, nor for a request turned down.
 */
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/auth', () => ({
  // Who is signed in is said by the app's cookie, so the two apps never share one.
  getUserFromRequest: vi.fn().mockImplementation(async (request: Request) => {
    const id = /(?:^|; )user=([a-z-]+)/.exec(request.headers.get('cookie') ?? '')?.[1]
    return id ? { id, email: `${id}@example.com`, name: id, image: null, emailVerified: true } : null
  }),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { agentSandboxRoute } from '../../src/routes/agent-sandbox'
import { browserAccessRequestsRoute } from '../../src/routes/browser-access-requests'
import { browserDevicesRoute } from '../../src/routes/browser-devices'
import { notificationsRoute } from '../../src/routes/notifications'
import { services } from '../../src/composition'
import { makeTempDir } from '../../../shared/testing/temp-dirs'
import { createAgentPolicyStore } from '../../../client/electron/services/agent-policy-store'
import { createBrowserAccess, fileAskedCards } from '../../../client/electron/features/browser/access'
import { createBrowserController } from '../../../client/electron/features/browser/controller'
import { createBrowserDevice, createBrowserDeviceKey } from '../../../client/electron/features/browser/device'
import { createNotificationsWatcher } from '../../../client/electron/features/notifications/watcher'
import { createBrowserPcFirst } from '../../../client/electron/browser-request/pc-first'
import { createBrowserSiteAskTool } from '../../../client/electron/browser-request/site-ask-tool'
import { BROWSER_ACCESS_WORDS as W, readBrowserAccessCard, type BrowserAccessCardRef } from '../../../client/shared/browser-access'

const server = new Hono()
for (const route of [agentSandboxRoute, browserAccessRequestsRoute, browserDevicesRoute, notificationsRoute]) server.route('/api/companies/:companyId', route)
const URL_BASE = 'https://acb.example.test'
const SUPPLIES = 'supplies.midori.example'
const CONV = 'conv-1'
let CO = ''
let n = 0

/** One person's app, as main.ts wires these pieces (electron/main.ts); its files are its own. */
function app(userId: string) {
  const dir = makeTempDir('acb-access-app-')
  const base = { baseUrl: () => URL_BASE, cookies: () => [`user=${userId}`], userId: () => userId, fetch: ((url: string, init: RequestInit) => server.request(url, init)) as unknown as typeof fetch }
  const quiet = { log() {}, warn() {}, info() {}, error() {} }
  const key = createBrowserDeviceKey({ box: { available: () => true, encrypt: s => Buffer.from(s), decrypt: b => b.toString() }, dir: () => dir, server: () => URL_BASE })
  const pc = createBrowserDevice({ ...base, key, computerName: () => `${userId} の PC` })
  const browser = createBrowserController({ shell: { open: () => { throw new Error('no window here') }, clearPartition: async () => {} } as never, userId: base.userId, log: quiet })
  const policy = createAgentPolicyStore({ ...base, dir: () => path.join(dir, 'policy'), log: quiet })
  policy.onPolicy((companyId, p) => { browser.policyAnswered(companyId, p) })
  const access = createBrowserAccess({
    ...base, pc, usable: companyId => Promise.all([policy.refresh(companyId), pc.view(companyId)]),
    kept: fileAskedCards(() => path.join(dir, 'asked.json')), newId: () => 'card-1', now: () => new Date().toISOString(),
  })
  const pcFirst = createBrowserPcFirst({ sites: browser.usableHosts, enabledFor: pc.enabledFor, state: async companyId => (await pc.view(companyId)).state, now: () => '' })
  const notices = createNotificationsWatcher({ ...base, onChanged() {}, log: quiet as never, setInterval: () => 0, clearInterval() {} })
  return {
    access, policy,
    /** Whether a reply begun now has ACB's browser for the site (the turn's own rule, without asking the server again). */
    nextReplyHasSite: () => pcFirst.opensHere(CO, SUPPLIES),
    async inbox() { await notices.watch(CO); await notices.refreshNow(CO); return notices.state(CO).notices.items },
    async card(): Promise<BrowserAccessCardRef> {
      const parts: Array<{ data?: unknown }> = []
      const tool = createBrowserSiteAskTool(i => access.offer(i), { companyId: CO, conversationId: CONV, onAppCard: p => { parts.push(p as never) } })
      expect(await tool.execute({ sites: [{ address: `https://${SUPPLIES}/orders?new=1`, level: 'write', purpose: '備品を注文するため' }] })).toBe(W.ai.shown)
      return readBrowserAccessCard(parts[0].data)!
    },
    async read(card: BrowserAccessCardRef) {
      const r = await access.mine(CO, CONV, { kind: 'read', cardId: card.id, asks: card.asks })
      if (!r.ok) throw new Error(r.said)
      return r.state
    },
    async press(card: BrowserAccessCardRef) {
      const state = await this.read(card)
      if (state.kind !== 'ask') throw new Error(state.kind)
      const r = await access.mine(CO, CONV, { kind: 'ask', cardId: card.id, asks: card.asks, seen: state.preview.seen })
      if (!r.ok) throw new Error(r.said)
      return r.state
    },
  }
}

const join = (userId: string, role: string, at: string) =>
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${userId}`, userId, CO, role, at, at)

beforeEach(() => {
  initDatabase()
  CO = `e2e-co-${++n}`
  const past = new Date(Date.now() - 7_200_000).toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'boss', past, past)
  join('boss', 'owner', past)
  join('hana', 'member', past)
  const on = services.agentBrowser.update({ companyId: CO, userId: 'boss', role: 'owner' }, { mode: 'on', sites: [] })
  if (!on.ok) throw new Error(JSON.stringify(on.body))
})

/** Asked from the AI's card on one PC, and the admin's card as their inbox leads to it. */
async function asked() {
  const hana = app('hana')
  const boss = app('boss')
  await hana.policy.refresh(CO)
  const card = await hana.card()
  expect(await hana.press(card)).toMatchObject({ kind: 'asked', request: { state: 'pending' } })
  const rows = await boss.inbox()
  expect(rows.map(r => r.browserAccess?.state)).toEqual(['pending'])
  const { requestId } = rows[0].browserAccess!
  const shown = await boss.access.decide(CO, requestId, { kind: 'read' })
  if (!shown.ok) throw new Error(shown.said)
  expect(shown.request.card).toMatchObject({ stops: [], sites: [{ host: SUPPLIES, level: 'write' }], pc: { label: 'hana の PC', state: 'pending' } })
  expect(hana.nextReplyHasSite()).toBe(false)
  return { hana, boss, card, requestId, seen: shown.request.card!.seen }
}

it('the AI draws the card, one press asks, one press from the inbox decides, and the asker\'s next reply has the site', async () => {
  const { hana, boss, card, requestId, seen } = await asked()
  expect(await boss.access.decide(CO, requestId, { kind: 'approve', seen })).toMatchObject({ ok: true, request: { state: 'applied' } })
  expect(await boss.inbox()).toEqual([])
  // The asker's notice leads back to the consultation it was asked from; its card, read there, brings the site in.
  const mine = await hana.inbox()
  expect(mine.map(r => r.browserAccess)).toEqual([{ requestId, state: 'applied' }])
  expect(hana.access.consultationOf(CO, requestId)).toBe(CONV)
  expect(await hana.read(card)).toMatchObject({ kind: 'asked', request: { state: 'applied' }, wentOn: false })
  expect(hana.nextReplyHasSite()).toBe(true)
  // Asked for on one PC, by one member: another PC of theirs still has to be registered.
  const other = app('hana')
  await other.policy.refresh(CO)
  expect(other.nextReplyHasSite()).toBe(false)
})

it('turned down: the card says so and the next reply still has no site', async () => {
  const { hana, boss, card, requestId } = await asked()
  expect(await boss.access.decide(CO, requestId, { kind: 'decline' })).toMatchObject({ ok: true })
  expect(await hana.read(card)).toMatchObject({ kind: 'asked', request: { state: 'declined' } })
  await hana.policy.refresh(CO)
  expect(hana.nextReplyHasSite()).toBe(false)
})
