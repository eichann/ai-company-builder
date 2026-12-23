/**
 * Integration Test: 「管理する人に頼む」 in a company with the shared folder (approvals.md "Skills
 * asked to be shared", owner decisions 2026-12-12).
 *
 * Guards (each mutation-checked):
 * - only someone who may NOT share a Skill at a place asks (owner, Skill editor, that department's
 *   管理役: 409 SKILL_ASK_NOT_NEEDED); the same content checks as a 公開のお願い;
 * - a department's Skill goes to that department's 管理役, the company's top to 管理者: another
 *   department's 管理役 neither sees, approves nor fetches it; the requester does not fetch the files;
 * - asking again with other content makes the earlier request stale (its approve refused);
 * - 断る (send back) reaches the requester with the reason;
 * - the files handed to the approver are exactly what was fixed (the hash and the listing).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'ak-owner' as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { createHash } from 'node:crypto'
import { db, initDatabase } from '../../src/db'
import { companiesRoute } from '../../src/routes/companies'
import { departmentsRoute } from '../../src/routes/departments'
import { skillEditorsRoute } from '../../src/routes/skill-editors'
import { skillAsksRoute } from '../../src/routes/skill-asks'
import { approvalsRoute } from '../../src/routes/approvals'
import { decideRoute } from '../../src/routes/decide'
import { setRepoGitTimeoutsForTests } from '../../src/adapters/git-repo-store'
import { shelfListing } from '../../shared/core/skill-shelf'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId/departments', departmentsRoute)
app.route('/api/companies/:companyId', skillEditorsRoute)
app.route('/api/companies/:companyId', skillAsksRoute)
app.route('/api/companies/:companyId', approvalsRoute)
app.route('/api/companies/:companyId', decideRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

/** `app: 'old'`: an app from before the card (no `X-ACB-Approval-Kinds`). */
async function call(method: string, path: string, body?: unknown, as = 'ak-owner', app_: 'new' | 'old' = 'new') {
  currentUser.id = as
  try {
    const res = await app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(app_ === 'new' ? { 'X-ACB-Approval-Kinds': 'skill-share' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await res.text()
    let json: Json = null
    try { json = JSON.parse(text) } catch { json = text }
    return { status: res.status, body: json }
  } finally {
    currentUser.id = 'ak-owner'
  }
}

let git: string
let none: string
const co = (path: string) => `/api/companies/${git}${path}`
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
const SKILL = '---\nname: quote\ndescription: 見積を作る\n---\n見積の作り方。\n'
const files = (body = SKILL) => [{ path: 'SKILL.md', base64: b64(body) }, { path: 'templates/form.txt', base64: b64('項目\n') }]
const ask = (name: string, place: string | null, as: string, body = SKILL) => call('POST', co('/skill-asks'), { place, name, files: files(body) }, as)
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
let deptA: string

function addMembers(companyId: string, people: Array<[string, string]>) {
  const at = new Date().toISOString()
  for (const [user, role] of people) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`m-${companyId}-${user}`, user, companyId, role, at, at)
  }
}

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'ak-owner'
  setRepoGitTimeoutsForTests({ local: 60_000, push: 120_000 })
  process.env.GIT_TEMPLATE_DIR = makeTempDir('acb-ak-templates-')
  git = (await call('POST', '/api/companies', { name: 'Ask Co' })).body.data.id
  none = (await call('POST', '/api/companies', { name: 'Ask None Co', folderKind: 'none' })).body.data.id
  addMembers(git, [['ak-bob', 'member'], ['ak-mgr-a', 'member'], ['ak-mgr-b', 'member'], ['ak-editor', 'member'], ['ak-admin', 'admin']])
  addMembers(none, [['ak-bob', 'member']])
  const departments = (await call('GET', co('/departments'))).body.data as Array<{ id: string; folder: string }>
  expect(departments.length).toBeGreaterThanOrEqual(2)
  deptA = departments[0].folder
  expect((await call('PUT', co(`/departments/${departments[0].id}/managers`), { userIds: ['ak-mgr-a'] })).status).toBe(200)
  expect((await call('PUT', co(`/departments/${departments[1].id}/managers`), { userIds: ['ak-mgr-b'] })).status).toBe(200)
  expect((await call('PUT', co('/skill-editors'), { departmentId: null, userIds: ['ak-editor'] })).status).toBe(200)
})

