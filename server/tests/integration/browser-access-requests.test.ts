/**
 * 「サイトを使えるようにする」 (services/browser-access-requests.ts) against the real composition and database, on two unlike
 * made-up sites. Guards (each mutation-checked):
 * - only an owner / admin decides; nobody else sees another's request; the AI's tokens reach none of it (entrances.known.ts);
 * - the press decides exactly what the card said: any change since (a site, the person's level, the PC — another PC of the same
 *   name included, the browser part) refuses it, nothing written;
 * - all or nothing, even when the last change is the one refused;
 * - once: a second press, by anyone, changes nothing; the same ask repeated is the same request;
 * - never lowers; a site whose registration would change another setting unseen is left to the admin console.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { Hono } from 'hono'
import { BROWSER_DEVICE_HEADER } from '../../../shared/core/browser-device'
import { NOTIFICATION_LIST_MAX } from '../../../shared/types/notifications'
import type { BrowserAccessAsk, BrowserAccessCard, BrowserAccessRequestView } from '../../../shared/types/browser-access-requests'
import { db, initDatabase } from '../../src/db'
import { browserAccessRequestsRoute } from '../../src/routes/browser-access-requests'
import { services } from '../../src/composition'
import { BROWSER_ACCESS_NOTICE_PREFIX } from '../../src/services/browser-access-requests'
import type { Member } from '../../src/services/access'

const app = new Hono()
app.route('/api/companies/:companyId', browserAccessRequestsRoute)

// 備品の申請 and 研修の申し込み: two sites with nothing in common.
const SUPPLIES = 'supplies.midori.example'
const TRAINING = 'learn.aozora.example'
const ask = (address: string, level: 'read' | 'write' = 'write', purpose = '申請の出し方を見る'): BrowserAccessAsk => ({ address, level, purpose })
const BOTH = [ask(`https://${SUPPLIES}/new`), ask(TRAINING, 'read', '研修の空きを見る')]
const KEY = (c: string) => `v1.${c.repeat(42)}A`

let n = 0
let CO: string
let owner: Member, admin: Member, hana: Member, ken: Member
const value = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => { if (!r.ok) throw new Error(JSON.stringify(r.body)); return r.value }
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)
const svc = () => services.browserAccessRequests
const setting = (sites: Array<{ host: string; level: 'read' | 'write' | 'delete' }>, mode: 'on' | 'off' = 'on') =>
  value(services.agentBrowser.update(owner, { mode, sites: sites.map(s => ({ ...s, assetHosts: [] })) }))
const register = (m: Member, key: string, label = 'ノート PC') => {
  const d = value(services.browserDevices.register(m, key, { label })).device
  return d.state === 'none' ? '' : d.id
}
const card = (m: Member, sites = BOTH, key: string = KEY('a')): BrowserAccessCard => value(svc().preview(m, key, { sites }))
const send = (m: Member, sites = BOTH, key: string = KEY('a')) => svc().ask(m, key, { sites, seen: card(m, sites, key).seen })
const read = (m: Member, id: string): BrowserAccessRequestView => value(svc().get(m, id))
const press = (m: Member, id: string, seen = read(m, id).card?.seen ?? 'none') => svc().approve(m, id, { seen })
/** Everything a decision may change, as the services tell it. */
const state = () => ({
  settings: services.agentBrowser.policyFor(hana), history: value(services.agentBrowser.get(owner)).history.length,
  grants: value(services.browserSiteGrants.view(owner)).grants, pcs: value(services.browserDevices.list(owner)).items.map(d => [d.id, d.state]),
  signIns: value(services.agentBrowser.get(owner)).signIns,
})
const may = (m: Member, host: string, effect: 'read' | 'write') => services.browserSiteGrants.allows(m, host, effect)
const notices = (m: Member) => (db.prepare('SELECT dedupe_key AS k FROM notifications WHERE company_id = ? AND user_id = ?').all(CO, m.userId) as Array<{ k: string }>)
  .map(r => r.k).filter(k => k.startsWith(BROWSER_ACCESS_NOTICE_PREFIX))

