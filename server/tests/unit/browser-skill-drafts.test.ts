/**
 * A Skill's draft made from a member's own recordings on the server (services/browser-skill-drafts.ts; agent-browser.md
 * "A Skill's draft from a recording"; design memo 「記録からSkillの下書き」 I1, I2, I5, I6, D2, D5, D9), against a real
 * database, the real recordings and PC services. The site is fictional.
 *
 * Guards (each mutation-checked): the draft is made with the recording, in a savepoint (a failure keeps the recording
 * without a draft, never a draft without its recording); a remake can replace one of the author's own drafts (never
 * anyone else's), so the 10 never fill up by remaking;
 * a draft is its author's alone — another member, an owner, an admin, another company, the author after leaving and
 * coming back get the same 404 and list nothing; only the author's own recordings (sent while a member this time, still
 * kept) are read or used — an owner who reads every recording in the admin console cannot make a draft from someone
 * else's or see it through a draft; a change of `browser.yaml` is taken only when no wider than what the recordings gave
 * (no DELETE, no wide path, no other domain, one budget per recorded target); the base never changes; every change is a
 * compare-and-set on the version; 10 drafts per person; 30 days after the last change.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { parseBrowserSkillDeclaration } from '../../../shared/core/browser-skill'
import { BROWSER_SKILL_STEPS_LIMITS } from '../../../shared/core/browser-skill-steps'
import Database from 'better-sqlite3'
import { randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sha256TokenDigest } from '../../src/adapters/system'
import { createBrowserDeviceService, type BrowserDeviceService } from '../../src/services/browser-devices'
import { createBrowserRecordingService, type BrowserRecordingService } from '../../src/services/browser-recordings'
import { createBrowserSiteGrants } from '../../src/services/browser-site-grants'
import { BROWSER_SKILL_DRAFT_SERVER_LIMITS, BROWSER_SKILL_DRAFT_SERVER_WORDS, createBrowserSkillDraftService, type BrowserSkillDraftService } from '../../src/services/browser-skill-drafts'
import { browserRecordingProblem, type BrowserRecordedSend, type BrowserRecordingContent, type BrowserRecordingStep } from '../../../shared/core/browser-recording'
import { browserSkillDraftFrom } from '../../../shared/core/browser-skill-draft'
import type { BrowserOperationSettings } from '../../../shared/core/browser-operation'
import type { BrowserDeviceView } from '../../../shared/types/browser-devices'
import type { BrowserRecordingSent } from '../../../shared/types/browser-recordings'
import type { BrowserSkillDraftDetail } from '../../../shared/types/browser-skill-drafts'
import type { Member } from '../../src/services/access'
import type { Refusal } from '../../src/services/outcome'

const T0 = Date.parse('2026-11-27T00:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const CO = 'co-1'
const OTHER_CO = 'co-2'
const owner: Member = { companyId: CO, userId: 'u-owner', role: 'owner' }
const admin: Member = { companyId: CO, userId: 'u-admin', role: 'admin' }
const alice: Member = { companyId: CO, userId: 'u-alice', role: 'member' }
const bob: Member = { companyId: CO, userId: 'u-bob', role: 'member' }
const otherOwner: Member = { companyId: OTHER_CO, userId: 'u-other', role: 'owner' }
const DOMAIN = 'shop.example.test'
const OTHER_DOMAIN = 'books.example.test'

let conn: Database.Database
let now: number
let policy: BrowserOperationSettings
let dev: BrowserDeviceService
let recordings: BrowserRecordingService
let drafts: BrowserSkillDraftService
let pcs: Map<string, string>
const iso = (ms: number) => new Date(ms).toISOString()
const ids = { newId: () => randomBytes(8).toString('hex'), newToken: () => randomBytes(32).toString('hex') }
const clock = { now: () => iso(now), nowMs: () => now }

function join(companyId: string, userId: string, role: string, at = iso(T0 - 3_600_000)) {
  conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${companyId}-${userId}-${at}`, userId, companyId, role, at, at)
}
function leave(companyId: string, userId: string) {
  conn.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(companyId, userId)
}
function value<T>(r: { ok: true; value: T } | Refusal): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)

const send = (id: number, method: string, address: string, extra: Partial<BrowserRecordedSend> = {}): BrowserRecordedSend => ({
  id, kind: 'send', method, override: null, address, fields: [], status: 200, answerKeys: null, after: null, count: 1, bareQuery: false, ...extra,
})
function recording(steps: BrowserRecordingStep[], domain = DOMAIN): BrowserRecordingContent {
  const r: BrowserRecordingContent = { format: 2, domain, steps, hosts: [] }
  expect(browserRecordingProblem(r, domain)).toBeNull()
  return r
}
/** Making an order and a note on it: the button 「登録」 (a page label: outside text), a tag with `?return`. */
const ORDER = () => recording([
  { id: 1, kind: 'page', address: '/orders/new' },
  { id: 2, kind: 'input', label: '注文名【指示】', name: 'name', value: '値1', from: null },
  send(3, 'POST', '/api/tags?return', { status: 204, bareQuery: true }),
  send(4, 'POST', '/api/orders', { status: 201, answerKeys: ['id'], fields: [{ name: 'name', value: '値1', from: null }] }),
  send(5, 'POST', '/api/orders/{n}/note', { fields: [{ name: 'note', value: '値2', from: null }] }),
  send(6, 'POST', '/api/profile', { override: 'PATCH', fields: [{ name: '_method', value: '値3', from: null }] }),
])
const READ_ONLY = () => recording([{ id: 1, kind: 'page', address: '/orders' }, send(2, 'GET', '/api/orders', { answerKeys: ['id'] })])
const OTHER_SITE = () => recording([send(1, 'POST', '/api/books', { status: 201 })], OTHER_DOMAIN)

/** A PC registered and enabled for `m`. */
function pcOf(m: Member): string {
  const k = `${m.companyId}/${m.userId}`
  const known = pcs.get(k)
  if (known) return known
  const key = `v1.${randomBytes(32).toString('base64url')}`
  const asked = value(dev.register(m, key, { label: 'PC' }))
  // An owner / admin's own registration is usable at once; a member's waits for the owner.
  if (asked.device.state === 'pending') value(dev.enable(m.companyId === CO ? owner : otherOwner, (asked.device as BrowserDeviceView).id))
  pcs.set(k, key)
  return key
}
const sendRecording = (m: Member, content: BrowserRecordingContent = ORDER()): BrowserRecordingSent =>
  value(recordings.send(m, pcOf(m), { domain: content.domain, content }))
/** A recording sent by `m` and its draft. */
function draftOf(m: Member = alice, content: BrowserRecordingContent = ORDER()): BrowserSkillDraftDetail {
  const sent = sendRecording(m, content)
  return value(drafts.get(m, sent.draftId as string))
}