describe('who asks', () => {
  it('only someone who may not share there asks; the others are told to share it themselves', async () => {
    const made = await ask('quote', deptA, 'ak-bob')
    expect(made.status).toBe(200)
    expect(made.body.data).toMatchObject({ existing: false, approval: { state: 'pending', approver: 'ak-mgr-a', approverRule: 'dept_manager', skill: { place: deptA, name: 'quote' } } })
    expect(made.body.data.approval.skill.files.map((f: Json) => f.path)).toEqual(['SKILL.md', 'templates/form.txt'])
    for (const who of ['ak-owner', 'ak-admin', 'ak-editor', 'ak-mgr-a']) {
      expect(await ask('quote', deptA, who)).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_NOT_NEEDED' } })
    }
    // The 管理役 of 営業 asks for the company's top: that goes to 管理者.
    const top = await ask('mgr-top', null, 'ak-mgr-a')
    expect(top.body.data.approval).toMatchObject({ approverRule: 'admin', skill: { place: null } })
    expect(['ak-owner', 'ak-admin']).toContain(top.body.data.approval.approver)
  })

  it('the shelf\'s content checks hold, and a company without the shared folder asks on the shelf', async () => {
    const secret = await call('POST', co('/skill-asks'), { place: deptA, name: 'sec', files: [...files(), { path: 'k.txt', base64: b64(`key: ${'AKIA'}${'ABCDEFGHIJKLMNOP'}`) }] }, 'ak-bob')
    expect(secret).toMatchObject({ status: 400, body: { code: 'SHELF_SECRET_DETECTED' } })
    expect((await ask('quote', 'no-such-dept', 'ak-bob')).body.code).toBe('SHELF_PLACE_NOT_FOUND')
    const noFolder = await call('POST', `/api/companies/${none}/skill-asks`, { place: null, name: 'x', files: files() }, 'ak-bob')
    expect(noFolder).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_NO_FOLDER' } })
  })
})

describe('who checks', () => {
  it('that department\'s 管理役 sees it in 決めること and fetches the files; another department\'s does not, nor the requester', async () => {
    const made = (await ask('checked', deptA, 'ak-bob')).body.data.approval
    const decide = await call('GET', co('/me/decide'), undefined, 'ak-mgr-a')
    expect(JSON.stringify(decide.body)).toContain(made.id)
    expect(JSON.stringify((await call('GET', co('/me/decide'), undefined, 'ak-mgr-b')).body)).not.toContain(made.id)
    expect((await call('GET', co(`/skill-asks/${made.id}/files`), undefined, 'ak-mgr-a')).status).toBe(200)
    expect((await call('GET', co(`/skill-asks/${made.id}/files`), undefined, 'ak-mgr-b')).status).toBe(404)
    expect((await call('GET', co(`/approvals/${made.id}`), undefined, 'ak-mgr-b')).status).toBe(404)
    expect((await call('POST', co(`/skill-asks/${made.id}/approve`), { hash: made.hash, reason: 'よい' }, 'ak-mgr-b')).status).toBe(404)
    expect(await call('GET', co(`/skill-asks/${made.id}/files`), undefined, 'ak-bob')).toMatchObject({ status: 403, body: { code: 'NOT_APPROVER' } })
  })

  it('the company\'s top is 管理者\'s: a department\'s 管理役 cannot approve it', async () => {
    const made = (await ask('top-one', null, 'ak-bob')).body.data.approval
    expect((await call('POST', co(`/skill-asks/${made.id}/approve`), { hash: made.hash, reason: 'よい' }, 'ak-mgr-a')).status).toBe(404)
    expect((await call('GET', co(`/skill-asks/${made.id}/files`), undefined, 'ak-mgr-a')).status).toBe(404)
    expect((await call('POST', co(`/skill-asks/${made.id}/approve`), { hash: made.hash, reason: 'よい' }, 'ak-admin')).body.data.approval.state).toBe('approved')
  })
})

