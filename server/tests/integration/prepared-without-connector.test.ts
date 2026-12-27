/**
 * A business plugin that uses no connector (the usual one an FDE makes): what its step's run prepared is a set to check and
 * send like any other's — its card, 「確かめて送る」 and ［AI に直してもらう］. Two unlike works, by their declarations alone,
 * over the server's own routes; Google is not connected here, so a press gets as far as the mail's own send and no farther.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const people = [{ id: 'nc-sato', email: 'sato@acme.example', name: '架空 佐藤' }, { id: 'nc-mori', email: 'mori@acme.example', name: '架空 森' }]
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn(async (r: Request) => { const id = r.headers.get('x-test-user'); return id ? { id, email: `${id}@example.test`, name: id, image: null } : null }),
  getUsersByIds: vi.fn((ids: string[]) => new Map(people.filter(p => ids.includes(p.id)).map(p => [p.id, { ...p, image: null }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'nc-co'
const T0 = '2026-12-01T00:00:00.000Z'
const owner = { companyId: CO, userId: 'nc-owner', role: 'owner' as const }
const sato = { companyId: CO, userId: 'nc-sato', role: 'member' as const }

const type = (label: string, from: string, to: string, extra = '') => `---
label: ${label}
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  assignee: { label: 担当, kind: person, source: server }
${extra}states: [${from}, ${to}]
initial: ${from}
final: []
actions:
  move: { label: 進める, from: [${from}], to: ${to}, who: [assignee] }
---
# ${label}
`
const plugin = (id: string, t: string, step: string, state: string, sends: string) => `id: ${id}
label: ${id}（見本）
version: 0.1.0
kind: official
contract: 2
description: 見本
types: [${t}]
steps:
  ${step}:
    label: 下書きを作る
    for: { type: ${t}, state: ${state} }
    start: ai_turn
    procedure: { default: steps/do.md }
    tools: [records, outbound_draft]
    actions: []
    sends: [${sends}]
`
const WORKS = [
  { id: 'sample-repairs', type: 'repair', step: 'ask', slot: 'maker',
    manifest: plugin('sample-repairs', 'repair', 'ask', 'broken', '{ slot: maker, kind: mail }'), def: type('修理', 'broken', 'asked') },
  { id: 'sample-seminars', type: 'seminar', step: 'invite', slot: 'speaker',
    manifest: plugin('sample-seminars', 'seminar', 'invite', 'planned', '{ slot: speaker, kind: mail, optional: true }'), def: type('勉強会', 'planned', 'invited', '  held_on: { label: 開く日, kind: date, source: server }\n') },
] as const

const shelfDir = fs.realpathSync.native(mkdtempSync(join(tmpdir(), 'acb-noconn-')))
for (const w of WORKS) {
  const dir = join(shelfDir, `${w.id}@0.1.0`)
  mkdirSync(join(dir, 'types'), { recursive: true })
  mkdirSync(join(dir, 'steps'))
  writeFileSync(join(dir, 'plugin.yaml'), w.manifest)
  writeFileSync(join(dir, 'types', `${w.type}.md`), w.def)
  writeFileSync(join(dir, 'steps', 'do.md'), '# 下書き\n')
}

let services: Json
let db: Json
let n = 0
const http = async (method: string, path: string, body?: Json): Promise<{ status: number; body: Json }> => {
  const { app } = await import('../../src/app')
  const r = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'x-test-user': sato.userId, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, body: await r.json() }
}
const must = (r: { status: number; body: Json }): Json => { expect(r.status, JSON.stringify(r.body)).toBeLessThan(300); return r.body.data }

beforeAll(async () => {
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(WORKS.map(w => `${w.id}@0.1.0`)))
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, T0, T0)
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, T0, 'x')
  for (const [userId, role] of [[owner.userId, 'owner'], ['nc-sato', 'member'], ['nc-mori', 'member']]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${userId}`, userId, CO, role, T0, T0)
  for (const w of WORKS) {
    expect((await services.plugins.install(owner, w.id, { version: '0.1.0', keyId: null })).ok).toBe(true)
    expect((await services.plugins.setEnabled(owner, w.id, { enabled: true })).ok).toBe(true)
  }
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, T0)
}, 120_000)
afterAll(() => { delete process.env.PLUGINS_DIR; rmSync(shelfDir, { recursive: true, force: true }) })

/** The step's run, with its mail drafted, finished. `drafts`: how often its AI drafts it. */
async function prepared(w: (typeof WORKS)[number], drafts = 1): Promise<{ runId: string; mails: string[] }> {
  const create = (t: string, title: string, fields: Json): string => {
    const r = services.recordEngine.create(sato, { kind: 'human' }, { type: t, title, fields })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return r.value.record.id
  }
  const recordId = create(w.type, `見本 ${++n}`, { assignee: sato.userId })
  const run = must(await http('POST', '/ai-run-claims', { recordId, step: `${w.id}__${w.step}`, deviceId: 'app-noconn-1', conversationId: `conv-noconn-${++n}` })).run
  const bundleId = create('project', `件 ${++n}`, { owner: sato.userId })
  const mails: string[] = []
  for (let i = 0; i < drafts; i++) {
    const offered = await services.outboundMail.recipients(sato, { bundleId })
    const made = await services.outboundMail.create(sato, { kind: 'ai', source: 'claude-code', conversationId: null, runId: run.id }, {
      bundleId, toRefs: [offered.value.recipients.find((r: Json) => r.email === 'mori@acme.example').ref], subject: `見本 ${++n}`, body: '架空の本文です。',
    })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    mails.push(made.value.draft.id)
    db.prepare(`INSERT INTO ai_run_operations (company_id, run_id, key, fingerprint, kind, state, generation, ref_kind, ref_id, created_at, updated_at)
      VALUES (?, ?, ?, 'f', 'mail-draft', 'done', 1, 'outbound', ?, ?, ?)`).run(CO, run.id, `k-${++n}`, made.value.draft.id, T0, T0)
  }
  must(await http('POST', `/ai-runs/${run.id}/finish`, { generation: run.generation, outcome: 'done' }))
  return { runId: run.id, mails }
}

