/**
 * Integration Test: 「会社で使えるようにする」 — a member's own Skill draft becomes a company Skill (services/browser-skill-
 * requests.ts). The real composition, a real bare company repository written through the real push checker, and a company
 * without the shared folder (the Skill shelf). Drafts are put in the table as the draft service keeps them. The site and the
 * people are fictional.
 *
 * Guards (each mutation-checked): a member's press writes nothing and asks every owner / admin once; an owner / admin's own
 * press writes and approves at once; only an owner / admin approves or declines, and a request is seen by its sender and
 * them only; exactly the texts the press was for are written (a draft changed since is refused) and exactly that
 * `browser.yaml` is approved; nothing is overwritten but what the same draft put there, still exactly so; one approver wins; a press that stopped halfway is taken again
 * without writing twice; a write the push checker refuses leaves the request open and nothing written; a site no longer
 * in the company's list is refused before anything is written.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { rmSync } from 'fs'
import { join } from 'path'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { configureBareRepo } from '../../src/routes/git'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { draftVersion } from '../../src/services/browser-skill-drafts'
import { BROWSER_SKILL_REQUEST_NOTICE_PREFIX } from '../../src/services/browser-skill-requests'
import { gitBrowserSkillWriter } from '../../src/adapters/browser-skill-writer'
import { commitFileEdit } from '../../src/lib/bare-commit'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { systemClock, randomIds } from '../../src/adapters/system'
import { createBrowserSkillRequestService, shelfBrowserSkillWriter } from '../../src/services/browser-skill-requests'

// The server's commit runs the push checker (node + tsx): seconds each on a loaded machine.
vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 })

const CO = 'bsq-co'
const SHELF_CO = 'bsq-shelf'
const DOMAIN = 'shop.example.test'

type Services = typeof import('../../src/composition').services
type Member = { companyId: string; userId: string; role: 'owner' | 'admin' | 'member' }
let services: Services
let db: import('better-sqlite3').Database
let workDir: string
let bare: string

const owner: Member = { companyId: CO, userId: 'u-owner', role: 'owner' }
const admin: Member = { companyId: CO, userId: 'u-admin', role: 'admin' }
const sakura: Member = { companyId: CO, userId: 'u-sakura', role: 'member' }
const kenta: Member = { companyId: CO, userId: 'u-kenta', role: 'member' }
const shelfOwner: Member = { companyId: SHELF_CO, userId: 'u-owner', role: 'owner' }
const shelfSakura: Member = { companyId: SHELF_CO, userId: 'u-sakura', role: 'member' }

const YAML = `domain: ${DOMAIN}\nwrites:\n  - { method: POST, path: /api/orders, max: 1 }\n`
const STEPS = '---\nname: order-entry\ndescription: 注文を1件登録する\n---\n\n# 注文の登録\n\n1. 注文の画面を開く\n'

function git(args: string[], cwd?: string): string {
  return execFileSync('git', args, { stdio: 'pipe', ...(cwd ? { cwd } : {}) }).toString()
}
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)
function value<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const shelfOf = () => sqliteCompanyData(db).forCompany(SHELF_CO)
const commits = () => Number(git(['-C', bare, 'rev-list', '--count', 'main']).trim())
const fileAt = (path: string): string | null => {
  try { return git(['-C', bare, 'show', `main:${path}`]) } catch { return null }
}
const latestApproval = (companyId: string, path: string) =>
  db.prepare('SELECT declaration_hash, mode, how, approved_by, files_seen FROM browser_skill_approvals WHERE company_id = ? AND skill_path = ? ORDER BY seq DESC LIMIT 1')
    .get(companyId, path) as { declaration_hash: string; mode: string; how: string; approved_by: string; files_seen: string | null } | undefined
const noticeKeys = (companyId: string, userId: string) =>
  (db.prepare('SELECT dedupe_key AS k FROM notifications WHERE company_id = ? AND user_id = ?').all(companyId, userId) as Array<{ k: string }>).map(r => r.k)

let n = 0
/** A draft of `m`'s, as the draft service keeps it (its author's alone). */
function draft(m: Member, name: string, steps = STEPS, declaration = YAML): { id: string; version: string } {
  const id = `bd_${(++n).toString(16).padStart(32, '0')}`
  const now = new Date().toISOString()
  const version = draftVersion({ name, declaration, steps })
  db.prepare(`INSERT INTO browser_skill_drafts (company_id, id, user_id, name, domain, recording_ids, base_declaration, base_notes, declaration, steps, version, tried_version, created_at, updated_at, delete_at)
    VALUES (?, ?, ?, ?, ?, '[]', ?, '{"writes":[],"leftOut":[]}', ?, ?, ?, NULL, ?, ?, ?)`)
    .run(m.companyId, id, m.userId, name, DOMAIN, declaration, declaration, steps, version, now, now, new Date(Date.now() + 86_400_000).toISOString())
  return { id, version }
}
/** `d` put right: the same draft with new texts, as the draft service saves it. */
function putRight(m: Member, d: { id: string }, name: string, steps: string, declaration = YAML): { id: string; version: string } {
  const version = draftVersion({ name, declaration, steps })
  db.prepare('UPDATE browser_skill_drafts SET steps = ?, declaration = ?, version = ? WHERE company_id = ? AND id = ?').run(steps, declaration, version, m.companyId, d.id)
  return { id: d.id, version }
}
/** A press as the route makes it: the presser read again after the awaits (routes/guards.ts `stillStanding`). */
const STANDS = () => true
const ask = (m: Member, d: { id: string; version: string }, standsNow = STANDS) => services.browserSkillRequests.ask(m as never, d.id, { expectedVersion: d.version }, standsNow)
const approve = (m: Member, id: string, mode: 'per_run' | 'pre_approved' = 'per_run', standsNow = STANDS) => services.browserSkillRequests.approve(m as never, id, { mode }, standsNow)