describe('rewritten, declined, placed', () => {
  it('asking again with other content makes the earlier request stale; the same content is the same request', async () => {
    const first = (await ask('rewrite', deptA, 'ak-bob')).body.data.approval
    const again = await ask('rewrite', deptA, 'ak-bob')
    expect(again.body.data).toMatchObject({ existing: true, approval: { id: first.id } })
    const second = (await ask('rewrite', deptA, 'ak-bob', `${SKILL}直しました。\n`)).body.data.approval
    expect(second.id).not.toBe(first.id)
    expect((await call('GET', co(`/approvals/${first.id}`), undefined, 'ak-bob')).body.data.approval.state).toBe('stale')
    const late = await call('POST', co(`/skill-asks/${first.id}/approve`), { hash: first.hash, reason: 'よい' }, 'ak-mgr-a')
    expect(late).toMatchObject({ status: 409, body: { code: 'NOT_PENDING' } })
    expect((await call('GET', co(`/skill-asks/${first.id}/files`), undefined, 'ak-mgr-a')).status).toBe(409)
  })

  it('断られたお願いは、直して頼み直せる（前のお願いは取り下げになり、新しいお願いが確かめる人に届く）', async () => {
    const first = (await ask('redo', deptA, 'ak-bob')).body.data.approval
    expect((await call('POST', co(`/approvals/${first.id}/send-back`), { reason: '説明の欄が足りません' }, 'ak-mgr-a')).status).toBe(200)
    const decide = async () => JSON.stringify((await call('GET', co('/me/decide'), undefined, 'ak-bob')).body)
    expect(await decide()).toContain(first.id)
    const toldOfFirst = () => db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE record_id = ?').get(first.id) as { n: number }
    const told = toldOfFirst().n
    const again = await ask('redo', deptA, 'ak-bob', `${SKILL}説明を足しました。\n`)
    expect(again.status, JSON.stringify(again.body)).toBeLessThan(300)
    expect(again.body.data.approval.id).not.toBe(first.id)
    // The earlier one is no longer the requester's turn (it would stay in their 決めること): withdrawn by asking anew.
    expect((await call('GET', co(`/approvals/${first.id}`), undefined, 'ak-bob')).body.data.approval.state).toBe('withdrawn')
    expect(await decide()).not.toContain(first.id)
    // Nobody is told of that withdrawal: its approver decided it already, and the new request tells them itself.
    expect(toldOfFirst().n).toBe(told)
    const mine = (await call('GET', co('/skill-asks'), undefined, 'ak-bob')).body.data.asks as Json[]
    expect(mine.find(a => a.name === 'redo')).toMatchObject({ approvalId: again.body.data.approval.id, state: 'pending' })
  })

  it('断る reaches the requester with the reason', async () => {
    const made = (await ask('declined', deptA, 'ak-bob')).body.data.approval
    expect((await call('POST', co(`/approvals/${made.id}/send-back`), { reason: '説明の欄が足りません' }, 'ak-mgr-a')).status).toBe(200)
    const mine = (await call('GET', co('/skill-asks'), undefined, 'ak-bob')).body.data.asks as Json[]
    expect(mine.find(a => a.name === 'declined')).toMatchObject({ approvalId: made.id, state: 'sent_back', reason: '説明の欄が足りません', place: deptA })
    expect((await call('GET', co('/skill-asks'), undefined, 'ak-mgr-a')).body.data.asks.find((a: Json) => a.name === 'declined')).toBeUndefined()
  })

  it('the files handed to the approver are exactly what was fixed, before and after approving', async () => {
    const made = (await ask('placed', deptA, 'ak-bob')).body.data.approval
    const got = (await call('GET', co(`/skill-asks/${made.id}/files`), undefined, 'ak-mgr-a')).body.data
    expect(got.hash).toBe(made.hash)
    expect(got.files.map((f: Json) => Buffer.from(f.base64, 'base64').toString('utf8'))).toEqual(files().map(f => Buffer.from(f.base64, 'base64').toString('utf8')))
    for (const f of got.files) expect(sha(Buffer.from(f.base64, 'base64'))).toBe(f.sha256)
    const listing = shelfListing(got.files.map((f: Json) => ({ path: f.path, sha256: f.sha256 })))
    expect(sha(Buffer.from(listing, 'utf8'))).toBe(made.skill.version)
    expect(got.version).toBe(made.skill.version)
    const approved = await call('POST', co(`/skill-asks/${made.id}/approve`), { hash: made.hash, reason: 'みんなで使いましょう' }, 'ak-mgr-a')
    expect(approved.body.data.approval.state).toBe('approved')
    // Placing again after a failed placement: the same files.
    expect((await call('GET', co(`/skill-asks/${made.id}/files`), undefined, 'ak-mgr-a')).body.data.hash).toBe(made.hash)
  })
})