function join(userId: string, role: Member['role'], at = new Date(Date.now() - 3_600_000).toISOString()): Member {
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${userId}-${++n}`, userId, CO, role, at, at)
  return { companyId: CO, userId, role }
}

beforeEach(() => {
  initDatabase()
  CO = `bar-co-${++n}`
  const past = new Date(Date.now() - 7_200_000).toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'bar-owner', past, past)
  owner = join('bar-owner', 'owner'); admin = join('bar-admin', 'admin'); hana = join('bar-hana', 'member'); ken = join('bar-ken', 'member')
  setting([])
  register(hana, KEY('a'))
})

describe('one card, one press', () => {
  it('registers the sites, gives the asker their level and makes their PC usable; nobody else gets 変えてよい', () => {
    const asked = value(send(hana))
    expect(asked).toMatchObject({ state: 'pending', mine: true, asks: [{ host: SUPPLIES, level: 'write' }, { host: TRAINING, level: 'read' }] })
    expect(may(hana, SUPPLIES, 'read')).toBe(false)
    const shown = read(admin, asked.id)
    expect(shown.card).toMatchObject({ stops: [], ready: false, pc: { label: 'ノート PC', state: 'pending' } })
    expect(shown.card!.sites.map(s => [s.siteLevel, s.opensToAll])).toEqual([[null, true], [null, true]])
    expect(value(press(admin, asked.id))).toMatchObject({ state: 'applied', decidedBy: { userId: admin.userId }, card: null })
    expect([may(hana, SUPPLIES, 'write'), may(hana, TRAINING, 'read'), may(hana, TRAINING, 'write')]).toEqual([true, true, false])
    // What the card says of the others: their AI may read it now, and only read.
    expect([may(ken, SUPPLIES, 'read'), may(ken, SUPPLIES, 'write')]).toEqual([true, false])
    expect(services.browserDevices.gate.check(hana, KEY('a'), null).ok).toBe(true)
    expect(value(services.agentBrowser.get(owner)).history[0].change).toMatchObject({ run: asked.id })
    expect(code(send(hana))).toBe('BROWSER_ACCESS_NOTHING')
  })

  it('an owner\'s own press is the decision', () => {
    register(owner, KEY('o'))
    expect(value(send(owner, BOTH, KEY('o')))).toMatchObject({ state: 'applied', decidedBy: { userId: owner.userId } })
    expect(may(owner, SUPPLIES, 'write')).toBe(true)
    expect(notices(admin)).toEqual([])
  })

  it('never lowers: a site at 消してよい stays, a person at 変えてよい stays, other sites are untouched', () => {
    setting([{ host: SUPPLIES, level: 'delete' }, { host: 'other.example.net', level: 'read' }])
    value(services.browserSiteGrants.set(owner, hana.userId, { host: SUPPLIES, level: 'write' }))
    const id = value(send(hana, [ask(SUPPLIES, 'read'), ask(TRAINING, 'read')])).id
    expect(read(admin, id).card!.sites[0]).toMatchObject({ ready: true, opensToAll: false })
    value(press(admin, id))
    expect(services.agentBrowser.policyFor(hana).sites.map(s => [s.host, s.level])).toEqual([[SUPPLIES, 'delete'], ['other.example.net', 'read'], [TRAINING, 'read']])
    expect(may(hana, SUPPLIES, 'write')).toBe(true)
  })

  it('a site not registered yet shows the asker\'s 使わない, and the press lifts it for them', () => {
    setting([{ host: SUPPLIES, level: 'read' }])
    value(services.browserSiteGrants.set(owner, hana.userId, { host: SUPPLIES, level: 'none' }))
    setting([])
    const id = value(send(hana, [ask(SUPPLIES, 'read')])).id
    expect(read(admin, id).card!.sites[0].personLevel).toBe('none')
    value(press(admin, id))
    expect(may(hana, SUPPLIES, 'read')).toBe(true)
  })

  it('the card names the hosts an address could be taken for: registered, or in the same ask', () => {
    setting([{ host: SUPPLIES, level: 'read' }])
    expect(card(hana, [ask('supplies.midorl.example')]).sites[0].alike).toEqual([{ host: SUPPLIES, registered: true }])
    expect(card(hana, [ask(SUPPLIES), ask('supplies.mid0ri.example')]).sites.map(s => s.alike)).toEqual([[], [{ host: SUPPLIES, registered: true }]])
    setting([])
    expect(card(hana, [ask(SUPPLIES), ask('supplies.mid0ri.example')]).sites.map(s => s.alike.map(a => a.registered))).toEqual([[false], [false]])
  })
})

describe('who', () => {
  it('a member decides nothing, their own ask included; another member\'s request reads as none', () => {
    const id = value(send(hana)).id
    const before = state()
    const seen = read(admin, id).card!.seen
    expect(code(svc().approve(hana, id, { seen }))).toBe('BROWSER_ACCESS_FORBIDDEN')
    expect(code(svc().decline(hana, id))).toBe('BROWSER_ACCESS_FORBIDDEN')
    for (const r of [svc().get(ken, id), svc().approve(ken, id, { seen }), svc().decline(ken, id)]) expect(code(r)).toBe('BROWSER_ACCESS_NOT_FOUND')
    expect(svc().list(ken).requests).toEqual([])
    expect(svc().list(owner).requests.map(r => r.id)).toEqual([id])
    expect(state()).toEqual(before)
  })

  it('the request of someone who left, or came back since, is nobody\'s to decide', () => {
    const id = value(send(hana)).id
    const { seen } = read(admin, id).card!
    db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, hana.userId)
    expect(code(svc().approve(admin, id, { seen }))).toBe('BROWSER_ACCESS_NOT_FOUND')
    join(hana.userId, 'member', new Date(Date.now() + 1000).toISOString())
    expect(code(svc().approve(admin, id, { seen }))).toBe('BROWSER_ACCESS_NOT_FOUND')
    expect(svc().list(admin).requests).toEqual([])
    expect(svc().notice(admin, `${BROWSER_ACCESS_NOTICE_PREFIX}${id}`)).toBeNull()
  })

  it('owners and admins are told once, while it waits; then the asker is told what was decided', () => {
    const id = value(send(hana)).id
    value(send(hana))
    const key = `${BROWSER_ACCESS_NOTICE_PREFIX}${id}`
    const done = `${BROWSER_ACCESS_NOTICE_PREFIX}done:${id}`
    expect([notices(owner), notices(admin), notices(hana)]).toEqual([[key], [key], []])
    expect(svc().notice(admin, key)).toMatchObject({ requestId: id, state: 'pending', text: expect.stringMatching(/Name bar-hana.*supplies\.midori\.example ほか1件/) })
    expect(svc().notice(hana, key)).toBeNull()
    value(svc().decline(admin, id))
    expect(svc().notice(owner, key)).toBeNull()
    expect(notices(hana)).toEqual([done])
    expect(svc().notice(hana, done)).toMatchObject({ requestId: id, state: 'declined', text: expect.stringContaining('見送りました') })
    expect(svc().notice(owner, done)).toBeNull()
    expect(may(hana, SUPPLIES, 'read')).toBe(false)
  })
})

it('the inbox says which request a notice is of; once decided, the others who could decide are told to read again', () => {
  const id = value(send(hana)).id
  const mineOf = (m: Member) => value(services.notifications.list(m)).items.flatMap(i => (i.browserAccess ? [{ requestId: i.browserAccess.requestId, state: i.browserAccess.state }] : []))
  expect([mineOf(owner), mineOf(admin), mineOf(hana)]).toEqual([[{ requestId: id, state: 'pending' }], [{ requestId: id, state: 'pending' }], []])
  // Newer notices, more than a list holds, never push a waiting one off; with the company's records on too.
  const row = db.prepare("SELECT * FROM notifications WHERE user_id = ? AND dedupe_key = ?").get(owner.userId, `browser_access_request:${id}`) as Record<string, unknown>
  const later = new Date(Date.parse(String(row.created_at)) + 60_000).toISOString()
  const cols = Object.keys(row)
  for (let i = 0; i < NOTIFICATION_LIST_MAX + 5; i++) {
    db.prepare(`INSERT INTO notifications (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .run(...cols.map(c => (c === 'id' ? `n-later${i}` : c === 'kind' ? 'company_restored' : c === 'dedupe_key' ? `later:${i}` : c === 'created_at' ? later : row[c])))
  }
  expect(value(services.notifications.list(owner)).items.length).toBe(NOTIFICATION_LIST_MAX + 1)
  expect(mineOf(owner)).toEqual([{ requestId: id, state: 'pending' }])
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, later, owner.userId)
  expect([mineOf(owner), mineOf(admin), mineOf(hana)]).toEqual([[{ requestId: id, state: 'pending' }], [{ requestId: id, state: 'pending' }], []])
  const heard: string[] = []
  const open = services.push.open(CO, owner.userId, { send: e => { heard.push(e.kind) }, close: () => {} } as never)
  value(press(admin, id))
  expect(heard).toContain('notifications')
  if (open.ok) open.close()
  expect([mineOf(owner), mineOf(admin), mineOf(hana)]).toEqual([[], [], [{ requestId: id, state: 'applied' }]])
})

