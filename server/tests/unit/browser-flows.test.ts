/**
 * A browser flow's approval (services/browser-flows.ts; design 12-23 §3-2, B2a): approved by an owner / admin over exactly
 * the steps' Skill approvals they saw, kept with the flow's text, and in force only while the file and every pinned step
 * approval are still the same. Real services over an in-memory database; the company's Skills from a fake source.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createHash, randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { createBrowserSkillService, type BrowserSkillService } from '../../src/services/browser-skills'
import type { BrowserFlowService } from '../../src/services/browser-flows'
import type { BrowserSkillContent, BrowserSkillSource } from '../../src/ports/browser-skills'
import type { Member } from '../../src/services/access'
import type { Outcome, Refusal } from '../../src/services/outcome'

const T0 = Date.parse('2026-12-23T00:00:00.000Z')
const CO = 'co-1'
const OTHER_CO = 'co-2'
const owner: Member = { companyId: CO, userId: 'u-owner', role: 'owner' }
const admin: Member = { companyId: CO, userId: 'u-admin', role: 'admin' }
const alice: Member = { companyId: CO, userId: 'u-alice', role: 'member' }
const bob: Member = { companyId: CO, userId: 'u-bob', role: 'member' }
const otherOwner: Member = { companyId: OTHER_CO, userId: 'u-other', role: 'owner' }
const APPLY = '.claude/skills/apply-request'
const PARTNER = '.claude/skills/partner-entry'
const FLOW = '.claude/skills/apply-then-partner'
const DEPT_FLOW = '営業/.claude/skills/apply-then-partner'

const SOURCE_YAML = 'domain: apply.example.test\nwrites:\n  - { method: POST, path: /api/search, max: 3 }\n  - { id: apply, method: POST, path: /api/requests, max: 1 }\n'
const TARGET_YAML = 'domain: partner.example.test\nwrites:\n  - { method: POST, path: /api/partners, max: 1, body: [request_no, memo] }\n'
const FLOW_YAML = `flow: 1\nsteps:\n  - skill: ${APPLY}\n  - skill: ${PARTNER}\n    carry:\n      request_no: { from: 1, made: apply }\n`

const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')
const iso = (ms: number) => new Date(ms).toISOString()
let conn: Database.Database
let skills: BrowserSkillService
let flows: BrowserFlowService
let store: Record<string, BrowserSkillContent>
let flowFiles: Record<string, string | 'too-large'>
/** Runs while a Skill is read (between the service's awaits), once. */
let duringRead: (() => void) | null = null
/** Who does not read the department 営業 now. */
let notReadingSales: Set<string>

const source: BrowserSkillSource = {
  list: async () => ({ paths: Object.keys(store).sort(), complete: true }),
  withName: async (_c, name) => ({ paths: Object.keys(store).filter(p => p.endsWith(`/${name}`)), complete: true }),
  read: async (companyId, path) => { duringRead?.(); return companyId === CO ? store[path] ?? null : null },
  pushed: async () => [],
  shelfLanded: async () => null,
  stepFiles: async () => [],
  flow: async (companyId, path) => (companyId === CO && path in flowFiles ? { path, text: flowFiles[path], files: `git:${sha(path + String(flowFiles[path])).slice(0, 40)}` } : null),
}
function put(path: string, declaration: string) {
  store[path] = { path, declaration, files: `git:${sha(path + declaration).slice(0, 40)}` }
}
function value<T>(r: Outcome<T>): T {
  if (!r.ok) throw new Error(JSON.stringify((r as Refusal).body))
  return r.value
}
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)

async function approveSkill(path: string, mode: 'per_run' | 'pre_approved' = 'pre_approved') {
  const item = value(await skills.list(owner)).items.find(i => i.path === path)!
  value(await skills.approve(owner, { skill: path, declarationHash: item.declarationHash, files: item.files, mode }))
}
/** The approval page as the approver reads it, sent back as seen. */
async function approveFlow(m: Member = owner, flow = FLOW) {
  const v = value(await flows.view(m, flow))
  return flows.approve(m, { flow, flowHash: v.flowHash, children: v.steps.map(s => ({ skill: s.skill, declarationHash: s.declarationHash, approval: s.approval })) })
}

