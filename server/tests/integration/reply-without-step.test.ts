/**
 * What happens to an answer to a mail when no business plugin of the company starts a step from it: the inbox and the core AI's
 * own turns alone, whichever plugins the company uses. The same story is told in a company with no plugin and in one whose
 * plugin has steps of its own, and both give the one answer written here.
 *
 * Guards: what is taken in, whose turn it is after each message, what the core AI can claim and finish, who is told, and that the plugin's own step on its record is neither started nor stopped by a mail.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { addCompany, turnOnRecords } from '../helpers/company-rows'
import { enableSampleSales, PLUGIN_FIXTURES } from '../helpers/plugin-packages'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const emailOf = (id: string) => `${id}@acme.example`
vi.mock('../../src/lib/auth', async () => (await import('../helpers/fake-auth')).fakeAuth({ id: null }, id => ({ email: emailOf(id), name: id })))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any, writer: any
let shelfDir: string
const CUSTOMER = { address: 'tanaka@client.example', name: '田中' }
const STEPS = `
steps:
  work:
    label: 案件を進める
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/work.md }
    tools: [records]
`

beforeAll(async () => {
  shelfDir = makeTempDir('acb-rws-shelf-')
  const dir = join(shelfDir, 'sample-sales@0.1.0')
  cpSync(join(PLUGIN_FIXTURES, 'sample-sales'), dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('contract: 1', 'contract: 2') + STEPS)
  mkdirSync(join(dir, 'steps'), { recursive: true })
  writeFileSync(join(dir, 'steps', 'work.md'), '# work\n')
  process.env.PLUGINS_DIR = shelfDir
  for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  await services.pluginShelf.load()
  const { createServiceRecordWriter } = await import('../../src/services/record-engine')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
  const { systemClock, randomIds } = await import('../../src/adapters/system')
  writer = createServiceRecordWriter({
    companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), clock: systemClock, ids: randomIds,
    isMember: () => true, roleOf: () => 'member', notify: () => {},
  })
  for (const co of ['rws-none', 'rws-steps']) {
    addCompany(db, co, { boss: 'owner', sales: 'member' })
    await turnOnRecords(db, co)
  }
  await enableSampleSales(services.plugins, { companyId: 'rws-steps', userId: 'boss', role: 'owner' })
})

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

/** Tells the story in one company; everything a member or their app could see of it, ids left out. */
async function story(co: string, dealId: string | null) {
  const me = { companyId: co, userId: 'sales', role: 'member' }
  const seen: Json[] = []
  const stateOf = (id: string) => (db.prepare('SELECT state FROM record_state WHERE company_id = ? AND record_id = ?').get(co, id) as Json)?.state
  const turns = () => {
    const r = services.records.aiTurn(me)
    if (!r.ok) throw new Error(JSON.stringify(r))
    return r.value.records.filter((x: Json) => x.id !== dealId)
  }
  const told = () => (db.prepare('SELECT user_id, kind FROM notifications WHERE company_id = ? ORDER BY rowid').all(co) as Json[]).map(n => `${n.user_id}:${n.kind}`)
  const note = (what: string, outcome?: string) => seen.push({ what, ...(outcome ? { outcome } : {}), turns: turns().map((x: Json) => `${x.type}:${stateOf(x.id)}`).sort(), told: told() })
  const at = (minutes: number) => new Date(Date.now() - 3_600_000 + minutes * 60_000).toISOString()
  const OURS = `<acb.sent-1@acme.example>`
  const incoming = (n: number, minutes: number, over: Json = {}) => services.inbox.receive(co, 'sales', {
    channel: 'email', messageId: `<in-${n}@client.example>`, references: [], sourceRef: `mail:in-${n}`, threadRef: 'mail:t-1', occurredAt: at(minutes),
    subject: 'お見積りの件', from: CUSTOMER, to: [{ address: emailOf('sales') }], ...over,
  })
  let device = 0
  const run = async (recordId: string, step: string, work: () => void = () => {}) => {
    const claimed = await services.aiRuns.claim(me, { recordId, step, deviceId: `device-rws-${++device}`, conversationId: `conv-${device}` })
    if (!claimed.ok) return claimed.body.code ?? claimed.kind
    work()
    const done = services.aiRuns.finish(me, claimed.value.run.id, { generation: claimed.value.run.generation, outcome: 'done' })
    return done.ok ? `run ${done.value.run.state}` : done.body.code
  }

  // 1. A mail sent from ACB on the case, waiting for their answer.
  const sent = writer.create(co, {
    type: 'interaction', title: 'お見積りの件', personalOwner: 'sales', links: dealId ? { bundle: [dealId] } : {},
    fields: { occurred_at: at(0), channel: 'email', message_id: OURS, source_ref: 'mail:out-1', assignee: 'sales', needs_reply: false },
    actor: { id: 'sales', kind: 'human', source: null }, state: 'handled', quiet: true,
  })
  if (!sent.ok) throw new Error(JSON.stringify(sent))
  const request = services.inbox.awaitOwnMessage({
    companyId: co, userId: 'sales', interactionId: sent.record.id, channel: 'email', messageId: OURS, sourceRef: 'mail:out-1',
    occurredAt: at(0), waitUntil: '2099-01-05T09:00', title: 'お見積りの件', waitingOn: '田中さんからの返事', to: CUSTOMER.address, taskId: null,
  })
  note('sent')
  // 2. An automatic answer, then theirs, then the same one again.
  note('automatic answer', incoming(1, 1, { references: [OURS], automated: true }))
  note('their answer', incoming(2, 2, { references: [OURS] }))
  note('the same again', incoming(2, 2, { references: [OURS] }))
  // 3. The core AI takes it up, with its own step; then another answer comes.
  note('taken up', await run(request, 'follow-up'))
  note('a second answer', incoming(3, 3, { references: [OURS, '<in-2@client.example>'] }))
  // 4. A mail that answers nothing: the AI judges it.
  note('a new mail', incoming(4, 4, { threadRef: 'mail:t-2', subject: '別件' }))
  const fresh = turns().find((x: Json) => x.type === 'interaction')
  note('judged', await run(fresh.id, 'inbox-triage', () => {
    const judged = services.inbox.judge(me, { id: 'sales', kind: 'ai', source: 'claude-code', conversationId: 'conv', runId: null }, fresh.id, { expectedVersion: 1, outcome: 'reply', reason: '返事が要る' })
    if (!judged.ok) throw new Error(JSON.stringify(judged))
  }))
  // 5. The member answers it themselves: nothing of it is left to the AI.
  note('answered by hand', services.inbox.receive(co, 'sales', {
    channel: 'email', messageId: '<own-1@acme.example>', references: ['<in-4@client.example>'], sourceRef: 'mail:own-1', threadRef: 'mail:t-2', occurredAt: at(5),
    subject: 'Re: 別件', from: { address: emailOf('sales') }, to: [CUSTOMER], outgoing: true,
  }))
  const kinds = (db.prepare('SELECT subject_kind, step FROM ai_runs WHERE company_id = ? ORDER BY created_at, rowid').all(co) as Json[]).map(r => `${r.subject_kind}:${r.step}`)
  return { seen, kinds, requestState: stateOf(request) }
}