describe('one thing to decide, one row', () => {
  // Every row the member's inbox shows, of whatever kind: a second notice of the same ask must not hide behind a filter.
  const rows = (m: Member) => value(services.notifications.list(m)).items
  // Records on: with them off the inbox shows no PC's notice at all, and these would pass for nothing.
  beforeEach(() => { db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, new Date().toISOString(), owner.userId) })
  const own = (host: string, purpose = '別の理由') => [ask(host, 'write', purpose)]
  /** As the app's one press on a PC not registered yet. */
  const firstPress = (m: Member, key: string, sites = BOTH) => {
    value(services.browserDevices.register(m, key, { label: 'はじめての PC', asking: true }))
    return value(send(m, sites, key)).id
  }

  it.each<[string, (id: string) => void, number]>([
    ['decided', id => value(press(admin, id)), 1],
    ['turned down', id => value(svc().decline(admin, id)), 1],
    ['taken back', id => value(svc().withdraw(ken, id)), 0],
  ])('a first-time asker is one row to the admins, none once %s, and hears of it once', (_, end, told) => {
    const before = rows(admin).length
    const id = firstPress(ken, KEY('k'))
    expect([rows(admin).length - before, rows(owner).length - before]).toEqual([1, 1])
    end(id)
    expect([rows(admin).length, rows(owner).length]).toEqual([before, before])
    expect(rows(ken)).toHaveLength(told)
  })

  it('a PC the member registers themself is told as before; an admin\'s that waits too, the press being no request', () => {
    const before = rows(owner).length
    register(ken, KEY('k'))
    expect(rows(owner)).toHaveLength(before + 1)
    register(admin, KEY('d'))
    value(services.browserDevices.revoke(owner, value(services.browserDevices.list(owner)).items.find(d => d.userId === admin.userId)!.id))
    value(services.browserDevices.register(admin, KEY('d'), { label: 'PC', asking: true }))
    expect(rows(owner)).toHaveLength(before + 2)
  })

  describe('ended without a yes, a PC registered with the press', () => {
    const KEN = KEY('k')
    const ends: Array<[string, (id: string) => unknown]> = [
      ['turned down', id => value(svc().decline(admin, id))], ['taken back', id => value(svc().withdraw(ken, id))]]
    const pc = (m: Member = ken) => value(services.browserDevices.mine(m, KEN))
    beforeEach(() => { setting([{ host: SUPPLIES, level: 'read' }]) })

    it.each(ends)('%s: it ends too, so for a site registered already they register it again, which reaches the admins, or ask again', (_, end) => {
      const before = rows(admin).length
      end(firstPress(ken, KEN))
      expect(pc().state).toBe('revoked')
      // The site is registered: no request is needed, only the PC, from Settings.
      register(ken, KEN)
      expect(pc().state).toBe('pending')
      expect(rows(admin)).toHaveLength(before + 1)
      value(services.browserDevices.withdraw(ken, KEN))
      // …and no stop is remembered against it: the next request is one press, as the first.
      const again = firstPress(ken, KEN)
      expect(read(admin, again).card).toMatchObject({ stops: [], pc: { state: 'pending', stoppedBefore: null } })
      expect(rows(admin)).toHaveLength(before + 1)
      value(press(admin, again))
      expect(services.browserDevices.gate.check(ken, KEN, null).ok).toBe(true)
    })

    it.each(ends)('%s: one they registered themself, one usable by now and one an admin stopped stay as they are', (_, end) => {
      register(ken, KEN)
      end(value(send(ken, BOTH, KEN)).id)
      expect(pc().state).toBe('pending')
      value(services.browserDevices.withdraw(ken, KEN))
      const second = firstPress(ken, KEN)
      const mine = pc()
      value(services.browserDevices.enable(admin, mine.state === 'none' ? '' : mine.id))
      end(second)
      expect(pc().state).toBe('enabled')
      value(services.browserDevices.withdraw(ken, KEN))
      const third = firstPress(ken, KEN)
      const now = pc()
      value(services.browserDevices.revoke(owner, now.state === 'none' ? '' : now.id))
      end(third)
      expect(pc()).toMatchObject({ state: 'revoked', revokeReason: 'admin', revokedBy: owner.userId })
    })

    it.each(ends)('%s: it stays while another request waits for it, and ends with the last one', (_, end) => {
      const first = firstPress(ken, KEN)
      const other = value(send(ken, own('other.example.net'), KEN)).id
      end(first)
      expect(pc().state).toBe('pending')
      end(other)
      expect(pc().state).toBe('revoked')
    })

    it('the ask itself never arrived: pressed again it is told, or taken back in Settings and registered there', () => {
      const before = rows(admin).length
      value(services.browserDevices.register(ken, KEN, { label: 'PC', asking: true }))
      const id = firstPress(ken, KEN)
      expect(rows(admin)).toHaveLength(before + 1)
      value(svc().withdraw(ken, id))
      value(services.browserDevices.register(ken, KEN, { label: 'PC', asking: true }))
      value(services.browserDevices.withdraw(ken, KEN))
      register(ken, KEN)
      expect(rows(admin)).toHaveLength(before + 1)
    })
  })

  it('asked again for another reason, or for part of it, it is the request that waits; another level, site or PC is another', () => {
    const id = value(send(hana)).id
    expect(value(send(hana, own(SUPPLIES))).id).toBe(id)
    expect(value(send(hana, [BOTH[1], BOTH[0]])).id).toBe(id)
    expect(notices(admin)).toHaveLength(1)
    register(hana, KEY('b'))
    for (const again of [send(hana, [ask(SUPPLIES, 'read')]), send(hana, own('other.example.net')), send(hana, BOTH, KEY('b'))]) expect(value(again).id).not.toBe(id)
  })

  it('an admin\'s own press decides only what they read, never more that they asked for before', () => {
    const id = value(send(hana)).id
    const promoted: Member = { ...hana, role: 'admin' }
    db.prepare("UPDATE memberships SET role = 'admin' WHERE company_id = ? AND user_id = ?").run(CO, hana.userId)
    expect(value(send(promoted, own(SUPPLIES)))).toMatchObject({ state: 'applied', asks: [{ host: SUPPLIES }] })
    expect(services.agentBrowser.policyFor(owner).sites.map(s => s.host)).toEqual([SUPPLIES])
    expect(read(owner, id).state).toBe('pending')
  })

  it('all of it there already, by another way: no row, not counted among the member\'s waiting, and its card says so', () => {
    const ids = Array.from({ length: 5 }, (_, i) => value(send(hana, own(`site${i}.example.net`))).id)
    expect(code(send(hana))).toBe('BROWSER_ACCESS_LIMIT')
    setting([{ host: 'site0.example.net', level: 'write' }])
    value(services.browserSiteGrants.set(owner, hana.userId, { host: 'site0.example.net', level: 'write' }))
    expect(svc().notice(admin, `${BROWSER_ACCESS_NOTICE_PREFIX}${ids[0]}`)).not.toBeNull()
    value(press(admin, ids[1]))
    // The PC came with that one: nothing is left of the first either.
    expect(read(hana, ids[0])).toMatchObject({ state: 'pending', card: { ready: true } })
    expect(rows(admin).flatMap(r => r.browserAccess?.requestId ?? []).sort()).toEqual(ids.slice(2).sort())
    expect(code(send(hana))).toBe('ok')
  })

  it('made an admin after it was sent, they have its row too, once', () => {
    const id = value(send(hana)).id
    expect(rows(ken).filter(r => r.browserAccess)).toEqual([])
    const promoted: Member = { ...ken, role: 'admin' }
    db.prepare("UPDATE memberships SET role = 'admin' WHERE company_id = ? AND user_id = ?").run(CO, ken.userId)
    for (let i = 0; i < 2; i++) expect(rows(promoted).flatMap(r => r.browserAccess?.requestId ?? [])).toEqual([id])
    value(press(promoted, id))
    expect(rows(promoted).filter(r => r.browserAccess)).toEqual([])
  })

  it('an app without the card is told what to do next; one with it gets the text without that', () => {
    value(send(hana))
    const row = rows(admin).find(r => r.browserAccess)!
    expect(row.text).toMatch(/ACB アプリを新しい版に/)
    expect(row.browserAccess!.words).toMatch(/確かめて決めてください$/)
  })
})