beforeAll(async () => {
  workDir = makeTempDir('acb-browser-skill-requests-')
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  const past = new Date(Date.now() - 3_600_000).toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', past, past)
  db.prepare(`INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at, folder_kind) VALUES (?, ?, ?, ?, ?, ?, 'none')`).run(SHELF_CO, SHELF_CO, SHELF_CO, 'u-owner', past, past)
  for (const m of [owner, admin, sakura, kenta, shelfOwner, shelfSakura]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}-${m.companyId}`, m.userId, m.companyId, m.role, past, past)
  }
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  ensureCompanyScope(db, SHELF_CO)

  bare = join(process.env.REPOS_DIR!, `${CO}.git`)
  git(['init', '-q', '--bare', '--initial-branch=main', bare])
  configureBareRepo(bare)
  const clone = join(workDir, 'clone')
  git(['init', '-q', '--initial-branch=main', clone])
  git(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'start'], clone)
  git(['push', '-q', bare, 'main'], clone)

  services = (await import('../../src/composition')).services
  for (const m of [owner, shelfOwner]) value(services.agentBrowser.update(m as never, { mode: 'on', sites: [{ host: DOMAIN, level: 'write', assetHosts: [] }] }))
  // The inbox lists notices only with records on (a company with records off sees its own two kinds only).
  expect(services.records.updateSettings(owner as never, { enabled: true }).ok).toBe(true)
})

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true })
})

describe('a member\'s press asks the owners and admins; theirs decides', () => {
  let requestId: string
  const PATH = '.claude/skills/order-entry'

  it('a member\'s press writes nothing and tells every owner and admin once (not the sender)', async () => {
    const before = commits()
    const d = draft(sakura, 'order-entry')
    const v = value(await ask(sakura, d))
    requestId = v.id
    // The draft's version it asks for: the app says 「使えるようにしました」 of that one only.
    expect(v.version).toBe(d.version)
    expect(v).toMatchObject({ state: 'pending', name: 'order-entry', skillPath: PATH, domainRegistered: true, mine: true, steps: STEPS, declaration: YAML })
    expect(v.writes).toHaveLength(1)
    expect(commits()).toBe(before)
    expect(fileAt(`${PATH}/SKILL.md`)).toBeNull()
    expect(latestApproval(CO, PATH)).toBeUndefined()
    for (const m of [owner, admin]) expect(noticeKeys(CO, m.userId)).toContain(`${BROWSER_SKILL_REQUEST_NOTICE_PREFIX}${requestId}`)
    expect(noticeKeys(CO, sakura.userId)).toEqual([])
    expect(services.browserSkillRequests.noticeText(owner as never, `${BROWSER_SKILL_REQUEST_NOTICE_PREFIX}${requestId}`)).toContain('order-entry')
    // The notice's text is for owners / admins only.
    expect(services.browserSkillRequests.noticeText(kenta as never, `${BROWSER_SKILL_REQUEST_NOTICE_PREFIX}${requestId}`)).toBeNull()
  })

  it('is seen by its sender and the owners / admins only; another member cannot see, approve or decline it', async () => {
    expect(code(services.browserSkillRequests.get(sakura as never, requestId))).toBe('ok')
    expect(code(services.browserSkillRequests.get(admin as never, requestId))).toBe('ok')
    expect(code(services.browserSkillRequests.get(kenta as never, requestId))).toBe('BROWSER_SKILL_REQUEST_NOT_FOUND')
    expect(value(services.browserSkillRequests.list(kenta as never)).requests).toEqual([])
    expect(value(services.browserSkillRequests.list(owner as never)).requests.map(r => r.id)).toContain(requestId)
    expect(code(await approve(kenta, requestId, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_NOT_FOUND')
    // Its own sender cannot approve it either.
    expect(code(await approve(sakura, requestId, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_FORBIDDEN')
    expect(code(services.browserSkillRequests.decline(sakura as never, requestId))).toBe('BROWSER_SKILL_REQUEST_FORBIDDEN')
    expect(fileAt(`${PATH}/SKILL.md`)).toBeNull()
  })

  it('one approver wins: the Skill is written once, exactly as asked, and exactly that browser.yaml is approved', async () => {
    const before = commits()
    const [a, b] = await Promise.all([
      approve(owner, requestId, 'per_run'),
      approve(admin, requestId, 'pre_approved'),
    ])
    expect([code(a), code(b)].sort()).toEqual(['BROWSER_SKILL_REQUEST_BUSY', 'ok'])
    expect(commits()).toBe(before + 1)
    expect(fileAt(`${PATH}/SKILL.md`)).toBe(STEPS)
    expect(fileAt(`${PATH}/browser.yaml`)).toBe(YAML)
    const row = latestApproval(CO, PATH)
    expect(row).toMatchObject({ mode: 'per_run', how: 'approved', approved_by: 'u-owner', files_seen: null })
    // The member may now use it: the frames come from the approved declaration.
    expect(code(await services.browserSkills.approvedFrames(sakura as never, 'order-entry'))).toBe('ok')
    const v = value(services.browserSkillRequests.get(sakura as never, requestId))
    expect(v).toMatchObject({ state: 'approved', mode: 'per_run', decidedBy: { userId: 'u-owner' } })
    // Decided: the notice is gone from the inbox's text, a second press changes nothing.
    expect(services.browserSkillRequests.noticeText(admin as never, `${BROWSER_SKILL_REQUEST_NOTICE_PREFIX}${requestId}`)).toBeNull()
    expect(code(await approve(admin, requestId, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_DECIDED')
    expect(code(services.browserSkillRequests.decline(admin as never, requestId))).toBe('BROWSER_SKILL_REQUEST_DECIDED')
    // The sender is told once, in their own words; nobody else reads that notice.
    const done = `${BROWSER_SKILL_REQUEST_NOTICE_PREFIX}done:${requestId}`
    expect(noticeKeys(CO, sakura.userId)).toEqual([done])
    expect(services.browserSkillRequests.noticeText(sakura as never, done)).toContain('会社で使えるようになりました')
    expect(services.browserSkillRequests.noticeText(kenta as never, done)).toBeNull()
    // …and it reaches the sender's inbox list as the server builds it.
    expect(JSON.stringify(value(services.notifications.list(sakura as never)))).toContain('会社で使えるようになりました')
    expect(services.browserSkillRequests.noticeText(owner as never, done)).toBeNull()
  })

  it('never overwrites: asking for a name the company already has is refused, before and at the write', async () => {
    const before = commits()
    expect(code(await ask(kenta, draft(kenta, 'order-entry', 'ほかの手順\n')))).toBe('BROWSER_SKILL_REQUEST_TAKEN')
    // Asked before the name was taken, approved after: refused at the write, left open, nothing changed.
    const late = value(await ask(kenta, draft(kenta, 'late-entry', 'あとの手順\n')))
    await gitBrowserSkillWriter().writeCompanySkill(owner as never, { name: 'late-entry', steps: '先に置いた手順\n', declaration: YAML })
    const mid = commits()
    expect(code(await approve(owner, late.id, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_TAKEN')
    expect(commits()).toBe(mid)
    expect(fileAt('.claude/skills/late-entry/SKILL.md')).toBe('先に置いた手順\n')
    expect(value(services.browserSkillRequests.get(kenta as never, late.id)).state).toBe('pending')
    expect(fileAt(`${PATH}/SKILL.md`)).toBe(STEPS)
    expect(before).toBeLessThanOrEqual(mid)
  })

  it('a decline writes nothing', async () => {
    const r = value(await ask(kenta, draft(kenta, 'declined-entry')))
    const before = commits()
    expect(value(services.browserSkillRequests.decline(admin as never, r.id))).toMatchObject({ state: 'declined', decidedBy: { userId: 'u-admin' } })
    const done = `${BROWSER_SKILL_REQUEST_NOTICE_PREFIX}done:${r.id}`
    expect(noticeKeys(CO, kenta.userId)).toContain(done)
    expect(services.browserSkillRequests.noticeText(kenta as never, done)).toContain('見送りました')
    expect(commits()).toBe(before)
    expect(code(await approve(owner, r.id, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_DECIDED')
  })
})

describe('an owner / admin\'s own press is the approval', () => {
  it('written and approved in the same answer (pre-approved; the first run still shows its card once)', async () => {
    const before = commits()
    const v = value(await ask(admin, draft(admin, 'admin-entry')))
    expect(v).toMatchObject({ state: 'approved', mode: 'pre_approved', decidedBy: { userId: 'u-admin' } })
    expect(commits()).toBe(before + 1)
    expect(fileAt('.claude/skills/admin-entry/browser.yaml')).toBe(YAML)
    expect(latestApproval(CO, '.claude/skills/admin-entry')).toMatchObject({ mode: 'pre_approved', how: 'approved', approved_by: 'u-admin', files_seen: null })
    const frames = value(await services.browserSkills.approvedFrames(admin as never, 'admin-entry'))
    expect(frames.needsRunCard).toBe(true)
    // Nobody is asked: it never waited.
    expect(noticeKeys(CO, owner.userId).filter(k => k.endsWith(v.id))).toEqual([])
    expect(noticeKeys(CO, admin.userId).filter(k => k.endsWith(v.id))).toEqual([])
  })
})

describe('a draft put right takes the place of what it put there itself', () => {
  const WIDER = `${YAML}  - { method: POST, path: /api/notes, max: 1 }\n`
  const edit = (path: string, text: string) => commitFileEdit(bare, path, {
    message: 'edit', identity: { name: 't', email: 't@example.com' }, timeouts: { local: 10_000, push: 30_000 },
  }, () => text)

  it('the approval is the same as the first: a member\'s press changes nothing until an owner / admin\'s, which writes and approves the new texts', async () => {
    const PATH = '.claude/skills/better-entry'
    const first = draft(sakura, 'better-entry')
    expect(value(await approve(owner, value(await ask(sakura, first)).id, 'pre_approved')).state).toBe('approved')
    const old = latestApproval(CO, PATH)!
    const again = value(await ask(sakura, putRight(sakura, first, 'better-entry', '直した手順\n', WIDER)))
    expect(again.state).toBe('pending')
    // What it would write is in the request the approver reads: the new address too.
    expect(again.writes).toHaveLength(2)
    // ... and that it takes the place of the one in use, where a first request does not say so.
    expect(value(services.browserSkillRequests.get(owner as never, again.id)).replaces).toBe(true)
    expect(value(await ask(sakura, draft(sakura, 'brand-new-entry')))).not.toHaveProperty('replaces')
    expect(fileAt(`${PATH}/SKILL.md`)).toBe(STEPS)
    expect(latestApproval(CO, PATH)).toEqual(old)
    expect(value(await approve(admin, again.id, 'per_run')).state).toBe('approved')
    expect(fileAt(`${PATH}/SKILL.md`)).toBe('直した手順\n')
    expect(fileAt(`${PATH}/browser.yaml`)).toBe(WIDER)
    const now = latestApproval(CO, PATH)!
    expect(now).toMatchObject({ mode: 'per_run', approved_by: 'u-admin' })
    expect(now.declaration_hash).not.toBe(old.declaration_hash)
    // And again, over the second one now.
    expect(value(await ask(sakura, putRight(sakura, first, 'better-entry', '三回目\n'))).state).toBe('pending')
  })

  it('put right by someone since, or with a file more: refused before and at the write, and left as it is', async () => {
    const d = draft(sakura, 'edited-entry')
    await approve(owner, value(await ask(sakura, d)).id, 'per_run')
    // Asked while it was still as written; edited before the approver's press.
    const m = draft(sakura, 'edited-late-entry')
    await approve(owner, value(await ask(sakura, m)).id, 'per_run')
    const waiting = value(await ask(sakura, putRight(sakura, m, 'edited-late-entry', '直した手順\n')))
    await edit('.claude/skills/edited-late-entry/SKILL.md', '同僚が直した手順\n')
    await edit('.claude/skills/edited-entry/notes.md', 'メモ\n')
    const before = commits()
    const refused = await ask(sakura, putRight(sakura, d, 'edited-entry', '直した手順\n'))
    expect(code(refused)).toBe('BROWSER_SKILL_REQUEST_TAKEN')
    expect(JSON.stringify(refused)).toContain('前に入れた時と中身が変わっています')
    expect(code(await approve(owner, waiting.id, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_TAKEN')
    expect(commits()).toBe(before)
    expect(fileAt('.claude/skills/edited-late-entry/SKILL.md')).toBe('同僚が直した手順\n')
  })

  it('one of its two files gone is a change too', async () => {
    await edit('.claude/skills/half-entry/SKILL.md', STEPS)
    expect(await gitBrowserSkillWriter().writeCompanySkill(owner as never, { name: 'half-entry', steps: '直した手順\n', declaration: YAML }, { name: 'half-entry', steps: STEPS, declaration: YAML })).toBe('taken')
    expect(fileAt('.claude/skills/half-entry/SKILL.md')).toBe(STEPS)
  })

  it('another draft, even the same member\'s with the same name, replaces nothing', async () => {
    expect(value(await ask(owner, draft(owner, 'other-draft-entry'))).state).toBe('approved')
    expect(code(await ask(owner, draft(owner, 'other-draft-entry', '別の下書き\n')))).toBe('BROWSER_SKILL_REQUEST_TAKEN')
    expect(fileAt('.claude/skills/other-draft-entry/SKILL.md')).toBe(STEPS)
  })

  it('on the shelf too: the next version of the same item, unless its files are no longer those', async () => {
    const d = draft(shelfOwner, 'shelf-better')
    const item = () => shelfOf().skillShelf.itemAt('skill', null, 'shelf-better')!
    const stepsNow = () => Buffer.from(shelfOf().skillShelf.versionFiles(item().id, item().currentVersion!)!.find(f => f.path === 'SKILL.md')!.base64, 'base64').toString('utf8')
    await ask(shelfOwner, d)
    const id = item().id
    expect(value(await ask(shelfOwner, putRight(shelfOwner, d, 'shelf-better', '直した手順\n'))).state).toBe('approved')
    expect(item().id).toBe(id)
    expect(stepsNow()).toBe('直した手順\n')
    value(services.skillShelf.publish(shelfOwner as never, {
      kind: 'skill', departmentId: null, name: 'shelf-better', expectedVersion: item().currentVersion,
      files: [{ path: 'SKILL.md', base64: Buffer.from('同僚が直した手順\n').toString('base64') }],
    }) as never)
    expect(code(await ask(shelfOwner, putRight(shelfOwner, d, 'shelf-better', '三回目\n')))).toBe('BROWSER_SKILL_REQUEST_TAKEN')
    expect(stepsNow()).toBe('同僚が直した手順\n')
  })
  it('on the shelf, put right by someone between the request and the approval: refused at the write, and left as it is', async () => {
    const d = draft(shelfSakura, 'shelf-edited-late')
    expect(value(await approve(shelfOwner, value(await ask(shelfSakura, d)).id, 'per_run')).state).toBe('approved')
    const waiting = value(await ask(shelfSakura, putRight(shelfSakura, d, 'shelf-edited-late', '直した手順\n')))
    const version = () => shelfOf().skillShelf.itemAt('skill', null, 'shelf-edited-late')!.currentVersion
    value(services.skillShelf.publish(shelfOwner as never, {
      kind: 'skill', departmentId: null, name: 'shelf-edited-late', expectedVersion: version(),
      files: [{ path: 'SKILL.md', base64: Buffer.from('同僚が直した手順\n').toString('base64') }],
    }) as never)
    const theirs = version()
    expect(code(await approve(shelfOwner, waiting.id, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_TAKEN')
    expect(version()).toBe(theirs)
  })
})

describe('what is written is what was pressed for', () => {
  it('a draft changed since the press is refused; a draft without steps is refused', async () => {
    const d = draft(sakura, 'changed-entry')
    expect(code(await services.browserSkillRequests.ask(sakura as never, d.id, { expectedVersion: `sha256:${'0'.repeat(64)}` }, STANDS))).toBe('BROWSER_SKILL_DRAFT_CHANGED')
    expect(code(await ask(sakura, draft(sakura, 'empty-entry', '  \n')))).toBe('BROWSER_SKILL_REQUEST_NO_STEPS')
    // Someone else's draft is the same answer as none.
    expect(code(await ask(kenta, d))).toBe('BROWSER_SKILL_DRAFT_NOT_FOUND')
  })

  it('asking again for the same name replaces the open request (one open per name)', async () => {
    const first = value(await ask(sakura, draft(sakura, 'again-entry', '一回目\n')))
    const second = value(await ask(sakura, draft(sakura, 'again-entry', '二回目\n')))
    expect(value(services.browserSkillRequests.get(sakura as never, first.id)).state).toBe('replaced')
    expect(second.state).toBe('pending')
    expect(code(await approve(owner, first.id, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_DECIDED')
  })

  it('a write the push checker refuses (a secret in the steps) leaves the request open and nothing written', async () => {
    const r = value(await ask(sakura, draft(sakura, 'secret-entry', `鍵：AKIA${'A'.repeat(16)}\n`)))
    const before = commits()
    expect(code(await approve(owner, r.id, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_WRITE_FAILED')
    expect(commits()).toBe(before)
    expect(fileAt('.claude/skills/secret-entry/SKILL.md')).toBeNull()
    expect(value(services.browserSkillRequests.get(sakura as never, r.id)).state).toBe('pending')
  })

  it('a press that stopped halfway is taken again after a while, without writing twice', async () => {
    const r = value(await ask(sakura, draft(sakura, 'halfway-entry')))
    // The first press wrote the Skill and stopped before approving (left `writing`).
    await gitBrowserSkillWriter().writeCompanySkill(owner as never, { name: 'halfway-entry', steps: STEPS, declaration: YAML })
    db.prepare("UPDATE browser_skill_requests SET state = 'writing', writing_at = ? WHERE company_id = ? AND id = ?").run(new Date(Date.now() - 60_000).toISOString(), CO, r.id)
    expect(code(await approve(owner, r.id, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_BUSY')
    // Still well inside the worst write (lock wait + 5 push attempts): not taken.
    db.prepare("UPDATE browser_skill_requests SET writing_at = ? WHERE company_id = ? AND id = ?").run(new Date(Date.now() - 40 * 60_000).toISOString(), CO, r.id)
    expect(code(await approve(owner, r.id, 'per_run'))).toBe('BROWSER_SKILL_REQUEST_BUSY')
    db.prepare("UPDATE browser_skill_requests SET writing_at = ? WHERE company_id = ? AND id = ?").run(new Date(Date.now() - 61 * 60_000).toISOString(), CO, r.id)
    const before = commits()
    expect(value(await approve(owner, r.id, 'per_run')).state).toBe('approved')
    expect(commits()).toBe(before)
    expect(latestApproval(CO, '.claude/skills/halfway-entry')).toMatchObject({ how: 'approved', mode: 'per_run' })
  })

  it('a site no longer in the company\'s list is refused before anything is written', async () => {
    const r = value(await ask(sakura, draft(sakura, 'gone-site-entry')))
    value(services.agentBrowser.update(owner as never, { mode: 'on', sites: [{ host: 'other.example.test', level: 'write', assetHosts: [] }] }))
    try {
      const before = commits()
      expect(code(await approve(owner, r.id, 'per_run'))).toBe('BROWSER_SKILL_DOMAIN_NOT_REGISTERED')
      expect(commits()).toBe(before)
      expect(value(services.browserSkillRequests.get(sakura as never, r.id))).toMatchObject({ state: 'pending', domainRegistered: false })
    } finally {
      value(services.agentBrowser.update(owner as never, { mode: 'on', sites: [{ host: DOMAIN, level: 'write', assetHosts: [] }] }))
    }
  })
})

describe('the list', () => {
  it('an open request is listed before any number of decided ones (never pushed out by history)', async () => {
    const open = value(await ask(kenta, draft(kenta, 'old-open-entry')))
    const insert = db.prepare(`INSERT INTO browser_skill_requests (company_id, id, user_id, draft_id, name, domain, declaration, steps, version, state, requested_at, decided_by, decided_at, closed_at)
      VALUES (?, ?, 'u-kenta', ?, ?, ?, ?, 's', ?, 'declined', ?, 'u-owner', ?, ?)`)
    for (let i = 0; i < 600; i++) {
      const at = new Date(Date.now() + 1000 + i).toISOString()
      insert.run(CO, `bq_${(0xf0000 + i).toString(16).padStart(32, '0')}`, `bd_${'f'.repeat(32)}`, `many-${i}`, DOMAIN, YAML, `sha256:${'1'.repeat(64)}`, at, at, at)
    }
    expect(value(services.browserSkillRequests.list(owner as never)).requests.map(r => r.id)).toContain(open.id)
    expect(value(services.browserSkillRequests.list(kenta as never)).requests.map(r => r.id)).toContain(open.id)
  })
})

describe('a company without the shared folder: the Skill shelf', () => {
  it('the owner\'s press publishes the two files on the shelf and approves them', async () => {
    const r = value(await ask(shelfSakura, draft(shelfSakura, 'shelf-entry')))
    expect(r.state).toBe('pending')
    expect(shelfOf().skillShelf.itemAt('skill', null, 'shelf-entry')).toBeNull()
    expect(value(await approve(shelfOwner, r.id, 'pre_approved')).state).toBe('approved')
    const item = shelfOf().skillShelf.itemAt('skill', null, 'shelf-entry')
    expect(item?.currentVersion).toBeTruthy()
    const files = shelfOf().skillShelf.versionFiles(item!.id, item!.currentVersion!)!
    expect(Object.fromEntries(files.map(f => [f.path, Buffer.from(f.base64, 'base64').toString('utf8')]))).toEqual({ 'SKILL.md': STEPS, 'browser.yaml': YAML })
    expect(latestApproval(SHELF_CO, '.claude/skills/shelf-entry')).toMatchObject({ mode: 'pre_approved', how: 'approved' })
    expect(code(await services.browserSkills.approvedFrames(shelfSakura as never, 'shelf-entry'))).toBe('ok')
    // Never over an item that is there.
    expect(code(await ask(shelfSakura, draft(shelfSakura, 'shelf-entry', '別\n')))).toBe('BROWSER_SKILL_REQUEST_TAKEN')
  })
})

describe('guards the reviewers asked for', () => {
  const row = (id: string) => db.prepare('SELECT * FROM browser_skill_requests WHERE company_id = ? AND id = ?').get(CO, id) as Record<string, unknown>

  it('the database keeps what a request asks for, and a decided one stays decided (only its texts may be emptied, once closed)', async () => {
    const r = value(await ask(sakura, draft(sakura, 'trigger-entry')))
    expect(() => db.prepare("UPDATE browser_skill_requests SET steps = 'other' WHERE company_id = ? AND id = ?").run(CO, r.id)).toThrow(/keeps what it asks for/)
    // An open request's texts are never emptied either.
    expect(() => db.prepare("UPDATE browser_skill_requests SET steps = '', declaration = '' WHERE company_id = ? AND id = ?").run(CO, r.id)).toThrow(/keeps what it asks for/)
    value(services.browserSkillRequests.decline(owner as never, r.id))
    expect(() => db.prepare("UPDATE browser_skill_requests SET state = 'pending', decided_by = NULL, decided_at = NULL, closed_at = NULL WHERE company_id = ? AND id = ?").run(CO, r.id)).toThrow(/stays decided/)
    db.prepare("UPDATE browser_skill_requests SET steps = '', declaration = '' WHERE company_id = ? AND id = ?").run(CO, r.id)
    expect(row(r.id)).toMatchObject({ steps: '', declaration: '', state: 'declined' })
  })

  it('one open request per sender and name (the database refuses a second)', async () => {
    const r = value(await ask(sakura, draft(sakura, 'index-entry')))
    const copy = { ...row(r.id), id: `bq_${'9'.repeat(32)}` }
    const cols = Object.keys(copy)
    expect(() => db.prepare(`INSERT INTO browser_skill_requests (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => copy[c]))).toThrow(/UNIQUE/)
  })

  it('a member has at most 10 open requests at once', async () => {
    const m: Member = { companyId: CO, userId: 'u-sakura', role: 'member' }
    const before = value(services.browserSkillRequests.list(m as never)).requests.filter(x => x.state === 'pending').length
    for (let i = before; i < 10; i++) value(await ask(m, draft(m, `limit-entry-${i}`)))
    expect(code(await ask(m, draft(m, 'limit-entry-over')))).toBe('BROWSER_SKILL_REQUEST_LIMIT')
    // Clean up for the tests after: declined ones do not count.
    for (const x of value(services.browserSkillRequests.list(owner as never)).requests.filter(x => x.state === 'pending' && x.requestedBy.userId === 'u-sakura')) value(services.browserSkillRequests.decline(owner as never, x.id))
  })

  it('a holder taken over adds no approval: the first presser is refused and only the second approves', async () => {
    const r = value(await ask(sakura, draft(sakura, 'takeover-entry')))
    // The same rules over the same database, with a writer whose first write is held open (a slow push).
    let releaseFirst!: () => void
    const held = new Promise<void>(res => { releaseFirst = res })
    let writes = 0
    const gitWriter = gitBrowserSkillWriter()
    const slowService = createBrowserSkillRequestService({
      companyData: sqliteCompanyData(db), clock: systemClock, ids: randomIds, transactions: sqliteTransactions(db),
      memberships: { listByCompany: () => [] }, accounts: { byIds: () => new Map() }, drafts: services.browserSkillDrafts,
      approvalOfWritten: (m, path, decl) => services.browserSkills.approvalOfWritten(m, path, decl),
      gitWriter: {
        writeCompanySkill: async (approver, files) => { if (++writes === 1) await held; return gitWriter.writeCompanySkill(approver, files) },
        companySkillTaken: (companyId, name) => gitWriter.companySkillTaken(companyId, name),
      },
      hasCompanyFolder: () => true, publish: () => { throw new Error('not on the shelf') },
      registeredHosts: () => [DOMAIN],
    })
    const first = slowService.approve(owner as never, r.id, { mode: 'pre_approved' }, STANDS)
    await new Promise(res => setTimeout(res, 20))
    // The first press's hold looks abandoned; the second presser takes it and finishes.
    db.prepare("UPDATE browser_skill_requests SET writing_at = ? WHERE company_id = ? AND id = ?").run(new Date(Date.now() - 61 * 60_000).toISOString(), CO, r.id)
    expect(value(await slowService.approve(admin as never, r.id, { mode: 'per_run' }, STANDS)).state).toBe('approved')
    releaseFirst()
    expect(code(await first)).toBe('BROWSER_SKILL_REQUEST_BUSY')
    const approvals = db.prepare('SELECT mode, approved_by FROM browser_skill_approvals WHERE company_id = ? AND skill_path = ?').all(CO, '.claude/skills/takeover-entry')
    expect(approvals).toEqual([{ mode: 'per_run', approved_by: 'u-admin' }])
    expect(row(r.id)).toMatchObject({ state: 'approved', decided_by: 'u-admin' })
  })

  it('a company Skill already there with exactly these files is "same" (approved, no second write); one more file is "taken"', async () => {
    const writer = gitBrowserSkillWriter()
    expect(await writer.writeCompanySkill(owner as never, { name: 'same-entry', steps: STEPS, declaration: YAML })).toBe('written')
    const before = commits()
    expect(await writer.writeCompanySkill(owner as never, { name: 'same-entry', steps: STEPS, declaration: YAML })).toBe('same')
    expect(await writer.writeCompanySkill(owner as never, { name: 'same-entry', steps: '別の手順\n', declaration: YAML })).toBe('taken')
    // A member's extra file beside the two: no longer exactly this Skill.
    await commitFileEdit(bare, '.claude/skills/same-entry/notes.md', {
      message: 'extra', identity: { name: 't', email: 't@example.com' }, timeouts: { local: 10_000, push: 30_000 },
    }, () => 'メモ\n')
    expect(commits()).toBe(before + 1)
    expect(await writer.writeCompanySkill(owner as never, { name: 'same-entry', steps: STEPS, declaration: YAML })).toBe('taken')
  })

  it('on the shelf, an item already holding exactly these files is "same": approved without a new version', async () => {
    const r = value(await ask(shelfSakura, draft(shelfSakura, 'shelf-same-entry')))
    // A press that stopped after publishing: the item is there with exactly the request's files.
    const shelfWriter = shelfBrowserSkillWriter({ companyData: sqliteCompanyData(db), publish: (m, body) => services.skillShelf.publish(m, body) })
    expect(await shelfWriter.writeCompanySkill(shelfOwner as never, { name: 'shelf-same-entry', steps: STEPS, declaration: YAML })).toBe('written')
    const version = shelfOf().skillShelf.itemAt('skill', null, 'shelf-same-entry')!.currentVersion
    expect(value(await approve(shelfOwner, r.id, 'per_run')).state).toBe('approved')
    expect(shelfOf().skillShelf.itemAt('skill', null, 'shelf-same-entry')!.currentVersion).toBe(version)
    expect(await shelfWriter.writeCompanySkill(shelfOwner as never, { name: 'shelf-same-entry', steps: '別の手順\n', declaration: YAML })).toBe('taken')
  })

  it('a presser who lost their role during the press adds nothing: no commit, no approval, still waiting', async () => {
    const r = value(await ask(sakura, draft(sakura, 'role-lost-entry')))
    const before = commits()
    expect(code(await approve(owner, r.id, 'per_run', () => false))).toBe('BROWSER_SKILL_REQUEST_FORBIDDEN')
    expect(commits()).toBe(before)
    expect(latestApproval(CO, '.claude/skills/role-lost-entry')).toBeUndefined()
    expect(row(r.id)).toMatchObject({ state: 'pending' })
    // Lost only after the write: the Skill stands, but no approval is added and it waits again.
    let calls = 0
    expect(code(await approve(owner, r.id, 'per_run', () => ++calls === 1))).toBe('BROWSER_SKILL_REQUEST_FORBIDDEN')
    expect(latestApproval(CO, '.claude/skills/role-lost-entry')).toBeUndefined()
    expect(row(r.id)).toMatchObject({ state: 'pending' })
  })

  it('a declined request\'s texts are emptied 30 days after; an approved one keeps them; the list sends texts only while open', async () => {
    const d1 = value(await ask(sakura, draft(sakura, 'old-declined-entry')))
    value(services.browserSkillRequests.decline(owner as never, d1.id))
    expect(value(services.browserSkillRequests.get(sakura as never, d1.id))).toMatchObject({ steps: '', declaration: '', writes: [] })
    const a1 = value(await ask(sakura, draft(sakura, 'kept-approved-entry')))
    value(await approve(owner, a1.id, 'per_run'))
    expect(services.browserSkillRequests.clearClosed(CO)).toBe(0)
    db.exec("DROP TRIGGER browser_skill_requests_fixed")
    try {
      const old = new Date(Date.now() - 31 * 86_400_000).toISOString()
      db.prepare('UPDATE browser_skill_requests SET closed_at = ? WHERE company_id = ? AND id IN (?, ?)').run(old, CO, d1.id, a1.id)
    } finally {
      const { browserSkillRequestSchema } = await import('../../src/db/schema/browser-skill-requests')
      db.exec(browserSkillRequestSchema)
    }
    expect(services.browserSkillRequests.clearClosed(CO)).toBeGreaterThanOrEqual(1)
    expect(row(d1.id)).toMatchObject({ steps: '', declaration: '' })
    expect(row(a1.id).steps).not.toBe('')
  })
})