describe('what the approver sees is everything placed (P1)', () => {
  it('every file is shown in full, however long SKILL.md is', async () => {
    const long = `${SKILL}${'手順を書きます。\n'.repeat(4000)}最後の行。\n`
    const made = (await ask('long-one', deptA, 'ak-bob', long)).body.data.approval
    const shown = made.skill.files as Json[]
    expect(shown.find(f => f.path === 'SKILL.md').text).toBe(long)
    expect(shown.find(f => f.path === 'templates/form.txt').text).toBe('項目\n')
  })

  it('a Skill holding a file that is not text, or too much to read, is not asked about', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x01]).toString('base64')
    const binary = await call('POST', co('/skill-asks'), { place: deptA, name: 'with-image', files: [...files(), { path: 'logo.png', base64: png }] }, 'ak-bob')
    expect(binary).toMatchObject({ status: 400, body: { code: 'SKILL_ASK_NOT_TEXT', paths: ['logo.png'] } })
    const nul = await call('POST', co('/skill-asks'), { place: deptA, name: 'with-nul', files: [...files(), { path: 'a.txt', base64: b64('a\u0000b') }] }, 'ak-bob')
    expect(nul).toMatchObject({ status: 400, body: { code: 'SKILL_ASK_NOT_TEXT', paths: ['a.txt'] } })
    const big = 'x'.repeat(600 * 1024)
    const tooLong = await call('POST', co('/skill-asks'), { place: deptA, name: 'too-long', files: [...files(), { path: 'a.txt', base64: b64(big) }, { path: 'b.txt', base64: b64(big) }] }, 'ak-bob')
    expect(tooLong).toMatchObject({ status: 400, body: { code: 'SKILL_ASK_TOO_LONG' } })
  })
})