describe('what is pressed is what was read', () => {
  it.each<[string, () => void]>([
    ['the site was registered meanwhile', () => setting([{ host: SUPPLIES, level: 'read' }])],
    ['a look-alike was registered meanwhile', () => setting([{ host: 'supplies.midorl.example', level: 'read' }])],
    ['the PC was stopped', () => { value(services.browserDevices.withdraw(hana, KEY('a'))) }],
    ['the asker\'s browser part was turned off', () => { value(services.agentBrowser.setOverride(owner, hana.userId, { mode: 'off' })) }],
  ])('%s: refused, nothing written, and the card reads as things are now', (_, change) => {
    const id = value(send(hana)).id
    const { seen } = read(admin, id).card!
    change()
    const before = state()
    expect(code(svc().approve(admin, id, { seen }))).toBe('BROWSER_ACCESS_CHANGED')
    expect(state()).toEqual(before)
    expect(read(admin, id)).toMatchObject({ state: 'pending' })
    expect(read(admin, id).card!.seen).not.toBe(seen)
  })

  it('the asker\'s own level changed meanwhile: refused', () => {
    setting([{ host: SUPPLIES, level: 'write' }])
    const id = value(send(hana, [ask(SUPPLIES)])).id
    const { seen } = read(admin, id).card!
    value(services.browserSiteGrants.set(owner, hana.userId, { host: SUPPLIES, level: 'none' }))
    expect(code(svc().approve(admin, id, { seen }))).toBe('BROWSER_ACCESS_CHANGED')
    expect(may(hana, SUPPLIES, 'read')).toBe(false)
  })

  it('a card read on one PC never sends another of the same name', () => {
    const { seen } = card(hana)
    register(hana, KEY('b'))
    expect(code(svc().ask(hana, KEY('b'), { sites: BOTH, seen }))).toBe('BROWSER_ACCESS_CHANGED')
    expect(svc().list(hana).requests).toEqual([])
  })

  it('a card read for other sites, or for less, sends nothing', () => {
    const { seen } = card(hana, [ask(SUPPLIES, 'read')])
    expect(code(svc().ask(hana, KEY('a'), { sites: [ask(SUPPLIES, 'write')], seen }))).toBe('BROWSER_ACCESS_CHANGED')
  })

  it('an unrelated change of the company\'s setting does not stop the press', () => {
    const id = value(send(hana)).id
    const { seen } = read(admin, id).card!
    setting([{ host: 'unrelated.umi.test', level: 'read' }])
    expect(code(svc().approve(admin, id, { seen }))).toBe('ok')
  })
})