function build(makeOnSend?: BrowserSkillDraftService['makeOnSend']) {
  const data = sqliteCompanyData(conn)
  const memberships = sqliteMembershipRepository(conn)
  const transactions = sqliteTransactions(conn)
  dev = createBrowserDeviceService({ companyData: data, transactions, clock, ids, tokenDigest: sha256TokenDigest, accounts: { byIds: () => new Map() } })
  const grants = createBrowserSiteGrants({ companyData: data, transactions: sqliteTransactions(conn), clock, memberships, browserPolicy: () => policy })
  drafts = createBrowserSkillDraftService({ companyData: data, clock, ids, memberships, transactions })
  recordings = createBrowserRecordingService({
    companyData: data, clock, ids, memberships, accounts: { byIds: () => new Map() }, siteGrants: grants, devices: dev.gate, transactions,
    drafts: { makeOnSend: makeOnSend ?? drafts.makeOnSend },
  })
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  for (const co of [CO, OTHER_CO]) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u-owner', iso(T0), iso(T0))
  join(CO, owner.userId, 'owner'); join(CO, admin.userId, 'admin'); join(CO, alice.userId, 'member'); join(CO, bob.userId, 'member')
  join(OTHER_CO, otherOwner.userId, 'owner')
  now = T0
  pcs = new Map()
  policy = { mode: 'on', sites: [{ host: DOMAIN, level: 'write', assetHosts: [] }, { host: OTHER_DOMAIN, level: 'write', assetHosts: [] }] }
  build()
})

describe('made when a recording is sent', () => {
  it('a recording with a write the rule keeps gives a draft in the same answer: the base is the core\'s text, nothing written yet', () => {
    const content = ORDER()
    const sent = sendRecording(alice, content)
    expect(sent.draftId).toMatch(/^bd_[0-9a-f]{32}$/)
    expect(sent.draftNote).toContain('下書きができました')
    const d = value(drafts.get(alice, sent.draftId as string))
    const made = browserSkillDraftFrom([content])
    if (!made.ok) throw new Error('fixture')
    expect(d).toMatchObject({ domain: DOMAIN, recordingIds: [sent.id], baseDeclaration: made.draft.text, declaration: made.draft.text, steps: '', triedVersion: null })
    expect(d.name).toMatch(/^draft-[0-9a-f]{6}$/)
    expect(d.notes.writes.find(w => w.marks.includes('updates-existing'))).toBeTruthy()
    // The recording comes back in its stored kept form: the author's own, nothing added or taken away.
    expect(d.sources).toEqual([{ id: sent.id, createdAt: sent.createdAt, content }])
    expect(d.deleteAt).toBe(iso(T0 + 30 * DAY))
  })

  it('a recording with nothing to write is stored without a draft, and says why', () => {
    const sent = sendRecording(alice, READ_ONLY())
    expect(sent.draftId).toBeNull()
    expect(sent.draftNote).toContain('下書きにできる書き込みがありません')
    expect(value(recordings.get(alice, sent.id)).id).toBe(sent.id)
  })

  it('a failure while making the draft keeps the recording, without a draft and with nothing of the draft half-written', () => {
    build((m, rec) => {
      // Half a draft written, then a failure: the savepoint takes the half back.
      drafts.makeOnSend(m, rec)
      throw new Error('halfway')
    })
    const sent = value(recordings.send(alice, pcOf(alice), { domain: DOMAIN, content: ORDER() }))
    expect(sent).toMatchObject({ draftId: null, draftNote: BROWSER_SKILL_DRAFT_SERVER_WORDS.failed })
    expect(value(recordings.list(alice)).items.map(r => r.id)).toEqual([sent.id])
    expect(value(drafts.list(alice)).drafts).toEqual([])
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_skill_drafts').get()).toEqual({ n: 0 })
  })

  it(`at most ${BROWSER_SKILL_DRAFT_SERVER_LIMITS.perMember} drafts per person: the recording is still kept (the company's too), without a draft`, () => {
    for (let i = 0; i < BROWSER_SKILL_DRAFT_SERVER_LIMITS.perMember; i++) sendRecording(alice)
    const sent = sendRecording(alice)
    expect(sent.draftId).toBeNull()
    // The way out is said: ask the AI to delete one, or wait for the 30 days.
    expect(sent.draftNote).toBe(BROWSER_SKILL_DRAFT_SERVER_WORDS.tooMany)
    expect(sent.draftNote).toContain('要らない下書きを消すよう AI に頼むか、30日たつと消えます')
    expect(code(drafts.create(alice, { recordingIds: [sent.id] }))).toBe('BROWSER_SKILL_DRAFT_LIMIT')
    // Another person has their own room.
    expect(sendRecording(bob).draftId).not.toBeNull()
    // One deleted frees a place.
    value(drafts.remove(alice, value(drafts.list(alice)).drafts[0].id))
    expect(code(drafts.create(alice, { recordingIds: [sent.id] }))).toBe('ok')
  })
})