describe('placed once, never over a newer one (P2, P5)', () => {
  const approve = (id: string, hash: string, as = 'ak-mgr-a') => call('POST', co(`/skill-asks/${id}/approve`), { hash, reason: 'よい' }, as)
  const placed = (id: string, hash: string, as = 'ak-mgr-a') => call('POST', co(`/skill-asks/${id}/placed`), { hash }, as)
  const card = async (id: string, as = 'ak-mgr-a') => (await call('GET', co(`/approvals/${id}`), undefined, as)).body.data.approval

  it('placed is kept on the server: the files are not handed out again and the card offers no second placement', async () => {
    const made = (await ask('once', deptA, 'ak-bob')).body.data.approval
    expect((await approve(made.id, made.hash)).status).toBe(200)
    // Approved, not placed (a lost answer, a failed placement): the card offers it again when opened.
    expect((await card(made.id)).skill).toMatchObject({ placed: false, superseded: false, viewerMayPlace: true })
    expect((await card(made.id, 'ak-bob')).skill.viewerMayPlace).toBe(false)
    expect((await placed(made.id, 'sha256:' + '0'.repeat(64))).body.code).toBe('CONTENT_CHANGED')
    expect(await placed(made.id, made.hash, 'ak-bob')).toMatchObject({ status: 403, body: { code: 'NOT_APPROVER' } })
    const first = await placed(made.id, made.hash)
    expect(first.body.data).toMatchObject({ already: false, approval: { state: 'approved', skill: { placed: true, viewerMayPlace: false } } })
    expect((await placed(made.id, made.hash)).body.data.already).toBe(true)
    expect(await call('GET', co(`/skill-asks/${made.id}/files`), undefined, 'ak-mgr-a')).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_PLACED' } })
    expect((await card(made.id)).skill).toMatchObject({ placed: true, viewerMayPlace: false })
    // The outcome is still the approval, not the placement.
    expect((await card(made.id)).outcome.note).toBe('よい')
  })

  it('an older approved request is never placed after a newer one was approved for the same place', async () => {
    const v1 = (await ask('replay', deptA, 'ak-bob')).body.data.approval
    expect((await approve(v1.id, v1.hash)).status).toBe(200)
    // v1's placement failed; v2 is asked (same place and name, other content), approved and placed.
    const second = (await call('POST', co('/skill-asks'), { place: deptA, name: 'replay', files: files(`${SKILL}二つめ。\n`) }, 'ak-bob')).body.data.approval
    expect((await approve(second.id, second.hash)).status).toBe(200)
    expect((await card(v1.id)).skill).toMatchObject({ superseded: true, viewerMayPlace: false })
    expect(await call('GET', co(`/skill-asks/${v1.id}/files`), undefined, 'ak-mgr-a')).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_SUPERSEDED' } })
    expect(await placed(v1.id, v1.hash)).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_SUPERSEDED' } })
    expect((await placed(second.id, second.hash)).status).toBe(200)
    expect((await card(second.id)).skill.superseded).toBe(false)
  })
})

describe('an app that cannot place it never sees or uses it up (P4)', () => {
  it('without the header it is not in 決めること, the list or the card; the plain approve refuses it', async () => {
    const made = (await ask('old-app', deptA, 'ak-bob')).body.data.approval
    const old = (path: string) => call('GET', co(path), undefined, 'ak-mgr-a', 'old')
    expect(JSON.stringify((await old('/me/decide')).body)).not.toContain(made.id)
    expect(JSON.stringify((await call('GET', co('/me/decide'), undefined, 'ak-mgr-a')).body)).toContain(made.id)
    expect(JSON.stringify((await old('/approvals?scope=to-me')).body)).not.toContain(made.id)
    expect(JSON.stringify((await call('GET', co('/approvals?scope=to-me'), undefined, 'ak-mgr-a')).body)).toContain(made.id)
    expect((await old(`/approvals/${made.id}`)).status).toBe(404)
    for (const app_ of ['old', 'new'] as const) {
      const r = await call('POST', co(`/approvals/${made.id}/approve`), { hash: made.hash, reason: 'よい' }, 'ak-mgr-a', app_)
      expect(r).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_NEEDS_APP' } })
    }
    expect((await call('GET', co(`/approvals/${made.id}`), undefined, 'ak-mgr-a')).body.data.approval.state).toBe('pending')
  })
})