it('a press read as only asking never decides: made an admin meanwhile, the asker reads the card again', () => {
  const read = value(svc().preview(hana, KEY('a'), { sites: BOTH }))
  expect(read.decides).toBe(false)
  const before = state()
  const promoted: Member = { ...hana, role: 'admin' }
  expect(code(svc().ask(promoted, KEY('a'), { sites: BOTH, seen: read.seen }))).toBe('BROWSER_ACCESS_CHANGED')
  expect(state()).toEqual(before)
  expect(value(svc().preview(promoted, KEY('a'), { sites: BOTH })).decides).toBe(true)
})

describe('all or nothing, once', () => {
  it('the last change refused undoes the ones before it', () => {
    const id = value(send(hana)).id
    const before = state()
    // The PC's enabling fails after the sites and the level were written.
    db.exec(`CREATE TEMP TRIGGER bar_fail BEFORE UPDATE ON browser_devices WHEN NEW.state = 'enabled' BEGIN SELECT RAISE(IGNORE); END`)
    try {
      expect(code(press(admin, id))).toBe('BROWSER_DEVICE_STATE_CHANGED')
    } finally { db.exec('DROP TRIGGER bar_fail') }
    expect(state()).toEqual(before)
    expect(read(admin, id).state).toBe('pending')
    value(press(admin, id))
    expect(may(hana, SUPPLIES, 'write')).toBe(true)
  })

  it('two admins on the same card, or one pressing twice: the second changes nothing', () => {
    const id = value(send(hana)).id
    const { seen } = read(admin, id).card!
    expect(code(svc().approve(admin, id, { seen }))).toBe('ok')
    const after = state()
    expect(code(svc().approve(owner, id, { seen }))).toBe('BROWSER_ACCESS_DECIDED')
    expect(code(svc().approve(admin, id, { seen }))).toBe('BROWSER_ACCESS_DECIDED')
    expect(code(svc().decline(owner, id))).toBe('BROWSER_ACCESS_DECIDED')
    expect(state()).toEqual(after)
    expect(read(owner, id).decidedBy?.userId).toBe(admin.userId)
  })

  it('the same ask repeated is the same request; a member has a few waiting at most', () => {
    const first = value(send(hana)).id
    expect(value(send(hana)).id).toBe(first)
    for (let i = 0; i < 4; i++) value(send(hana, [ask(`more${i}.example.net`)]))
    expect(code(send(hana, [ask('one-too-many.example.net')]))).toBe('BROWSER_ACCESS_LIMIT')
  })

  it('its asker alone takes it back, while it waits: nothing changes and the admins\' notice goes', () => {
    const id = value(send(hana)).id
    const { seen } = read(admin, id).card!
    const before = state()
    expect(code(svc().withdraw(admin, id))).toBe('BROWSER_ACCESS_FORBIDDEN')
    expect(code(svc().withdraw(ken, id))).toBe('BROWSER_ACCESS_NOT_FOUND')
    expect(value(svc().withdraw(hana, id))).toMatchObject({ state: 'withdrawn', card: null })
    expect(code(svc().approve(admin, id, { seen }))).toBe('BROWSER_ACCESS_DECIDED')
    expect(code(svc().withdraw(hana, id))).toBe('BROWSER_ACCESS_DECIDED')
    // Gone, not hidden: a hidden one would still take a place on the admins' list.
    expect([notices(owner), notices(admin)]).toEqual([[], []])
    expect(state()).toEqual(before)
    // Asked again, it is a new request.
    expect(value(send(hana)).id).not.toBe(id)
  })

  it('the database keeps what was asked and what was decided', () => {
    const id = value(send(hana)).id
    const set = (sql: string) => () => db.prepare(`UPDATE browser_access_requests SET ${sql} WHERE company_id = ? AND id = ?`).run(CO, id)
    expect(set(`sites = '[]'`)).toThrow(/keeps what it asks for/)
    value(svc().decline(admin, id))
    expect(set(`state = 'applied'`)).toThrow(/stays decided/)
  })
})