beforeEach(async () => {
  conn = new Database(':memory:')
  initDatabase(conn)
  for (const co of [CO, OTHER_CO]) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u-owner', iso(T0), iso(T0))
  for (const [co, m, role] of [[CO, owner, 'owner'], [CO, admin, 'admin'], [CO, alice, 'member'], [CO, bob, 'member'], [OTHER_CO, otherOwner, 'owner']] as const) {
    conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${co}-${m.userId}`, m.userId, co, role, iso(T0), iso(T0))
  }
  store = {}
  duringRead = null
  flowFiles = { [FLOW]: FLOW_YAML }
  notReadingSales = new Set([bob.userId])
  const companyData = sqliteCompanyData(conn)
  const clock = { now: () => iso(T0), nowMs: () => T0 }
  skills = createBrowserSkillService({
    companyData, clock, ids: { newId: () => randomBytes(8).toString('hex'), newToken: () => randomBytes(32).toString('hex') },
    memberships: sqliteMembershipRepository(conn), accounts: { byIds: ids => new Map(ids.map(id => [id, { name: id, email: `${id}@example.test` }])) },
    source, registeredHosts: () => ['apply.example.test', 'partner.example.test'], sha256: sha,
    readsPath: (m, path) => !(notReadingSales.has(m.userId) && path.startsWith('営業/')),
  })
  flows = skills.flows
  put(APPLY, SOURCE_YAML)
  put(PARTNER, TARGET_YAML)
  await approveSkill(APPLY)
  await approveSkill(PARTNER, 'per_run')
})

describe('a flow\'s approval: over exactly its steps\' Skill approvals (B2a)', () => {
  it('an owner or admin approves the flow they read; it is then in force, with the flow as approved and each step pinned', async () => {
    const before = value(await flows.view(owner, FLOW))
    expect(before).toMatchObject({ flow: FLOW, approved: false, problem: null, flowHash: `sha256:${sha(FLOW_YAML)}` })
    expect(before.steps.map(s => s.skill)).toEqual([APPLY, PARTNER])
    expect(code(await flows.inForce(alice, FLOW))).toBe('BROWSER_FLOW_NOT_APPROVED')
    value(await approveFlow(admin))
    expect(value(await flows.view(owner, FLOW))).toMatchObject({ approved: true })
    const f = value(await flows.inForce(alice, FLOW))
    expect(f.flow.steps[1].carry).toEqual({ request_no: { from: 1, made: 'apply' } })
    expect(f.children.map(c => c.skill)).toEqual([APPLY, PARTNER])
    // The flow's text is kept with the approval as approved (a run follows that version, never a later file).
    expect(conn.prepare('SELECT flow_text FROM browser_flow_approvals').get()).toEqual({ flow_text: FLOW_YAML })
  })

  it('only owners and admins approve, revoke or read the page; a member, another company: refused or none', async () => {
    expect(code(await flows.view(alice, FLOW))).toBe('BROWSER_FLOW_FORBIDDEN')
    expect(code(await approveFlow(owner).then(() => flows.revoke(alice, { flow: FLOW })))).toBe('BROWSER_FLOW_FORBIDDEN')
    expect(code(await flows.approve(alice, { flow: FLOW, flowHash: `sha256:${sha(FLOW_YAML)}`, children: [] }))).toBe('BROWSER_FLOW_FORBIDDEN')
    expect(code(await flows.view(otherOwner, FLOW))).toBe('BROWSER_FLOW_NOT_FOUND')
    expect(code(await flows.inForce(otherOwner, FLOW))).toBe('BROWSER_FLOW_NOT_FOUND')
  })

  it('compare-and-set: the file changed, a step re-approved (even at the same hash) or not approved since it was read refuses', async () => {
    const v = value(await flows.view(owner, FLOW))
    const send = () => flows.approve(owner, { flow: FLOW, flowHash: v.flowHash, children: v.steps.map(s => ({ skill: s.skill, declarationHash: s.declarationHash, approval: s.approval })) })
    // Same hash, new approval number: the approver saw another approval.
    await approveSkill(PARTNER, 'pre_approved')
    expect(code(await send())).toBe('BROWSER_FLOW_CHANGED')
    flowFiles[FLOW] = FLOW_YAML + '\n'
    expect(code(await approveFlow().then(() => send()))).toBe('BROWSER_FLOW_CHANGED')
    value(skills.revoke(owner, { skill: APPLY }))
    flowFiles[FLOW] = FLOW_YAML
    const w = value(await flows.view(owner, FLOW))
    expect(w.problem).not.toBeNull()
    expect(code(await approveFlow())).toBe('BROWSER_FLOW_STEP_NOT_APPROVED')
  })

  it('compare-and-set on the file: a flow changed after it was read is not approved as the old one', async () => {
    const v = value(await flows.view(owner, FLOW))
    flowFiles[FLOW] = FLOW_YAML + '# a later note\n'
    expect(code(await flows.approve(owner, { flow: FLOW, flowHash: v.flowHash, children: v.steps.map(s => ({ skill: s.skill, declarationHash: s.declarationHash, approval: s.approval })) }))).toBe('BROWSER_FLOW_CHANGED')
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_flow_approvals').get()).toEqual({ n: 0 })
  })

  it('the wiring must fit the steps\' approved declarations', async () => {
    flowFiles[FLOW] = FLOW_YAML.replace('made: apply', 'made: nothing')
    expect(value(await flows.view(owner, FLOW)).problem).not.toBeNull()
    expect(code(await approveFlow())).toBe('BROWSER_FLOW_BAD')
    flowFiles[FLOW] = 'flow: 2\nsteps: []\n'
    expect(code(await approveFlow())).toBe('BROWSER_FLOW_BAD')
  })

  it('in force only while nothing moved: a step re-approved, revoked or changed, the file changed, the flow revoked', async () => {
    value(await approveFlow())
    // A step's Skill re-approved (same hash): the flow needs approving again.
    await approveSkill(APPLY, 'per_run')
    expect(code(await flows.inForce(alice, FLOW))).toBe('BROWSER_FLOW_NOT_APPROVED')
    expect(value(await flows.view(owner, FLOW)).approved).toBe(false)
    value(await approveFlow())
    expect(value(await flows.inForce(alice, FLOW)).approval).toBeGreaterThan(0)
    // A step's declaration changed (its approval no longer in force for the pinned hash).
    put(PARTNER, TARGET_YAML.replace('memo]', 'memo, note]'))
    expect(code(await flows.inForce(alice, FLOW))).toBe('BROWSER_FLOW_NOT_APPROVED')
    expect(value(await flows.view(owner, FLOW)).approved).toBe(false)
    put(PARTNER, TARGET_YAML)
    expect(value(await flows.inForce(alice, FLOW)).flowPath).toBe(FLOW)
    // The file changed.
    flowFiles[FLOW] = FLOW_YAML + '# later\n'
    expect(code(await flows.inForce(alice, FLOW))).toBe('BROWSER_FLOW_NOT_APPROVED')
    flowFiles[FLOW] = FLOW_YAML
    // Revoked: once; and a revoked approval stays revoked.
    value(flows.revoke(owner, { flow: FLOW }))
    expect(code(flows.revoke(owner, { flow: FLOW }))).toBe('BROWSER_FLOW_NOT_APPROVED')
    expect(code(await flows.inForce(alice, FLOW))).toBe('BROWSER_FLOW_NOT_APPROVED')
    expect(() => conn.prepare('UPDATE browser_flow_approvals SET revoked_at = NULL, revoked_by = NULL').run()).toThrow(/fixed once written/)
    expect(() => conn.prepare("UPDATE browser_flow_approvals SET flow_text = 'x'").run()).toThrow(/fixed once written/)
  })

  it('revoked while its steps were being read: not in force (the approval is looked at again after the reads)', async () => {
    value(await approveFlow())
    duringRead = () => { duringRead = null; value(flows.revoke(owner, { flow: FLOW })) }
    expect(code(await flows.inForce(alice, FLOW))).toBe('BROWSER_FLOW_NOT_APPROVED')
    // The page too: never 「承認済み」 for an approval revoked while it was read.
    value(await approveFlow())
    duringRead = () => { duringRead = null; value(flows.revoke(owner, { flow: FLOW })) }
    expect(value(await flows.view(owner, FLOW)).approved).toBe(false)
  })

  it('a flow file over 4 KB as text is refused plainly (never a failed write)', async () => {
    flowFiles[FLOW] = FLOW_YAML + `# ${'日'.repeat(1400)}\n`
    expect(value(await flows.view(owner, FLOW))).toMatchObject({ flowHash: null, approved: false })
    expect(code(await flows.approve(owner, { flow: FLOW, flowHash: `sha256:${sha(flowFiles[FLOW] as string)}`, children: [] }))).toBe('BROWSER_FLOW_CHANGED')
    expect(conn.prepare('SELECT COUNT(*) AS n FROM browser_flow_approvals').get()).toEqual({ n: 0 })
  })

  it('a department\'s flow is used only by a member who reads that department now', async () => {
    flowFiles[DEPT_FLOW] = FLOW_YAML
    value(await approveFlow(owner, DEPT_FLOW))
    expect(value(await flows.inForce(alice, DEPT_FLOW)).flowPath).toBe(DEPT_FLOW)
    expect(code(await flows.inForce(bob, DEPT_FLOW))).toBe('BROWSER_FLOW_NOT_FOUND')
  })
})