describe('an older content never replaces a newer one (supersession)', () => {
  const approve = (id: string, hash: string) => call('POST', co(`/skill-asks/${id}/approve`), { hash, reason: 'よい' }, 'ak-mgr-a')
  const mayPlace = (id: string) => call('GET', co(`/skill-asks/${id}/may-place`), undefined, 'ak-mgr-a')

  it('an older pending ask is neither approved nor handed out once a newer one for the same place was approved', async () => {
    // Two members ask for the same place and name; the newer is approved and placed first.
    const older = (await ask('both-ask', deptA, 'ak-bob')).body.data.approval
    const newer = (await ask('both-ask', deptA, 'ak-mgr-b', `${SKILL}新しい方。\n`)).body.data.approval
    expect((await approve(newer.id, newer.hash)).status).toBe(200)
    expect((await mayPlace(newer.id)).status).toBe(200)
    expect((await call('POST', co(`/skill-asks/${newer.id}/placed`), { hash: newer.hash }, 'ak-mgr-a')).status).toBe(200)
    expect(await call('GET', co(`/skill-asks/${older.id}/files`), undefined, 'ak-mgr-a')).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_SUPERSEDED' } })
    expect(await approve(older.id, older.hash)).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_SUPERSEDED' } })
    expect((await call('GET', co(`/approvals/${older.id}`), undefined, 'ak-mgr-a')).body.data.approval.state).toBe('pending')
    // A newer one only waiting does not stop the older from being approved.
    const third = (await ask('both-ask-2', deptA, 'ak-bob')).body.data.approval
    await ask('both-ask-2', deptA, 'ak-mgr-b', `${SKILL}待っているだけ。\n`)
    expect((await approve(third.id, third.hash)).status).toBe(200)
    expect((await mayPlace(third.id)).status).toBe(200)
  })

  it('may-place: only an approved request that is neither placed nor superseded; the requester is no approver', async () => {
    const made = (await ask('may-place', deptA, 'ak-bob')).body.data.approval
    expect(await mayPlace(made.id)).toMatchObject({ status: 409, body: { code: 'NOT_APPROVED' } })
    expect((await approve(made.id, made.hash)).status).toBe(200)
    expect(await call('GET', co(`/skill-asks/${made.id}/may-place`), undefined, 'ak-bob')).toMatchObject({ status: 403, body: { code: 'NOT_APPROVER' } })
    expect((await mayPlace(made.id)).body.data).toEqual({ mayPlace: true })
    expect((await call('POST', co(`/skill-asks/${made.id}/placed`), { hash: made.hash }, 'ak-mgr-a')).status).toBe(200)
    expect(await mayPlace(made.id)).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_PLACED' } })
  })

  it('found by where it lands, however many other approvals the company has', async () => {
    const v1 = (await ask('many-others', deptA, 'ak-bob')).body.data.approval
    expect((await approve(v1.id, v1.hash)).status).toBe(200)
    const v2 = (await call('POST', co('/skill-asks'), { place: deptA, name: 'many-others', files: files(`${SKILL}二つめ。\n`) }, 'ak-bob')).body.data.approval
    expect((await approve(v2.id, v2.hash)).status).toBe(200)
    // 2,100 other approved Skill asks (another place), changed after v2: more than any company-wide window.
    const cols = (t: string) => (db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as Array<{ name: string }>).map(c => c.name)
    const copy = (table: string, idCol: string, set: Record<string, string>) => {
      const names = cols(table)
      const select = names.map(n => (n === idCol ? '?' : set[n] ?? n)).join(', ')
      return db.prepare(`INSERT INTO ${table} (${names.join(', ')}) SELECT ${select} FROM ${table} WHERE company_id = ? AND ${idCol} = ?`)
    }
    const records = copy('records', 'id', { updated_at: "'2999-01-01T00:00:00.000Z'" })
    const states = copy('record_state', 'record_id', { updated_at: "'2999-01-01T00:00:00.000Z'", fields: "json_set(fields, '$.skill_destination', 'elsewhere/.claude/skills/x')" })
    db.transaction(() => {
      for (let i = 0; i < 2100; i++) {
        const id = `approval-${String(i).padStart(16, 'f')}`
        records.run(id, git, v2.id)
        states.run(id, git, v2.id)
      }
    })()
    expect((await call('GET', co(`/approvals/${v1.id}`), undefined, 'ak-mgr-a')).body.data.approval.skill.superseded).toBe(true)
    expect(await call('GET', co(`/skill-asks/${v1.id}/files`), undefined, 'ak-mgr-a')).toMatchObject({ status: 409, body: { code: 'SKILL_ASK_SUPERSEDED' } })
  })
})