describe('what the press cannot settle', () => {
  const stopsOf = (m: Member, sites = BOTH) => card(m, sites).stops

  it('more sites than a company may have: said on the card, refused, nothing changed', () => {
    setting(Array.from({ length: 49 }, (_, i) => ({ host: `site${i}.unrelated.test`, level: 'read' as const })))
    expect(stopsOf(hana, [ask(SUPPLIES)])).toEqual([])
    const id = value(send(hana)).id
    const before = state()
    expect(read(admin, id).card!.stops).toEqual([{ code: 'site-limit', words: expect.stringContaining('50件まで') }])
    expect(code(press(admin, id))).toBe('BROWSER_ACCESS_STOPPED')
    expect(state()).toEqual(before)
  })

  describe('a PC stopped before', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }) })
    afterEach(() => { vi.useRealTimers() })
    const later = <T>(r: T): T => { vi.setSystemTime(Date.now() + 1000); return r }
    const again = (m: Member) => later(register(m, KEY('a')))
    const own = (m: Member) => later(value(services.browserDevices.withdraw(m, KEY('a'))))
    const stop = (id: string) => later(value(services.browserDevices.revoke(owner, id)))
    const pcOf = (m: Member) => value(services.browserDevices.list(owner)).items.find(d => d.userId === m.userId && d.state !== 'revoked')!.id

    it.each<[string, () => void]>([
      ['by an owner', () => stop(pcOf(hana))],
      ['by an owner, then by the member themself', () => { stop(pcOf(hana)); again(hana); own(hana) }],
      ['by an owner, when it was another member\'s', () => stop(again(ken))],
      ['by an owner, after an admin had made it usable', () => { value(services.browserDevices.enable(admin, pcOf(hana))); later(null); stop(pcOf(hana)) }],
      ['by an owner, then made usable only by their own registering, as an admin at the time', () => {
        stop(pcOf(hana)); again(hana); own(hana)
        again({ ...hana, role: 'admin' }); own(hana)
      }],
    ])('%s: the card says when and by whom, and only the PCs\' screen brings it back', (_, before) => {
      later(null)
      before()
      const waits = again(hana)
      const id = value(send(hana)).id
      expect(read(admin, id).card).toMatchObject({ pc: { state: 'pending', stoppedBefore: { at: expect.any(String), by: { userId: owner.userId, name: `Name ${owner.userId}` } } } })
      const was = state()
      expect(code(press(admin, id))).toBe('BROWSER_ACCESS_STOPPED')
      expect(state()).toEqual(was)
      value(services.browserDevices.enable(admin, waits))
      expect(code(press(admin, id))).toBe('ok')
      expect(may(hana, SUPPLIES, 'write')).toBe(true)
    })

    it.each<[string, () => void]>([
      ['only by the member themself', () => own(hana)],
      ['by an owner, made usable by an admin since, then by the member themself', () => {
        stop(pcOf(hana)); value(services.browserDevices.enable(admin, again(hana))); later(null); own(hana)
      }],
    ])('%s: the one press is enough', (_, before) => {
      later(null)
      before()
      again(hana)
      const id = value(send(hana)).id
      expect(read(admin, id).card).toMatchObject({ stops: [], pc: { state: 'pending', stoppedBefore: null } })
      expect(code(press(admin, id))).toBe('ok')
      expect(services.browserDevices.gate.check(hana, KEY('a'), null).ok).toBe(true)
    })
  })

  it('a stop made after the card was read refuses the press', () => {
    const theirs = register(ken, KEY('a'))
    const id = value(send(hana)).id
    const { seen } = read(admin, id).card!
    value(services.browserDevices.revoke(owner, theirs))
    expect(code(svc().approve(admin, id, { seen }))).toBe('BROWSER_ACCESS_CHANGED')
  })

  it('a site another site signs in with, or lends from, or registered before: said on the card, refused, nothing changed', () => {
    setting([{ host: SUPPLIES, level: 'read' }, { host: 'old.example.net', level: 'read' }])
    value(services.agentBrowser.setSignIns(owner, { host: SUPPLIES, providers: [{ host: 'login.example.net', pathPrefixes: ['/'] }] }))
    value(services.agentBrowser.setSignIns(owner, { host: 'old.example.net', providers: [{ host: 'id.example.net', pathPrefixes: ['/'] }] }))
    value(services.agentBrowser.setSiteParts(owner, { host: SUPPLIES, assetHosts: ['img.example.net'], scriptHosts: [], loginHelpers: [] }))
    setting([{ host: SUPPLIES, level: 'read' }])
    for (const host of ['login.example.net', 'img.example.net', 'old.example.net']) {
      const id = value(send(hana, [ask(host)])).id
      const before = state()
      expect(read(admin, id).card!.stops, host).toHaveLength(1)
      expect(code(press(admin, id)), host).toBe('BROWSER_ACCESS_STOPPED')
      expect(state()).toEqual(before)
    }
  })

  it('the browser part off, this PC not registered or stopped: nothing is asked', () => {
    setting([], 'off')
    expect(stopsOf(hana)).toHaveLength(1)
    expect(code(send(hana))).toBe('BROWSER_ACCESS_STOPPED')
    setting([])
    expect(code(svc().ask(hana, KEY('z'), { sites: BOTH, seen: card(hana, BOTH, KEY('z')).seen }))).toBe('BROWSER_ACCESS_STOPPED')
    value(services.browserDevices.withdraw(hana, KEY('a')))
    expect(code(send(hana))).toBe('BROWSER_ACCESS_STOPPED')
    expect(svc().list(hana).requests).toEqual([])
  })

  it('a badly formed ask is refused before anything is read', () => {
    const p = (sites: unknown) => code(svc().preview(hana, KEY('a'), { sites }))
    for (const sites of [[], Array.from({ length: 11 }, (_, i) => ask(`s${i}.example.com`)), [ask('http://plain.example.com')], [ask(SUPPLIES), ask(`https://${SUPPLIES}/x`)],
      [{ ...ask(SUPPLIES), level: 'delete' }], [ask(SUPPLIES, 'read', ' ')], [ask(SUPPLIES, 'read', '見る\n許可済み')], [ask(SUPPLIES, 'read', '見る\u202E')], [{ ...ask(SUPPLIES), more: 1 }]]) {
      expect(p(sites), JSON.stringify(sites)).toBe('BROWSER_ACCESS_BAD')
    }
  })
})

