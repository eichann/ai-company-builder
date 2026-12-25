/**
 * 「ブラウザ操作」 の記録 on the server (services/browser-recordings.ts, shared/core/browser-recording.ts; agent-browser.md
 * "Recording"; design memo D2 / D3), against a real database and the real PC service. The site is fictional.
 *
 * Guards: only a recording in its kept form is stored — a value, a token field, an unmasked address, label or key, a
 * dangling reference is refused (the server's own check, whatever the app sent); sending needs this PC (an enabled
 * registration, or the owner's exception), the company's 「使う」 and the domain registered; who reads: the sender (only
 * what they sent while a member this time) and current owners / admins — not another member, not another company, not
 * someone who left; the sender's leaving keeps it for the company; deleting removes the content; 30 days later it is
 * gone (every read leaves it out, the server clock deletes it).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sha256TokenDigest } from '../../src/adapters/system'
import { createBrowserDeviceService, type BrowserDeviceService } from '../../src/services/browser-devices'
import { createBrowserRecordingService, type BrowserRecordingService } from '../../src/services/browser-recordings'
import { createBrowserSiteGrants, type BrowserSiteGrants } from '../../src/services/browser-site-grants'
import { createBrowserSkillDraftService } from '../../src/services/browser-skill-drafts'
import type { BrowserOperationSettings } from '../../../shared/core/browser-operation'
import {
  BROWSER_RECORDING_FORMAT, BROWSER_RECORDING_LIMITS, browserAddressPattern, browserJsonShape, browserKeyPattern, browserLabel, browserRecordingLine, browserRecordingProblem, type BrowserRecordingContent,
} from '../../../shared/core/browser-recording'
import { browserSkillDraftFrom } from '../../../shared/core/browser-skill-draft'
import type { BrowserDeviceView } from '../../../shared/types/browser-devices'
import type { Member } from '../../src/services/access'
import type { Refusal } from '../../src/services/outcome'

const T0 = Date.parse('2026-11-25T00:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const CO = 'co-1'
const OTHER_CO = 'co-2'
const owner: Member = { companyId: CO, userId: 'u-owner', role: 'owner' }
const admin: Member = { companyId: CO, userId: 'u-admin', role: 'admin' }
const alice: Member = { companyId: CO, userId: 'u-alice', role: 'member' }
const bob: Member = { companyId: CO, userId: 'u-bob', role: 'member' }
const otherOwner: Member = { companyId: OTHER_CO, userId: 'u-other', role: 'owner' }
const DOMAIN = 'shop.example.test'

let conn: Database.Database
let now: number
let policy: BrowserOperationSettings
let dev: BrowserDeviceService
let svc: BrowserRecordingService
let grants: BrowserSiteGrants
const iso = (ms: number) => new Date(ms).toISOString()
const ids = { newId: () => randomBytes(8).toString('hex'), newToken: () => randomBytes(32).toString('hex') }
const clock = { now: () => iso(now), nowMs: () => now }
const newKey = () => `v1.${randomBytes(32).toString('base64url')}`

function join(companyId: string, userId: string, role: string, at = iso(T0 - 3_600_000)) {
  conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${companyId}-${userId}`, userId, companyId, role, at, at)
}
function leave(companyId: string, userId: string) {
  conn.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(companyId, userId)
}
function value<T>(r: { ok: true; value: T } | Refusal): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)
const status = (r: { ok: boolean; kind?: string }) => (r.ok ? 'ok' : r.kind)

/** A PC registered by `m` and enabled by an owner of its company. */
function enabledPc(m: Member): string {
  const key = newKey()
  const asked = value(dev.register(m, key, { label: 'PC' }))
  // An owner / admin's own registration is usable at once.
  if (asked.device.state === 'pending') value(dev.enable(m.companyId === CO ? owner : otherOwner, (asked.device as BrowserDeviceView).id))
  return key
}