describe.each(WORKS)('what a run of $id prepared, a plugin with no connector', w => {
  it('is a set to check: its card has the mail, and the press goes on to the send itself', async () => {
    const { runId, mails } = await prepared(w)
    const view = must(await http('GET', `/ai-runs/${runId}/prepared`)).prepared
    expect(view).toMatchObject({ readiness: 'ready', slots: [{ slot: w.slot, id: mails[0] }] })
    const pressed = await http('POST', `/ai-runs/${runId}/prepared/press`, { hash: view.hash, slots: view.slots.map((s: Json) => ({ slot: s.slot, hash: s.hash })) })
    expect(JSON.stringify(pressed.body)).toContain('GOOGLE_UNAVAILABLE')
  })

  it('can be given back to the AI to correct, and is a set of the correction then', async () => {
    const { runId } = await prepared(w)
    const { run } = must(await http('POST', `/ai-runs/${runId}/correct`, { deviceId: 'app-noconn-1', conversationId: `conv-noconn-${++n}` }))
    expect(run).toMatchObject({ corrects: runId, state: 'running' })
    must(await http('POST', `/ai-runs/${run.id}/finish`, { generation: run.generation, outcome: 'done', left: [] }))
    expect(must(await http('GET', `/ai-runs/${run.id}/prepared`)).prepared).toMatchObject({ readiness: 'ready', slots: [{ slot: w.slot }] })
  })

  it('is one mail however often its AI drafts it: again in one run revises the draft there is', async () => {
    const { mails } = await prepared(w, 2)
    expect(mails[1]).toBe(mails[0])
  })

  it('is none once the plugin is turned off', async () => {
    const { runId } = await prepared(w)
    expect((await services.plugins.setEnabled(owner, w.id, { enabled: false })).ok).toBe(true)
    try { expect(await http('GET', `/ai-runs/${runId}/prepared`)).toMatchObject({ status: 404, body: { code: 'PREPARED_NOTHING' } }) }
    finally { expect((await services.plugins.setEnabled(owner, w.id, { enabled: true })).ok).toBe(true) }
  })
})