const CHECK = 'reply_request:checking'
const TOLD = ['sales:reply_arrived']
const EXPECTED = {
  seen: [
    { what: 'sent', turns: [], told: [] },
    { what: 'automatic answer', outcome: 'continued', turns: [], told: [] },
    { what: 'their answer', outcome: 'continued', turns: [CHECK], told: TOLD },
    { what: 'the same again', outcome: 'duplicate', turns: [CHECK], told: TOLD },
    { what: 'taken up', outcome: 'run done', turns: [CHECK], told: TOLD },
    { what: 'a second answer', outcome: 'continued', turns: [CHECK], told: TOLD },
    { what: 'a new mail', outcome: 'created', turns: ['interaction:received', CHECK], told: TOLD },
    { what: 'judged', outcome: 'run done', turns: [CHECK, 'reply_request:preparing'], told: TOLD },
    { what: 'answered by hand', outcome: 'continued', turns: [CHECK], told: [...TOLD, 'sales:request_done'] },
  ],
  kinds: ['record:follow-up', 'record:inbox-triage'],
  requestState: 'checking',
}

describe('an answer to a mail, in a company where no step starts from it', () => {
  it('no plugin at all', async () => {
    expect(await story('rws-none', null)).toEqual(EXPECTED)
  })

  it('a plugin with steps of its own on the case: the same, and its step is where it was', async () => {
    const co = 'rws-steps'
    const me = { companyId: co, userId: 'sales', role: 'member' }
    const deal = services.recordEngine.create(me, { kind: 'human' }, { type: 'deal', title: '見本商事', fields: { assignee: 'sales' } })
    expect(deal.ok, JSON.stringify(deal)).toBe(true)
    const step = () => services.pluginSteps.stepsOn(me, deal.value.record.id)
    const before = step()
    expect(before.ok && before.value.steps.map((s: Json) => s.step)).toEqual(['work'])
    expect(await story(co, deal.value.record.id)).toEqual(EXPECTED)
    expect(step()).toEqual(before)
    expect(db.prepare('SELECT COUNT(*) AS n FROM step_arrivals').get()).toEqual({ n: 0 })
  })
})