/** A recording as the app writes it (the shapes the core's rules produce). */
function recording(domain = DOMAIN): BrowserRecordingContent {
  return {
    format: 1, domain,
    steps: [
      { id: 1, kind: 'page', address: '/orders/{n}?tab' },
      { id: 2, kind: 'send', method: 'GET', override: null, address: '/api/orders/{n}', fields: [], status: 200, answerKeys: ['id', 'items[].id', 'end_date'], after: null, count: 1 },
      { id: 3, kind: 'input', label: '受付終了日', name: 'end_date', value: '値1', from: { step: 2, key: 'end_date' } },
      { id: 4, kind: 'click', target: 'button', label: '保存', address: null },
      { id: 5, kind: 'send', method: 'POST', override: 'PATCH', address: '/api/orders/{n}', fields: [{ name: 'end_date', value: '値1', from: null }], status: 200, answerKeys: null, after: 4, count: 1 },
      { id: 6, kind: 'click', target: 'link', label: null, address: '/customers/{n}' },
    ],
    hosts: [{ host: 'cdn.example-assets.test', loaded: true }],
  }
}
const send = (m: Member, key: string | undefined, content: unknown = recording(), domain = DOMAIN) => svc.send(m, key, { domain, content })

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  for (const co of [CO, OTHER_CO]) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u-owner', iso(T0), iso(T0))
  join(CO, owner.userId, 'owner'); join(CO, admin.userId, 'admin'); join(CO, alice.userId, 'member'); join(CO, bob.userId, 'member')
  join(OTHER_CO, otherOwner.userId, 'owner')
  now = T0
  policy = { mode: 'on', sites: [{ host: DOMAIN, level: 'read', assetHosts: [] }] }
  const data = sqliteCompanyData(conn)
  dev = createBrowserDeviceService({ companyData: data, transactions: sqliteTransactions(conn), clock, ids, tokenDigest: sha256TokenDigest, accounts: { byIds: () => new Map() } })
  const memberships = sqliteMembershipRepository(conn)
  grants = createBrowserSiteGrants({ companyData: data, transactions: sqliteTransactions(conn), clock, memberships, browserPolicy: () => policy })
  svc = createBrowserRecordingService({
    companyData: data, clock, ids, memberships,
    accounts: { byIds: ids => new Map(ids.map(id => [id, { name: `Name ${id}`, email: `${id}@example.com` }])) },
    siteGrants: grants, devices: dev.gate, transactions: sqliteTransactions(conn),
    drafts: createBrowserSkillDraftService({ companyData: data, clock, ids, memberships, transactions: sqliteTransactions(conn) }),
  })
})