it('over HTTP: the PC is the header\'s, the member asks, the admin decides', async () => {
  const call = async (m: Member, method: string, path: string, body?: unknown) => {
    currentUser.id = m.userId
    const res = await app.request(`/api/companies/${CO}/${path}`, { method, headers: { 'Content-Type': 'application/json', [BROWSER_DEVICE_HEADER]: KEY('a') }, ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: res.status, data: ((await res.json()) as { data?: never }).data as never as BrowserAccessCard & BrowserAccessRequestView & { requests: BrowserAccessRequestView[] } }
  }
  const { seen } = (await call(hana, 'POST', 'browser-access-preview', { sites: BOTH })).data
  const { id } = (await call(hana, 'POST', 'browser-access-requests', { sites: BOTH, seen })).data
  const theirs = (await call(admin, 'GET', 'browser-access-requests')).data.requests[0]
  expect(theirs.id).toBe(id)
  expect((await call(hana, 'POST', `browser-access-requests/${id}/approve`, { seen: theirs.card!.seen })).status).toBe(403)
  expect((await call(admin, 'POST', `browser-access-requests/${id}/approve`, { seen: theirs.card!.seen })).data.state).toBe('applied')
  expect((await call(admin, 'POST', `browser-access-requests/${id}/decline`)).status).toBe(409)
  expect((await call(hana, 'GET', `browser-access-requests/${id}`)).data.state).toBe('applied')
})