describe('whose (I5, D9): the author alone', () => {
  it('another member, an owner, an admin and another company get the same 404 as none, and list nothing of it', () => {
    const d = draftOf(alice)
    expect(code(drafts.get(alice, `bd_${'0'.repeat(32)}`))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    for (const m of [bob, owner, admin, otherOwner]) {
      expect(code(drafts.get(m, d.id)), m.userId).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
      expect(code(drafts.save(m, d.id, { expectedVersion: d.version, steps: 'x' })), m.userId).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
      expect(code(drafts.remove(m, d.id)), m.userId).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
      expect(value(drafts.list(m)).drafts.map(x => x.id), m.userId).not.toContain(d.id)
    }
    expect(value(drafts.get(alice, d.id)).id).toBe(d.id)
  })

  it('the author who left sees nothing of it — also after coming back', () => {
    const d = draftOf(alice)
    leave(CO, alice.userId)
    expect(code(drafts.get(alice, d.id))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    expect(value(drafts.list(alice))).toEqual({ drafts: [], recordings: [] })
    now = T0 + DAY
    join(CO, alice.userId, 'member', iso(now))
    expect(code(drafts.get(alice, d.id))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    expect(value(drafts.list(alice))).toEqual({ drafts: [], recordings: [] })
    expect(code(drafts.create(alice, { recordingIds: d.recordingIds }))).toBe('BROWSER_RECORDING_NOT_FOUND')
  })
})

describe('what the AI may read (I1, D1): the author\'s own recordings only', () => {
  it('the list holds the author\'s own recordings only — an owner\'s too, although the admin console shows them every one', () => {
    const a = sendRecording(alice)
    const o = sendRecording(owner)
    expect(value(recordings.list(owner)).items.map(r => r.id)).toEqual(expect.arrayContaining([a.id, o.id]))
    expect(value(drafts.list(owner)).recordings.map(r => r.id)).toEqual([o.id])
    expect(value(drafts.list(alice)).recordings.map(r => r.id)).toEqual([a.id])
  })

  it('a draft is never made from someone else\'s recording — by an owner or admin neither — and the answer is the one for none', () => {
    const a = sendRecording(alice)
    for (const m of [owner, admin, bob, otherOwner]) {
      expect(code(drafts.create(m, { recordingIds: [a.id] })), m.userId).toBe('BROWSER_RECORDING_NOT_FOUND')
      expect(code(drafts.create(m, { recordingIds: [`br_${'0'.repeat(32)}`] })), m.userId).toBe('BROWSER_RECORDING_NOT_FOUND')
    }
    // Mixed with one of their own: still refused, nothing made.
    const o = sendRecording(owner)
    const before = value(drafts.list(owner)).drafts.length
    expect(code(drafts.create(owner, { recordingIds: [o.id, a.id] }))).toBe('BROWSER_RECORDING_NOT_FOUND')
    expect(value(drafts.list(owner)).drafts.length).toBe(before)
  })

  it('a recording past its 30 days is no longer handed out; the draft keeps its name', () => {
    const d = draftOf(alice)
    now = T0 + 29 * DAY
    value(drafts.save(alice, d.id, { expectedVersion: d.version, steps: '# 手順' }))
    now = T0 + 31 * DAY
    const later = value(drafts.get(alice, d.id))
    expect(later.sources).toEqual([])
    expect(later.recordingIds).toEqual(d.recordingIds)
  })
})

describe('made again from own recordings (remake)', () => {
  it('1–5 own recordings of one domain, in the order given', () => {
    const first = sendRecording(alice, recording([send(1, 'POST', '/api/tags', { status: 201 })]))
    const second = sendRecording(alice)
    const d = value(drafts.create(alice, { recordingIds: [first.id, second.id], name: 'order-note' }))
    expect(d.recordingIds).toEqual([first.id, second.id])
    expect(d.name).toBe('order-note')
    expect(d.sources.map(s => s.id)).toEqual([first.id, second.id])
    expect(code(drafts.create(alice, { recordingIds: [first.id, second.id], name: 'order-note' }))).toBe('BROWSER_SKILL_DRAFT_NAME_TAKEN')
    const other = sendRecording(alice, OTHER_SITE())
    expect(code(drafts.create(alice, { recordingIds: [first.id, other.id] }))).toBe('BROWSER_SKILL_DRAFT_NONE')
    const six = Array.from({ length: 6 }, () => `br_${randomBytes(16).toString('hex')}`)
    expect(code(drafts.create(alice, { recordingIds: six }))).toBe('BROWSER_SKILL_DRAFT_BAD')
    expect(code(drafts.create(alice, { recordingIds: [first.id, first.id] }))).toBe('BROWSER_SKILL_DRAFT_BAD')
    expect(code(drafts.create(alice, { recordingIds: [first.id], extra: 1 }))).toBe('BROWSER_SKILL_DRAFT_BAD')
    expect(code(drafts.create(alice, { recordingIds: [first.id], name: 'Bad Name' }))).toBe('BROWSER_SKILL_DRAFT_BAD_NAME')
  })
})

describe('a remake replaces a draft (review of #889: remaking never fills the 10)', () => {
  it('the replaced draft goes in the same step; at 10 a remake still works; its name may be kept', () => {
    const first = sendRecording(alice, recording([send(1, 'POST', '/api/tags', { status: 201 })]))
    const second = sendRecording(alice)
    const old = value(drafts.get(alice, first.draftId as string))
    value(drafts.save(alice, old.id, { expectedVersion: old.version, name: 'order-note' }))
    for (let i = 0; i < 8; i++) sendRecording(alice)
    expect(value(drafts.list(alice)).drafts).toHaveLength(10)
    const made = value(drafts.create(alice, { recordingIds: [first.id, second.id], name: 'order-note', replaces: old.id }))
    const ids = value(drafts.list(alice)).drafts.map(d => d.id)
    expect(ids).toHaveLength(10)
    expect(ids).toContain(made.id)
    expect(ids).not.toContain(old.id)
    // Without `replaces` the 10 still hold.
    expect(code(drafts.create(alice, { recordingIds: [first.id] }))).toBe('BROWSER_SKILL_DRAFT_LIMIT')
  })

  it('only one of the author\'s own drafts: anyone else\'s, or one that is gone, is the same 404 and nothing changes', () => {
    const mine = sendRecording(alice)
    const bobs = draftOf(bob)
    const ownerReplacing = drafts.create(owner, { recordingIds: [sendRecording(owner).id], replaces: bobs.id })
    expect(code(ownerReplacing)).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    expect(code(drafts.create(alice, { recordingIds: [mine.id], replaces: bobs.id }))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    expect(code(drafts.create(alice, { recordingIds: [mine.id], replaces: `bd_${'0'.repeat(32)}` }))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    expect(code(drafts.create(alice, { recordingIds: [mine.id], replaces: 'x' }))).toBe('BROWSER_SKILL_DRAFT_BAD')
    expect(value(drafts.get(bob, bobs.id)).id).toBe(bobs.id)
    // A draft that cannot be made replaces nothing.
    const readOnly = sendRecording(alice, READ_ONLY())
    expect(code(drafts.create(alice, { recordingIds: [readOnly.id], replaces: mine.draftId }))).toBe('BROWSER_SKILL_DRAFT_NONE')
    expect(value(drafts.get(alice, mine.draftId as string)).id).toBe(mine.draftId)
  })
})

describe('a change never widens (I2, I6)', () => {
  const base = (d: BrowserSkillDraftDetail) => d.baseDeclaration
  it('narrowing is taken: a write left out, reads added', () => {
    const d = draftOf(alice)
    const narrower = base(d)
      .replace('  - { method: POST, path: "/api/profile", max: 1, fields: { _method: PATCH } }\n', '')
      + 'never_read: ["/orders/{n}/delete"]\n'
    expect(narrower).not.toBe(base(d))
    const saved = value(drafts.save(alice, d.id, { expectedVersion: d.version, declaration: narrower, steps: '# 手順', name: 'order-note' }))
    expect(saved).toMatchObject({ declaration: narrower, steps: '# 手順', name: 'order-note', baseDeclaration: base(d) })
    expect(saved.version).not.toBe(d.version)
  })

  it('a receipt may be added to a write with a body: the number the site answers, of the shape the member gave, goes with every run of the draft (two unlike subjects)', () => {
    for (const s of [
      { domain: DOMAIN, path: '/api/requests', field: 'title', receipt: { label: '受付番号', number: 'R-{n}' } },
      { domain: OTHER_DOMAIN, path: '/reserve/rooms', field: 'day', receipt: { label: '予約番号', number: 'RM-{n}-{x}' } },
    ]) {
      const d = draftOf(alice, recording([send(1, 'POST', s.path, { fields: [{ name: s.field, value: '値1', from: null }] })], s.domain))
      const receipt = `receipt: { label: ${s.receipt.label}, number: "${s.receipt.number}" }`
      const declaration = base(d).replace(/(body: \[[^\]]+\])/, `$1, ${receipt}`)
      expect(declaration).not.toBe(base(d))
      const saved = value(drafts.save(alice, d.id, { expectedVersion: d.version, declaration, steps: '# 手順' }))
      expect(value(drafts.forRun(alice, d.id, saved.version)).declaration.writes[0].receipt).toEqual(s.receipt)
    }
  })

  it('anything wider is refused and nothing changes: a write never recorded, a DELETE, a path from a placeholder, another domain, one target split past its budget', () => {
    const d = draftOf(alice)
    const wider: Array<[string, string, string]> = [
      ['a write never recorded', base(d).replace('/api/tags', '/api/users'), 'not-covered'],
      ['a DELETE', base(d).replace('method: POST, path: "/api/tags"', 'method: DELETE, path: "/api/tags"'), 'deletes'],
      ['a wide path', base(d).replace('path: "/api/tags"', 'path: "/{x}/tags"'), 'wide-path'],
      ['another domain', base(d).replace(`domain: ${DOMAIN}`, `domain: ${OTHER_DOMAIN}`), 'domain'],
    ]
    for (const [what, text, problem] of wider) {
      const r = drafts.save(alice, d.id, { expectedVersion: d.version, declaration: text })
      expect(code(r), what).toBe('BROWSER_SKILL_DRAFT_WIDER')
      if (!r.ok) expect(r.body.problem, what).toBe(problem)
    }
    expect(code(drafts.save(alice, d.id, { expectedVersion: d.version, declaration: 'domain: [' }))).toBe('BROWSER_SKILL_DRAFT_BAD_DECLARATION')
    expect(value(drafts.get(alice, d.id)).declaration).toBe(base(d))
    // One recorded target split into narrower ones keeps one budget: what one recording sent (twice here).
    const items = draftOf(alice, recording([send(1, 'POST', '/api/items/{n}/star'), send(2, 'POST', '/api/items/{n}/star')]))
    expect(items.baseDeclaration).toContain('path: "/api/items/{n}/star", max: 2')
    const split = `domain: ${DOMAIN}\nwrites:\n  - { method: POST, path: "/api/items/1/star", max: 2 }\n  - { method: POST, path: "/api/items/2/star", max: 1 }\n`
    const r = drafts.save(alice, items.id, { expectedVersion: items.version, declaration: split })
    expect(code(r)).toBe('BROWSER_SKILL_DRAFT_WIDER')
    if (!r.ok) expect(r.body.problem).toBe('too-many-uses')
    expect(code(drafts.save(alice, items.id, { expectedVersion: items.version, declaration: split.replace('max: 2', 'max: 1') }))).toBe('ok')
  })

  it('a write the person sends from ACB stays theirs: a save or a remake that drops `confirm: person` is refused, though the base from the recordings never has it (review of #1652)', () => {
    const d = draftOf(alice)
    expect(d.baseDeclaration).not.toContain('confirm')
    const asked = d.declaration.replace('body: ["name"] }', 'body: ["name"], bind: { name: 注文名 }, confirm: person }')
    expect(asked).not.toBe(d.declaration)
    const saved = value(drafts.save(alice, d.id, { expectedVersion: d.version, declaration: asked }))
    // Back to the base (no wider than the recordings, so only the stored text can tell): refused, nothing changes.
    expect(drafts.save(alice, d.id, { expectedVersion: saved.version, declaration: d.baseDeclaration })).toMatchObject({ ok: false, body: { code: 'BROWSER_SKILL_DRAFT_CONFIRM_KEPT' } })
    expect(code(drafts.create(alice, { recordingIds: saved.recordingIds, replaces: d.id }))).toBe('BROWSER_SKILL_DRAFT_CONFIRM_KEPT')
    // Nor dropped by a save (a later save could then add it back without `confirm: person`).
    // (the write that follows it, `{made:w2}`, goes with it)
    const dropped = asked.split('\n').filter(l => !l.includes('w2')).join('\n')
    expect(code(drafts.save(alice, d.id, { expectedVersion: saved.version, declaration: dropped }))).toBe('BROWSER_SKILL_DRAFT_CONFIRM_KEPT')
    expect(value(drafts.get(alice, d.id)).declaration).toBe(asked)
    // Steps alone still change.
    expect(code(drafts.save(alice, d.id, { expectedVersion: saved.version, steps: '# 手順' }))).toBe('ok')
  })

  it('添付: a form sent with a file is drafted with that field in its body; the save that waits for the person\'s press and moves it to `files` is taken', () => {
    const d = draftOf(alice, recording([
      { id: 1, kind: 'page', address: '/apply' },
      send(2, 'POST', '/api/apply', { status: 201, fields: [{ name: 'title', value: '値1', from: null }, { name: 'contract', value: 'file', from: null }] }),
    ]))
    expect(d.declaration).toContain('body: ["contract", "title"]')
    const asked = d.declaration.replace('body: ["contract", "title"] }', 'body: ["title"], show: { title: 件名 }, files: { contract: 契約書 }, confirm: person }')
    expect(asked).not.toBe(d.declaration)
    expect(value(drafts.save(alice, d.id, { expectedVersion: d.version, declaration: asked })).declaration).toBe(asked)
  })

  it('the base never changes (trigger), nor the author, domain or recordings', () => {
    const d = draftOf(alice)
    for (const set of ["base_declaration = 'x'", "base_notes = '{}'", "user_id = 'u-bob'", "domain = 'x.test'", "recording_ids = '[]'"]) {
      expect(() => conn.prepare(`UPDATE browser_skill_drafts SET ${set} WHERE id = ?`).run(d.id), set).toThrow(/keeps its author/)
    }
  })
})

describe('a write only ever stopped before it left (format 3)', () => {
  const stopped = (extra: Partial<BrowserRecordedSend>): BrowserRecordingContent => {
    const r: BrowserRecordingContent = { format: 3, domain: DOMAIN, hosts: [], steps: [send(1, 'POST', '/loans/apply', { status: null, held: true, fields: [{ name: 'purpose', value: '値1', from: null }], ...extra })] }
    expect(browserRecordingProblem(r, DOMAIN)).toBeNull()
    return r
  }

  it('its draft says so in the notes and, whatever is saved, in the steps; the person\'s press stays', () => {
    const d = draftOf(alice, stopped({}))
    expect(d.notes).toEqual({ writes: [{ write: 1, marks: [], held: true, idFields: [] }], leftOut: [] })
    expect(d.steps).toBe('')
    const named = value(drafts.save(alice, d.id, { expectedVersion: d.version, name: 'loan' }))
    expect(named.steps).toBe('')
    const said = value(drafts.save(alice, d.id, { expectedVersion: named.version, steps: '# 貸し出し\n1. 申し込む\n' }))
    expect(said.steps).toMatch(/^# 貸し出し\n1\. 申し込む\n\n## まだ確かめていないこと\n\n.*受け付けるかをまだ確かめていません/)
    // Saved again as it is: once only. Taken out by whoever writes the steps: put back.
    const again = value(drafts.save(alice, d.id, { expectedVersion: said.version, steps: said.steps }))
    expect([again.steps, again.version]).toEqual([said.steps, said.version])
    expect(value(drafts.save(alice, d.id, { expectedVersion: said.version, steps: '# 貸し出し\n1. 申し込む\n' })).steps).toBe(said.steps)
    expect(value(drafts.forRun(alice, d.id, said.version)).steps).toBe(said.steps)
    expect(code(drafts.save(alice, d.id, { expectedVersion: said.version, declaration: d.declaration.replace(/, confirm: person, show: all/, '') }))).toBe('BROWSER_SKILL_DRAFT_WIDER')
    // A draft of writes the site took says nothing of it.
    const taken = draftOf()
    expect(value(drafts.save(alice, taken.id, { expectedVersion: taken.version, steps: '# 手順\n' })).steps).toBe('# 手順\n')
  })

  it('one no card can show is not drafted, and the sender is told why', () => {
    const sent = sendRecording(alice, stopped({ fields: null }))
    expect(sent.draftId).toBeNull()
    expect(sent.draftNote).toContain('下書きには入れていません')
  })
})

describe('changes: the version, the name, the size', () => {
  it('a change needs the version read; the later of two gets 409 with the current one', () => {
    const d = draftOf(alice)
    const first = value(drafts.save(alice, d.id, { expectedVersion: d.version, steps: 'A' }))
    const late = drafts.save(alice, d.id, { expectedVersion: d.version, steps: 'B' })
    expect(code(late)).toBe('BROWSER_SKILL_DRAFT_CHANGED')
    if (!late.ok) expect(late.body.version).toBe(first.version)
    expect(value(drafts.get(alice, d.id)).steps).toBe('A')
  })

  it('a name by the Skill name rule, once per author; SKILL.md up to 32 KB; a body of exactly its keys', () => {
    const d = draftOf(alice)
    const e = draftOf(alice)
    value(drafts.save(alice, d.id, { expectedVersion: d.version, name: 'order-note' }))
    expect(code(drafts.save(alice, e.id, { expectedVersion: e.version, name: 'order-note' }))).toBe('BROWSER_SKILL_DRAFT_NAME_TAKEN')
    // Bob may use the same name: names are per author until a request places it.
    const b = draftOf(bob)
    expect(code(drafts.save(bob, b.id, { expectedVersion: b.version, name: 'order-note' }))).toBe('ok')
    for (const name of ['Order', '日本語', '-x', 'a'.repeat(65), 'a/b']) {
      expect(code(drafts.save(alice, e.id, { expectedVersion: e.version, name })), name).toBe('BROWSER_SKILL_DRAFT_BAD_NAME')
    }
    expect(code(drafts.save(alice, e.id, { expectedVersion: e.version, steps: 'あ'.repeat(11_000) }))).toBe('BROWSER_SKILL_DRAFT_TOO_LARGE')
    // Never longer than the operator is handed (browserSkillStepsText): a draft that could never run is refused when saved.
    const most = BROWSER_SKILL_STEPS_LIMITS.chars - '# SKILL.md\n'.length
    expect(code(drafts.save(alice, e.id, { expectedVersion: e.version, steps: 'x'.repeat(most + 1) }))).toBe('BROWSER_SKILL_DRAFT_TOO_LARGE')
    expect(code(drafts.save(alice, e.id, { expectedVersion: e.version, steps: 'x'.repeat(most) }))).toBe('ok')
    expect(code(drafts.save(alice, e.id, { expectedVersion: 'sha256:x' }))).toBe('BROWSER_SKILL_DRAFT_BAD')
    expect(code(drafts.save(alice, e.id, { expectedVersion: e.version, other: 1 }))).toBe('BROWSER_SKILL_DRAFT_BAD')
    expect(code(drafts.save(alice, e.id, { expectedVersion: value(drafts.get(alice, e.id)).version }))).toBe('BROWSER_SKILL_DRAFT_BAD')
  })
})

describe('a name held only by drafts the author can see (Codex review)', () => {
  it('a draft past its 30 days but not swept yet, or from before the author came back, no longer holds its name', () => {
    const old = draftOf(alice)
    value(drafts.save(alice, old.id, { expectedVersion: old.version, name: 'order-note' }))
    // Past its 30 days, before the clock's sweep: the name is free again for a new draft and a rename.
    now = T0 + 31 * DAY
    const sent = sendRecording(alice)
    expect(code(drafts.create(alice, { recordingIds: [sent.id], name: 'order-note' }))).toBe('ok')
    // Leaving and coming back: the drafts from before are not hers to see, nor their names.
    leave(CO, alice.userId)
    now = T0 + 32 * DAY
    join(CO, alice.userId, 'member', iso(now))
    now += 1000
    const fresh = draftOf(alice)
    expect(code(drafts.save(alice, fresh.id, { expectedVersion: fresh.version, name: 'order-note' }))).toBe('ok')
    expect(value(drafts.list(alice)).drafts.map(d => d.name)).toEqual(['order-note'])
  })
})

describe('30 days after the last change (D5)', () => {
  it('a change moves its day; past it every read leaves it out and the server clock deletes it', () => {
    const d = draftOf(alice)
    now = T0 + 20 * DAY
    const saved = value(drafts.save(alice, d.id, { expectedVersion: d.version, steps: '# 手順' }))
    expect(saved.deleteAt).toBe(iso(now + 30 * DAY))
    now = T0 + 49 * DAY
    expect(value(drafts.get(alice, d.id)).id).toBe(d.id)
    expect(drafts.expire(CO)).toBe(0)
    now = T0 + 51 * DAY
    expect(code(drafts.get(alice, d.id))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    expect(value(drafts.list(alice)).drafts).toEqual([])
    expect(drafts.expire(CO)).toBe(1)
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_skill_drafts').get()).toEqual({ n: 0 })
  })

  it('deleting is the author\'s, and the row is gone', () => {
    const d = draftOf(alice)
    expect(value(drafts.remove(alice, d.id))).toEqual({ deleted: true })
    expect(code(drafts.get(alice, d.id))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_skill_drafts').get()).toEqual({ n: 0 })
  })
})

describe('which writes of a one-off plan may be a send its member decided to press themselves (personSendsIn, trial 12/24)', () => {
  const plan = (paths: string[], domain = DOMAIN, method = 'POST') => {
    const p = parseBrowserSkillDeclaration(`domain: ${domain}\nwrites:\n${paths.map(path => `  - { method: ${method}, path: "${path}", max: 1 }`).join('\n')}\n`)
    if (!p.ok) throw new Error(p.problem)
    return p.declaration
  }
  /** alice's draft whose declaration's writes are `writes`, as she saved it (put into the row: its own rules are tested above). */
  const keep = (writes: string) => {
    const d = draftOf()
    const declaration = `domain: ${DOMAIN}\nwrites:\n${writes}\n`
    if (!parseBrowserSkillDeclaration(declaration).ok) throw new Error('declaration')
    conn.prepare('UPDATE browser_skill_drafts SET declaration = ? WHERE id = ?').run(declaration, d.id)
  }
  const PRESSED = 'body: [name], bind: { name: 注文名 }, confirm: person }'

  it('the write at the draft\'s pressed address, by the address alone, and no other write; none for a draft without that press, another domain, another person or one who left', () => {
    keep('  - { method: POST, path: /api/orders, max: 1, body: [name] }')
    expect(drafts.personSendsIn(alice, plan(['/api/orders']))).toEqual([false])
    keep(`  - { method: POST, path: /api/orders, max: 1, ${PRESSED}\n  - { method: POST, path: /api/notes, max: 1 }`)
    expect(drafts.personSendsIn(alice, plan(['/api/orders', '/api/notes', '/api/other']))).toEqual([true, false, false])
    expect(drafts.personSendsIn(alice, plan(['/api/{x}', '/API/Orders']))).toEqual([true, true])
    expect(drafts.personSendsIn(alice, plan(['/api/orders'], DOMAIN, 'PUT'))).toEqual([false])
    expect(drafts.personSendsIn(alice, plan(['/api/orders'], OTHER_DOMAIN))).toEqual([false])
    expect(drafts.personSendsIn(bob, plan(['/api/orders']))).toEqual([false])
    leave(CO, alice.userId)
    expect(drafts.personSendsIn(alice, plan(['/api/orders']))).toEqual([false])
  })

  it('a draft that submits what it made itself ({made:w1}): a plan naming only the submit, as a number, as anything or as one id, is asked (independent review)', () => {
    keep(`  - { id: w1, method: POST, path: /docs, max: 1, body: [name] }\n  - { method: POST, path: "/docs/{made:w1}/submit", max: 1, ${PRESSED}`)
    for (const path of ['/docs/{n}/submit', '/docs/{x}/submit', '/docs/123/submit']) expect(drafts.personSendsIn(alice, plan([path])), path).toEqual([true])
    expect(drafts.personSendsIn(alice, plan(['/docs/123/withdraw', '/docs']))).toEqual([false, false])
  })
})

describe('a place the app stopped a write of is always its author\'s to send, in a one-off plan too (personSendsIn)', () => {
  const plan = (path: string, method = 'POST', domain = DOMAIN) => {
    const p = parseBrowserSkillDeclaration(`domain: ${domain}\nwrites:\n  - { method: ${method}, path: "${path}", max: 1 }\nsafe_pattern: none\n`)
    if (!p.ok) throw new Error(p.problem)
    return p.declaration
  }
  const stopped = (steps: BrowserRecordingStep[], domain = DOMAIN): BrowserRecordingContent => {
    const r: BrowserRecordingContent = { format: 3, domain, hosts: [], steps: steps.map(s => (s.kind === 'send' ? { ...s, held: s.held ?? false } : s)) }
    expect(browserRecordingProblem(r, domain)).toBeNull()
    return r
  }
  /** A one-off plan's answer; a draft's run asks the same of its own declaration. */
  const asked = (m: Member, ...of: Parameters<typeof plan>) => {
    expect(drafts.stoppedIn(m, plan(...of)).map(x => x !== null)).toEqual(drafts.personSendsIn(m, plan(...of)))
    return drafts.personSendsIn(m, plan(...of))[0]
  }

  it('whether a draft holds it or none was made: the place alone, for its author alone, while the recording is kept', () => {
    // Its fields could not be read, so no draft; a masked word is a place the draft cannot name.
    expect(sendRecording(alice, stopped([send(1, 'POST', '/loans/apply', { status: null, held: true, fields: null })])).draftId).toBeNull()
    expect(sendRecording(alice, stopped([send(1, 'POST', '/rooms/{x}', { status: null, held: true, override: 'PUT' })])).draftId).toBeNull()
    expect([asked(alice, '/loans/apply'), asked(alice, '/Loans/{x}'), asked(alice, '/loans/list'), asked(alice, '/rooms/seven'), asked(alice, '/rooms/seven', 'PUT')]).toEqual([true, true, false, false, true])
    // A POST nobody could read may have said `_method`: each of them is asked too.
    expect(['PUT', 'PATCH'].map(method => asked(alice, '/loans/apply', method))).toEqual([true, true])
    expect([asked(alice, '/loans/apply', 'POST', OTHER_DOMAIN), asked(bob, '/loans/apply'), asked(owner, '/loans/apply')]).toEqual([false, false, false])
    now = T0 + 31 * DAY
    expect(asked(alice, '/loans/apply')).toBe(false)
  })

  it('a recording of theirs on the site that cannot be read: nobody can tell, so every write there is theirs to press; another site and another member are as before', () => {
    const put = (id: string, content: string) => conn.prepare(`INSERT INTO browser_recordings (company_id, id, user_id, domain, lines, content, created_at, delete_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`)
      .run(CO, `br_${id.repeat(32)}`, alice.userId, DOMAIN, content, iso(now), iso(now + 30 * DAY))
    expect(asked(alice, '/loans/list')).toBe(false)
    for (const [id, content] of [['a', '{"format":3,'], ['b', JSON.stringify({ format: 99, domain: DOMAIN, hosts: [], steps: [] })]]) {
      put(id, content)
      expect(drafts.stoppedIn(alice, plan('/loans/list')), id).toEqual(['unknown'])
      expect([asked(alice, '/loans/list'), asked(alice, '/loans/list', 'POST', OTHER_DOMAIN), asked(bob, '/loans/list')], id).toEqual([true, false, false])
      conn.prepare('DELETE FROM browser_recordings WHERE company_id = ? AND id = ?').run(CO, `br_${id.repeat(32)}`)
    }
    // Beside one that says so, a stopped place is told as stopped.
    put('c', '{')
    sendRecording(alice, stopped([send(1, 'POST', '/loans/apply', { status: null, held: true })]))
    expect([drafts.stoppedIn(alice, plan('/loans/apply')), drafts.stoppedIn(alice, plan('/loans/list'))]).toEqual([['stopped'], ['unknown']])
  })

  it('a write the site took asks for nothing; the draft gone, the stopped place stays; a member who left has none', () => {
    const f = [{ name: 'purpose', value: '値1', from: null }]
    const d = draftOf(alice, stopped([send(1, 'POST', '/loans/check', { fields: f }), send(2, 'POST', '/loans/apply', { status: null, held: true, fields: f })]))
    value(drafts.remove(alice, d.id))
    expect([asked(alice, '/loans/check'), asked(alice, '/loans/apply')]).toEqual([false, true])
    // A draft made from another recording, where the same send went: its declaration asks nothing, the place still does.
    const other = draftOf(alice, stopped([send(1, 'POST', '/loans/apply', { fields: f })]))
    const run = value(drafts.forRun(alice, other.id, other.version))
    expect([run.declaration.writes[0].confirm, drafts.stoppedIn(alice, run.declaration)]).toEqual([undefined, ['stopped']])
    leave(CO, alice.userId)
    expect(asked(alice, '/loans/apply')).toBe(false)
  })
})

describe('read for a run of a draft (forRun, owner decision 2026-12-23): the author\'s own draft at exactly the version the card shows', () => {
  it('the author reads its declaration and steps; anyone else, a changed version or a gone draft is refused', () => {
    const d = draftOf(alice)
    const read = value(drafts.forRun(alice, d.id, d.version))
    expect(read).toEqual({ id: d.id, version: d.version, steps: d.steps, declaration: read.declaration, fieldsUnknown: read.fieldsUnknown })
    // The tag (no fields sent) and the profile change (only `_method`) name no field: only as the person's send (review of #1652).
    const unknown = new Map(read.declaration.writes.map((w, i) => [w.path, read.fieldsUnknown[i]]))
    expect([unknown.get('/api/tags'), unknown.get('/api/orders'), unknown.get('/api/profile')]).toEqual([true, false, true])
    expect(read.fieldsUnknown).toHaveLength(read.declaration.writes.length)
    expect(read.declaration.domain).toBe(DOMAIN)
    // Nobody else's draft is ever run: the same not-found as none, for another member, an owner, an admin, another company.
    for (const m of [bob, owner, admin, otherOwner]) expect(code(drafts.forRun(m, d.id, d.version)), m.userId).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    // A run is of one version: after a change the old version is refused (the card would show what is no longer there).
    const saved = value(drafts.save(alice, d.id, { expectedVersion: d.version, steps: '# 手順' }))
    expect(code(drafts.forRun(alice, d.id, d.version))).toBe('BROWSER_SKILL_DRAFT_CHANGED')
    expect(value(drafts.forRun(alice, d.id, saved.version)).steps).toBe('# 手順')
    value(drafts.remove(alice, d.id))
    expect(code(drafts.forRun(alice, d.id, saved.version))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
    expect(code(drafts.forRun(alice, 'bd_x', saved.version))).toBe('BROWSER_SKILL_DRAFT_BAD')
  })

  it('never wider than the recordings at the run either: more uses than recorded are refused at save, and a stored wider text at the run (independent review of #1652)', () => {
    const d = draftOf(alice)
    const raised = d.declaration.replace('max: 1', 'max: 5')
    expect(raised).not.toBe(d.declaration)
    expect(drafts.save(alice, d.id, { expectedVersion: d.version, declaration: raised })).toMatchObject({ ok: false, body: { code: 'BROWSER_SKILL_DRAFT_WIDER', problem: 'too-many-uses' } })
    // A text stored wider (before the rule narrowed): the run's read refuses it.
    conn.prepare('UPDATE browser_skill_drafts SET declaration = ? WHERE id = ?').run(raised, d.id)
    expect(code(drafts.forRun(alice, d.id, d.version))).toBe('BROWSER_SKILL_DRAFT_WIDER')
  })

  it('a draft an admin declined runs no more — in any version, asked again, made again or made from the same recordings — until an admin approves; a taken-back Skill stops it too (owner decision 2026-12-23, review of #1652)', () => {
    const d = draftOf(alice)
    const data = sqliteCompanyData(conn).forCompany(CO)
    const requests = data.browserSkillRequests
    const ask = (id: string, draftId: string, at: number) => requests.insert({
      id, userId: alice.userId, draftId, name: 'order-note', domain: DOMAIN, declaration: d.declaration, steps: '', version: d.version,
      state: 'pending', requestedAt: iso(at), writingAt: null, decidedBy: null, decidedAt: null, mode: null, closedAt: null,
    })
    const runs = (x: { id: string; version: string }) => code(drafts.forRun(alice, x.id, x.version))
    ask('r1', d.id, now)
    expect(runs(d)).toBe('ok')
    expect(requests.decline('r1', admin.userId, iso(now))).toBe(true)
    expect(runs(d)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    // Another version: still declined.
    const saved = value(drafts.save(alice, d.id, { expectedVersion: d.version, steps: '# 手順' }))
    expect(runs(saved)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    // Asked again, not decided yet: still declined (only a decision counts).
    ask('r2', d.id, now + 1000)
    expect(runs(saved)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    // Made again from it (`replaces`), or deleted and made again from the same recordings: the decline holds.
    const remade = value(drafts.create(alice, { recordingIds: d.recordingIds, replaces: d.id }))
    expect(runs(remade)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    value(drafts.remove(alice, remade.id))
    const again = value(drafts.create(alice, { recordingIds: d.recordingIds }))
    expect(runs(again)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    // A new recording is a new draft: it may run.
    expect(runs(draftOf(alice))).toBe('ok')
    // The pending request approved by an admin: its recording is approved, so the draft made again from it runs.
    expect(requests.claim('r2', iso(now + 2000), iso(now))).toBe(true)
    expect(requests.approve('r2', iso(now + 2000), admin.userId, iso(now + 2000), 'per_run')).toBe(true)
    expect(runs(again)).toBe('ok')
    // The company Skill made from it taken back by an admin: the draft stops too, until it is approved again.
    const approval = data.browserSkills.insert({ skillPath: '.claude/skills/order-note', declarationHash: `sha256:${'1'.repeat(64)}`, mode: 'per_run', how: 'approved', approvedBy: admin.userId, approvedAt: iso(now + 2000), filesSeen: null, approvedFiles: null, steps: null })
    expect(runs(again)).toBe('ok')
    expect(data.browserSkills.revoke(approval.seq, iso(now + 3000), admin.userId)).toBe(true)
    expect(runs(again)).toBe('BROWSER_SKILL_DRAFT_REVOKED')
    expect(runs(draftOf(alice))).toBe('ok')
  })

  it('judged per recording: a declined recording stops every draft holding it, mixed or not, until a draft holding it is approved — whatever was saved, remade or deleted (owner decision 2026-12-23, review of #1652)', () => {
    const data = sqliteCompanyData(conn).forCompany(CO)
    const requests = data.browserSkillRequests
    const [r1, r2, r3, r4] = [1, 2, 3, 4].map(() => sendRecording(alice).id)
    // The drafts each send made: out of the way of the member's limit.
    for (const made of value(drafts.list(alice)).drafts) value(drafts.remove(alice, made.id))
    const decide = (id: string, d: { id: string; declaration: string; version: string }, at: number, how: 'approve' | 'decline') => {
      requests.insert({
        id, userId: alice.userId, draftId: d.id, name: `note-${id}`, domain: DOMAIN, declaration: d.declaration, steps: '', version: d.version,
        state: 'pending', requestedAt: iso(at), writingAt: null, decidedBy: null, decidedAt: null, mode: null, closedAt: null,
      })
      if (how === 'decline') expect(requests.decline(id, admin.userId, iso(at))).toBe(true)
      else expect(requests.claim(id, iso(at), iso(at)) && requests.approve(id, iso(at), admin.userId, iso(at), 'per_run')).toBe(true)
    }
    const runs = (x: { id: string; version: string }) => code(drafts.forRun(alice, x.id, x.version))
    const make = (recordingIds: string[], replaces?: string) => value(drafts.create(alice, { recordingIds, ...(replaces ? { replaces } : {}) }))
    // r4 declined; X from r3 approved.
    const w = make([r4])
    decide('rw', w, now, 'decline')
    const x = make([r3])
    decide('rx', x, now + 1000, 'approve')
    expect(runs(x)).toBe('ok')
    // [r3, r4] stays stopped — made apart, or as a remake of the approved X (nothing is handed on).
    const mixed = make([r3, r4])
    expect(runs(mixed)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    const remade = make([r3, r4], x.id)
    expect(runs(remade)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    // r4 alone stays stopped: saved, remade, or deleted and made again.
    const saved = value(drafts.save(alice, w.id, { expectedVersion: w.version, steps: '# 手順' }))
    expect(runs(saved)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    const w2 = make([r4], w.id)
    expect(runs(w2)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    value(drafts.remove(alice, w2.id))
    const w3 = make([r4])
    expect(runs(w3)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    // Recordings nobody decided on run as before.
    const fresh = make([r1, r2])
    expect(runs(fresh)).toBe('ok')
    // An approval of a draft holding r4 frees r4 everywhere: the mixed draft and the remake run.
    decide('rm', mixed, now + 2000, 'approve')
    expect([runs(mixed), runs(remade), runs(w3)]).toEqual(['ok', 'ok', 'ok'])
    // A later decline of a draft holding r3 and r4 stops every draft holding either (X itself went with its remake).
    decide('rr', remade, now + 3000, 'decline')
    expect([runs(make([r3])), runs(mixed), runs(w3)]).toEqual(['BROWSER_SKILL_DRAFT_DECLINED', 'BROWSER_SKILL_DRAFT_DECLINED', 'BROWSER_SKILL_DRAFT_DECLINED'])
    // Not the drafts of other recordings.
    expect(runs(fresh)).toBe('ok')
    // A take-back of the Skill an approval of a draft holding r1 made stops the drafts holding r1.
    decide('rf', fresh, now + 4000, 'approve')
    const approval = data.browserSkills.insert({ skillPath: '.claude/skills/note-rf', declarationHash: `sha256:${'1'.repeat(64)}`, mode: 'per_run', how: 'approved', approvedBy: admin.userId, approvedAt: iso(now + 4000), filesSeen: null, approvedFiles: null, steps: null })
    expect(runs(fresh)).toBe('ok')
    expect(data.browserSkills.revoke(approval.seq, iso(now + 5000), admin.userId)).toBe(true)
    expect(runs(fresh)).toBe('BROWSER_SKILL_DRAFT_REVOKED')
  })

  it('after a decline, an approval frees the recordings only for a draft within what was approved: the declined write put back stays stopped (review of #1652)', () => {
    const requests = sqliteCompanyData(conn).forCompany(CO).browserSkillRequests
    const d = draftOf(alice)
    const ask = (id: string, x: { id: string; declaration: string; version: string }, at: number) => requests.insert({
      id, userId: alice.userId, draftId: x.id, name: `note-${id}`, domain: DOMAIN, declaration: x.declaration, steps: '', version: x.version,
      state: 'pending', requestedAt: iso(at), writingAt: null, decidedBy: null, decidedAt: null, mode: null, closedAt: null,
    })
    const runs = (x: { id: string; version: string }) => code(drafts.forRun(alice, x.id, x.version))
    // Declined with the profile change in it; the change removed; approved without it.
    ask('q1', d, now)
    expect(requests.decline('q1', admin.userId, iso(now))).toBe(true)
    const without = d.declaration.split('\n').filter(l => !l.includes('/api/profile')).join('\n')
    expect(without).not.toBe(d.declaration)
    const saved = value(drafts.save(alice, d.id, { expectedVersion: d.version, declaration: without }))
    ask('q2', saved, now + 1000)
    expect(requests.claim('q2', iso(now + 1000), iso(now)) && requests.approve('q2', iso(now + 1000), admin.userId, iso(now + 1000), 'per_run')).toBe(true)
    expect(runs(saved)).toBe('ok')
    // Put back (remade from the same recording): stopped, the admin's decline of that write holds.
    const remade = value(drafts.create(alice, { recordingIds: saved.recordingIds, replaces: saved.id }))
    expect(remade.declaration).toContain('/api/profile')
    expect(runs(remade)).toBe('BROWSER_SKILL_DRAFT_DECLINED')
    // The same draft without it again: runs.
    const again = value(drafts.save(alice, remade.id, { expectedVersion: remade.version, declaration: without }))
    expect(runs(again)).toBe('ok')
  })

  it('which recordings a draft held is kept after it goes, and never changes (trigger)', () => {
    const d = draftOf(alice)
    value(drafts.remove(alice, d.id))
    expect(conn.prepare('SELECT recordings FROM browser_skill_draft_recordings WHERE draft_id = ?').get(d.id)).toEqual({ recordings: JSON.stringify(d.recordingIds) })
    expect(() => conn.prepare("UPDATE browser_skill_draft_recordings SET recordings = '[]' WHERE draft_id = ?").run(d.id)).toThrow(/recordings it was made from/)
  })

  it('a member who left reads nothing of their draft', () => {
    const d = draftOf(alice)
    leave(CO, alice.userId)
    expect(code(drafts.forRun(alice, d.id, d.version))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
  })
})