describe('what may be stored (the server\'s own check)', () => {
  it('a recording in its kept form passes', () => {
    expect(browserRecordingProblem(recording(), DOMAIN)).toBeNull()
    // An answer or a body that is a JSON array at its root (Codex review): `[]`, `[].id`.
    const rooted = recording()
    ;(rooted.steps[1] as { answerKeys: string[] }).answerKeys = browserJsonShape([{ id: 42, tags: ['a'] }]).keys
    ;(rooted.steps[4] as { fields: unknown[] }).fields = [{ name: '[]', value: '値1', from: null }]
    expect((rooted.steps[1] as { answerKeys: string[] }).answerKeys).toEqual(['[].id', '[].tags'])
    expect(browserRecordingProblem(rooted, DOMAIN)).toBeNull()
    ;(rooted.steps[1] as { answerKeys: string[] }).answerKeys = ['id.[]']
    expect(browserRecordingProblem(rooted, DOMAIN)).not.toBeNull()
    // Keys that are data, and words the person hid.
    const hidden = recording()
    ;(hidden.steps[1] as { answerKeys: string[] }).answerKeys = ['customers', 'customers.{k}', 'customers.{k}.phone']
    ;(hidden.steps[3] as { label: string }).label = '{x}'
    ;(hidden.steps[0] as { address: string }).address = '/orders/{x}?{x}'
    expect(browserRecordingProblem(hidden, DOMAIN)).toBeNull()
  })

  it('a value, a token field, an unmasked address, label or key, or a dangling reference is refused', () => {
    const bad: Array<[string, (c: BrowserRecordingContent) => void]> = [
      ['a raw value instead of a symbol', c => { (c.steps[2] as { value: string }).value = '2026-12-03' }],
      ['a password field kept as a symbol', c => { c.steps[2] = { id: 3, kind: 'input', label: 'パスワード', name: 'password', value: '値1', from: null } }],
      ['a CSRF field sent', c => { (c.steps[4] as { fields: unknown[] }).fields.push({ name: '_token', value: '値2', from: null }) }],
      ['a session field sent', c => { (c.steps[4] as { fields: unknown[] }).fields.push({ name: 'session_id', value: 'empty', from: null }) }],
      ['a field marked secret', c => { (c.steps[4] as { fields: unknown[] }).fields.push({ name: 'note', value: 'secret', from: null }) }],
      ['an id in an address', c => { (c.steps[0] as { address: string }).address = '/orders/48213' }],
      ['a query value', c => { (c.steps[0] as { address: string }).address = '/orders/{n}?tab=detail' }],
      ['an encoded name in an address', c => { (c.steps[0] as { address: string }).address = '/customers/%E5%B1%B1%E7%94%B0' }],
      ['a token in an address', c => { (c.steps[0] as { address: string }).address = '/reset/a8f3k2j9d0s8f7g6h5j4' }],
      ['an unknown placeholder', c => { (c.steps[0] as { address: string }).address = '/orders/{id}' }],
      ['a token spelled around placeholders (never what the rule writes)', c => { (c.steps[0] as { address: string }).address = '/reset/{n}abcdefghijklmnop{n}' }],
      ['a link with its text', c => { (c.steps[5] as { label: string | null }).label = '山田花子さんの注文' }],
      ['a label with an e-mail', c => { (c.steps[3] as { label: string }).label = 'hanako@example.com に送る' }],
      ['a label with a number', c => { (c.steps[3] as { label: string }).label = '注文 48213 を保存' }],
      ['a label with a single digit (review of #846: every digit is masked)', c => { (c.steps[3] as { label: string }).label = '3件を保存' }],
      ['a name with a capital in an address', c => { (c.steps[0] as { address: string }).address = '/users/Yamada' }],
      ['a name with a dot in an address', c => { (c.steps[0] as { address: string }).address = '/users/yamada.taro' }],
      ['a letters-only token in an address', c => { (c.steps[0] as { address: string }).address = '/reset/abcdefghijklmnopqrstuvwxyz' }],
      ['a capitalised answer key', c => { (c.steps[1] as { answerKeys: string[] }).answerKeys.push('Tanaka') }],
      ['a capitalised part of a field name', c => { (c.steps[4] as { fields: unknown[] }).fields.push({ name: 'user[Tanaka]', value: '値2', from: null }) }],
      ['an e-mail as an answer key', c => { (c.steps[1] as { answerKeys: string[] }).answerKeys.push('hanako@example.com') }],
      ['a number as an answer key', c => { (c.steps[1] as { answerKeys: string[] }).answerKeys.push('48213') }],
      ['a non-ASCII answer key', c => { (c.steps[1] as { answerKeys: string[] }).answerKeys.push('山田花子') }],
      ['a reference to a later step', c => { (c.steps[4] as { after: number }).after = 6 }],
      ['a reference to a step that is gone', c => { c.steps.splice(3, 1) }],
      ['a source that is not an answer', c => { (c.steps[2] as { from: unknown }).from = { step: 1, key: 'end_date' } }],
      ['an extra key on a step', c => { (c.steps[3] as Record<string, unknown>).text = 'page text' }],
      ['a body or a header field', c => { (c as unknown as Record<string, unknown>).cookie = 'sid=1' }],
      ['another domain', c => { c.domain = 'other.example.test' }],
      ['the domain as an other host', c => { c.hosts.push({ host: DOMAIN, loaded: true }) }],
      ['ids out of order', c => { (c.steps[1] as { id: number }).id = 1 }],
      ['no step', c => { c.steps = [] }],
    ]
    for (const [what, change] of bad) {
      const c = recording()
      change(c)
      expect(browserRecordingProblem(c, DOMAIN), what).not.toBeNull()
    }
  })

  it('the kept forms: numbers, tokens and anything not a plain lowercase word masked, query keys only, labels without digits or e-mails, applying twice changes nothing', () => {
    expect(browserAddressPattern(`https://${DOMAIN}/orders/48213/items/a8f3k2j9d0s8f7g6h5j4?page=2&q=山田#x`, DOMAIN)).toBe('/orders/{n}/items/{x}?page&q')
    expect(browserAddressPattern(`https://other.example.test/orders/1`, DOMAIN)).toBeNull()
    expect(browserAddressPattern(`http://${DOMAIN}/orders/1`, DOMAIN)).toBeNull()
    expect(browserKeyPattern('48213')).toBe('{n}')
    expect(browserKeyPattern('hanako@example.com')).toBe('{x}')
    expect(browserKeyPattern('山田')).toBe('{x}')
    expect(browserKeyPattern('items[0][name]')).toBe('items[{n}][name]')
    for (const text of ['  保存 ', '注文 48213 を保存', 'hanako@example.com に送る', 'https://x.test/a を開く', '受付終了日'.repeat(20)]) {
      const once = browserLabel(text)
      expect(browserLabel(once)).toBe(once)
      expect(once).not.toMatch(/[0-9]{2}|@/)
    }
  })
})