describe('what the sender\'s own recording stopped (the line to a company Skill: a person approves it knowing so)', () => {
  it('whoever decides is told beside a write that its sender\'s recording stopped it, as it stood when it was asked; nothing of the recording itself, and nothing of who else recorded', async () => {
    const keep = (id: string, userId: string, path: string) => db.prepare(`INSERT INTO browser_recordings (company_id, id, user_id, domain, lines, content, created_at, delete_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)`)
      .run(CO, id, userId, DOMAIN, JSON.stringify({ format: 3, domain: DOMAIN, hosts: [], steps: [{ id: 1, kind: 'send', method: 'POST', override: null, address: path, fields: [{ name: 'himitsu_no_ran', value: '値1', from: null }], status: null, answerKeys: null, after: null, count: 1, bareQuery: false, held: true }] }),
        new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString())
    const TWO = `domain: ${DOMAIN}\nwrites:\n  - { method: POST, path: /api/orders, max: 1 }\n  - { method: POST, path: /api/loans, max: 1 }\n`
    keep(`br_${'1'.repeat(32)}`, sakura.userId, '/api/loans')
    keep(`br_${'2'.repeat(32)}`, kenta.userId, '/api/orders')
    const asked = value(await ask(sakura, draft(sakura, 'loan-entry', STEPS, TWO)))
    db.prepare('DELETE FROM browser_recordings WHERE company_id = ?').run(CO)
    const seen = value(services.browserSkillRequests.get(admin as never, asked.id))
    expect(seen.writes.map(w => w.includes('送る前に止めています'))).toEqual([false, true])
    expect(JSON.stringify(seen)).not.toContain('himitsu')
    expect(() => db.prepare("UPDATE browser_skill_requests SET stopped = NULL WHERE id = ?").run(asked.id)).toThrow()
    value(services.browserSkillRequests.decline(admin as never, asked.id))
    // Nothing stopped: the lines are as they were.
    const plain = value(await ask(sakura, draft(sakura, 'loan-other', STEPS, TWO)))
    expect(plain.writes.some(w => w.includes('実演'))).toBe(false)
    value(services.browserSkillRequests.decline(admin as never, plain.id))
  })
})