describe('a write the app stopped before it left (`held`, format 3)', () => {
  const sent = (id: number, extra: Record<string, unknown> = {}) => ({
    id, kind: 'send', method: 'POST', override: null, address: '/api/orders', fields: [{ name: 'title', value: '値1', from: null }],
    status: 200, answerKeys: null, after: null, count: 1, bareQuery: false, held: false, ...extra,
  })
  const stopped = (id: number, extra: Record<string, unknown> = {}) => sent(id, { status: null, held: true, ...extra })
  const without = (step: object, key: string) => Object.fromEntries(Object.entries(step).filter(([k]) => k !== key))
  const of = (steps: unknown[], format = 3) => ({ format, domain: DOMAIN, steps, hosts: [] })
  const problem = (steps: unknown[], format = 3) => browserRecordingProblem(of(steps, format), DOMAIN)

  it('is taken as a write nobody answered; every send of the format says which it is', () => {
    expect(problem([sent(1), stopped(2)])).toBeNull()
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OTHER']) expect(problem([stopped(1, { method })]), method).toBeNull()
    expect(problem([without(sent(1), 'held')])).toBe('send')
    for (const held of ['true', 1, null]) expect(problem([stopped(1, { held })]), String(held)).toBe('send')
    // What format 2 asks of every send still holds.
    expect(problem([stopped(1, { bareQuery: true })])).toBe('send')
  })

  it('never claims an answer, is never a read, and no later value comes from it', () => {
    expect(problem([stopped(1, { status: 200 })])).toBe('send')
    expect(problem([stopped(1, { answerKeys: ['id'] })])).toBe('send')
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(problem([stopped(1, { method })]), method).toBe('send')
    expect(problem([stopped(1), sent(2, { fields: [{ name: 'ref', value: '値1', from: { step: 1, key: 'id' } }] })])).toBe('send')
  })

  it('formats 1 and 2 cannot carry the word: a stopped write is never taken as a sent one of an older format', () => {
    expect(problem([without(stopped(1), 'bareQuery')], 1)).toBe('send')
    expect(problem([stopped(1)], 2)).toBe('send')
  })

  it('the app still writes format 2 (the server that reads 3 goes out first)', () => {
    expect(BROWSER_RECORDING_FORMAT).toBe(2)
  })

  it('is kept as sent, read as stopped (never 「送った」), and gives no write to a draft', () => {
    const key = enabledPc(alice)
    const only = value(send(alice, key, of([stopped(1)])))
    expect(only.draftId).toBeNull()
    const content = value(svc.get(alice, only.id)).content
    expect(content).toEqual(of([stopped(1)]))
    expect(browserRecordingLine(content.steps[0]).kind).toBe('送る前に止めた')
    expect(browserRecordingLine(sent(1) as BrowserRecordingContent['steps'][number]).kind).toBe('送った')
    // Beside a write the site took, only that one is drafted.
    const both = value(send(alice, key, of([sent(1), stopped(2, { address: '/api/notes' })])))
    const drafted = browserSkillDraftFrom([value(svc.get(alice, both.id)).content])
    expect(both.draftId).not.toBeNull()
    expect(drafted.ok && drafted.draft.declaration.writes.map(w => w.path)).toEqual(['/api/orders'])
    expect(drafted.ok && drafted.draft.leftOut).toEqual([{ recording: 0, step: 2, reason: 'no-answer' }])
  })
})

describe('sending', () => {
  it('a member on an enabled PC sends one; it is kept with 30 days to live', () => {
    const r = value(send(alice, enabledPc(alice)))
    expect(r).toMatchObject({ userId: alice.userId, domain: DOMAIN, lines: 6, createdAt: iso(T0), deleteAt: iso(T0 + 30 * DAY), mine: true })
    expect(value(svc.get(alice, r.id)).content).toEqual(recording())
  })

  it('needs this PC, the company\'s 「使う」 and the domain registered', () => {
    expect(code(send(alice, undefined))).toBe('BROWSER_DEVICE_NOT_REGISTERED')
    const pending = newKey()
    value(dev.register(alice, pending, { label: 'x' }))
    expect(code(send(alice, pending))).toBe('BROWSER_DEVICE_PENDING')
    const key = enabledPc(alice)
    policy = { mode: 'off', sites: [{ host: DOMAIN, level: 'read', assetHosts: [] }] }
    expect(code(send(alice, key))).toBe('BROWSER_NOT_ALLOWED')
    policy = { mode: 'on', sites: [{ host: 'other.example.test', level: 'read', assetHosts: [] }] }
    expect(code(send(alice, key))).toBe('BROWSER_NOT_ALLOWED')
    // Registered now: the domain's own recording goes.
    expect(status(send(alice, key, recording('other.example.test'), 'other.example.test'))).toBe('ok')
    // No owner exception (D5): the owner needs this PC's enabled registration too, as for every plan step.
    policy = { mode: 'on', sites: [{ host: DOMAIN, level: 'read', assetHosts: [] }] }
    expect(code(send(owner, undefined))).toBe('BROWSER_DEVICE_NOT_REGISTERED')
    expect(status(send(owner, enabledPc(owner)))).toBe('ok')
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_recordings').get()).toEqual({ n: 2 })
  })

  it('needs the person allowed at least 見るだけ on the domain (「使える人」, the same rule as the AI\'s): 使わない is refused', () => {
    const key = enabledPc(alice)
    value(grants.set(owner, alice.userId, { host: DOMAIN, level: 'none' }))
    expect(code(send(alice, key))).toBe('BROWSER_NOT_ALLOWED')
    value(grants.set(owner, alice.userId, { host: DOMAIN, level: 'read' }))
    expect(status(send(alice, key))).toBe('ok')
    // Owners and admins follow the same table.
    value(grants.set(owner, owner.userId, { host: DOMAIN, level: 'none' }))
    expect(code(send(owner, enabledPc(owner)))).toBe('BROWSER_NOT_ALLOWED')
  })

  it('one member keeps at most 20 recordings in a company at once (each goes after 30 days or when deleted)', () => {
    const key = enabledPc(alice)
    const sent = Array.from({ length: 20 }, () => value(send(alice, key)))
    const refused = send(alice, key)
    expect(code(refused)).toBe('BROWSER_RECORDING_LIMIT')
    expect(refused.ok ? '' : refused.body.error).toMatch(/20件/)
    expect(status(send(bob, enabledPc(bob)))).toBe('ok')
    value(svc.remove(alice, sent[0].id))
    expect(status(send(alice, key))).toBe('ok')
    now = T0 + 30 * DAY
    expect(status(send(alice, key))).toBe('ok')
  })

  it('a recording that is not in its kept form is refused and nothing is stored', () => {
    const key = enabledPc(alice)
    const c = recording()
    ;(c.steps[2] as { value: string }).value = '2026-12-03'
    expect(code(send(alice, key, c))).toBe('BROWSER_RECORDING_BAD')
    expect(code(svc.send(alice, key, { domain: DOMAIN, content: recording(), extra: 1 }))).toBe('BROWSER_RECORDING_BAD')
    const big = recording()
    big.steps = Array.from({ length: BROWSER_RECORDING_LIMITS.steps + 1 }, (_, i) => ({ id: i + 1, kind: 'page' as const, address: '/a' }))
    expect(code(send(alice, key, big))).toBe('BROWSER_RECORDING_BAD')
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_recordings').get()).toEqual({ n: 0 })
  })
})

describe('who reads and deletes', () => {
  it('the sender and current owners / admins read it; another member and another company do not (the same 404 as none)', () => {
    const r = value(send(alice, enabledPc(alice)))
    for (const m of [alice, owner, admin]) expect(value(svc.get(m, r.id)).id).toBe(r.id)
    for (const m of [bob, otherOwner]) {
      expect(code(svc.get(m, r.id))).toBe('BROWSER_RECORDING_NOT_FOUND')
      expect(code(svc.remove(m, r.id))).toBe('BROWSER_RECORDING_NOT_FOUND')
    }
    expect(value(svc.list(bob)).items).toEqual([])
    expect(value(svc.list(otherOwner)).items).toEqual([])
    expect(value(svc.list(alice)).items.map(i => i.id)).toEqual([r.id])
    expect(value(svc.list(admin)).items.map(i => [i.id, i.mine, i.name])).toEqual([[r.id, false, `Name ${alice.userId}`]])
    // A member's own list holds only their own.
    value(send(bob, enabledPc(bob)))
    expect(value(svc.list(alice)).items.map(i => i.id)).toEqual([r.id])
    expect(value(svc.list(owner)).items).toHaveLength(2)
  })

  it('an admin who is demoted reads nothing more at once', () => {
    const r = value(send(alice, enabledPc(alice)))
    expect(status(svc.get({ ...admin, role: 'member' }, r.id))).toBe('not-found')
  })

  it('the sender who left reads nothing — not even after coming back —, and the company keeps it until its 30 days', () => {
    const r = value(send(alice, enabledPc(alice)))
    leave(CO, alice.userId)
    now = T0 + DAY
    join(CO, alice.userId, 'member', iso(now))
    expect(code(svc.get(alice, r.id))).toBe('BROWSER_RECORDING_NOT_FOUND')
    expect(value(svc.list(alice)).items).toEqual([])
    expect(code(svc.remove(alice, r.id))).toBe('BROWSER_RECORDING_NOT_FOUND')
    expect(value(svc.get(owner, r.id)).id).toBe(r.id)
  })

  it('the sender or an owner / admin deletes it, content included', () => {
    const a = value(send(alice, enabledPc(alice)))
    const b = value(send(alice, enabledPc(alice)))
    expect(value(svc.remove(alice, a.id))).toEqual({ deleted: true })
    expect(value(svc.remove(admin, b.id))).toEqual({ deleted: true })
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_recordings').get()).toEqual({ n: 0 })
    expect(code(svc.get(owner, a.id))).toBe('BROWSER_RECORDING_NOT_FOUND')
  })

  it('a stored recording never changes', () => {
    const r = value(send(alice, enabledPc(alice)))
    expect(() => conn.prepare("UPDATE browser_recordings SET content = '{}' WHERE id = ?").run(r.id)).toThrow(/never changes/)
  })
})

describe('30 days', () => {
  it('past its 30 days every read leaves it out, and the server clock deletes it', () => {
    const r = value(send(alice, enabledPc(alice)))
    const other = value(send(otherOwner, enabledPc(otherOwner)))
    now = T0 + 30 * DAY - 1
    expect(value(svc.get(owner, r.id)).id).toBe(r.id)
    expect(svc.expire(CO)).toBe(0)
    now = T0 + 30 * DAY
    expect(code(svc.get(owner, r.id))).toBe('BROWSER_RECORDING_NOT_FOUND')
    expect(value(svc.list(owner)).items).toEqual([])
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_recordings WHERE company_id = ?').get(CO)).toEqual({ n: 1 })
    expect(svc.expire(CO)).toBe(1)
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_recordings WHERE company_id = ?').get(CO)).toEqual({ n: 0 })
    // Another company's is its own clock run's.
    expect(conn.prepare('SELECT id FROM browser_recordings WHERE company_id = ?').get(OTHER_CO)).toEqual({ id: other.id })
  })
})
