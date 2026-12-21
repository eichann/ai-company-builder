/**
 * What the server guards for a business plugin and what it does not (README 「サーバーが守ること・守らないこと」), each
 * line tried on the core's real server with the sample that has a person's OK in it. A line and its attempt share an
 * id, and the README's word (守る / 守らない) must be what the attempt showed: the change that makes the server guard
 * one of these fails here until it changes the README too.
 */
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { companyFileProblems, coreTypeOf } from '../../shared/core/core-type-extension'
import { CORE_TYPE_FILES, checkTypeFile } from '../../shared/core/core-types'
import type { Answer } from '../src/real/api'
import { readCases, runCases } from '../src/real/run-cases'
import { startRealWorld, type RealWorld } from '../src/real/world'

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SAMPLE = join(KIT, 'sample-approval')
const LINES = new Map([...readFileSync(join(KIT, 'README.md'), 'utf8').matchAll(/^\| ([a-z-]+) \| (守る|守らない) \|/gm)].map(m => [m[1], m[2]]))

let w: RealWorld
let work: string
before(async () => {
  work = mkdtempSync(join(tmpdir(), 'acb-guards-'))
  cpSync(SAMPLE, work, { recursive: true })
  // One action more, which the sample does not want: `approval: prior` on a type's own action.
  const type = join(work, 'sample-buying@0.1.0', 'types', 'purchase.md')
  writeFileSync(type, readFileSync(type, 'utf8').replace('  mark_ordered:', '  prior_order: { label: 承認つきで注文する, from: [ready], to: ordered, who: [assignee], approval: prior }\n  mark_ordered:'))
  // And a rule, which the sample does not need.
  writeFileSync(type, readFileSync(type, 'utf8').replace('actions:\n', 'rules:\n  big_needs_due: { when: { amount: { gte: 1000000 } }, need: { due: { filled: true } }, say: 100万円からは、いつまでにを入れてください }\nactions:\n'))
  w = await startRealWorld({ pluginDir: join(work, 'sample-buying@0.1.0'), fixturePath: join(work, 'sample-buying.sample.json') })
}, { timeout: 180_000 })
after(async () => { await w?.close(); if (work) rmSync(work, { recursive: true, force: true }) })

const api = () => `/api/companies/${w.companyId}`
const item = (id: string) => `${api()}/records/item/${w.recordIds[id] ?? id}`
const read = async (who: string, id: string) => (await w.as(who)('GET', item(id))).data.record
const act = async (who: string, id: string, action: string, args?: object, version?: number, note?: string): Promise<Answer> =>
  w.as(who)('POST', `${item(id)}/actions/${action}`, { expectedVersion: version ?? (await read('kit-owner', id)).version, ...(args ? { args } : {}), ...(note ? { note } : {}) })
const screen = (who: string, op: string, args: object) => w.as(who)('POST', `${api()}/plugin-bridge`, { pluginId: w.pluginId, version: '0.1.0', op, args })
const code = (a: Answer) => `${a.status} ${a.body?.code ?? ''}`.trim()
const done = (a: Answer) => { assert.ok(a.status < 300, JSON.stringify(a.body)); return a }
const turns = async (who: string): Promise<string[]> => (await w.as(who)('GET', `${api()}/me/plugin-step-turns`)).data.turns.map((t: { recordId: string }) => t.recordId)
const myTurn = async (who: string) => JSON.stringify((await w.as(who)('GET', `${api()}/records/my-turn`)).data)

/** Each line's attempt: refused as said (守る), or it went through (守らない). It starts from the sample's start. */
const ATTEMPTS: Record<string, () => Promise<'守る' | '守らない'>> = {
  'role-action': async () => {
    assert.equal(code(await act('u-sakai', 'purchase-000003', 'approve', { approved_amount: 92000 })), '403 NOT_ALLOWED')
    done(await act('u-hara', 'purchase-000003', 'approve', { approved_amount: 92000 }))
    return '守る'
  },
  'who-unless': async () => {
    assert.equal(code(await act('u-sakai', 'purchase-000001', 'proceed')), '403 NOT_ALLOWED')
    done(await act('u-sakai', 'purchase-000002', 'proceed'))
    return '守る'
  },
  'state-order': async () => {
    assert.equal(code(await act('u-sakai', 'purchase-000002', 'mark_ordered')), '409 ACTION_NOT_ALLOWED_IN_STATE')
    return '守る'
  },
  'stale-version': async () => {
    const seen = (await read('u-sakai', 'purchase-000002')).version
    done(await act('u-sakai', 'purchase-000002', 'set_amount', { amount: 5000, level: 'standard' }))
    assert.equal(code(await act('u-sakai', 'purchase-000002', 'proceed', undefined, seen)), '409 VERSION_CONFLICT')
    return '守る'
  },
  'outside-audience': async () => {
    assert.equal((await w.as('u-noda')('GET', item('purchase-000001'))).status, 404)
    assert.equal((await w.as('u-noda')('POST', `${api()}/records/query`, { type: 'purchase' })).data.total, 0)
    return '守る'
  },
  'ai-presses-only-ai-actions': async () => {
    const t = done(await w.as('u-hara')('POST', `${api()}/me/record-tokens`, { conversationId: 'guards', agent: 'claude-code', scope: 'act', memberTurn: true })).data.token
    const version = (await read('u-hara', 'purchase-000003')).version
    const r = await w.as('u-hara')('POST', `/api/records-ai/item/${w.recordIds['purchase-000003']}/actions/approve`, { expectedVersion: version, args: { approved_amount: 92000 } }, { cookie: '', authorization: `Bearer ${t}` })
    assert.equal(r.status, 403, JSON.stringify(r.body))
    assert.equal((await act('u-sakai', 'purchase-000004', 'save_text', { order_text: '人が AI の操作を押す' })).status, 403)
    return '守る'
  },
  'screen-create-fields': async () => {
    const r = await screen('u-sakai', 'records.create', { type: 'purchase', title: '勝手な OK', requestId: 'guards-0001', fields: { amount: 90000, approved_amount: 90000 } })
    assert.equal(code(r), '403 PLUGIN_BRIDGE_REFUSED')
    return '守る'
  },
  'computed-answer': async () => {
    const r = await screen('u-sakai', 'records.create', { type: 'purchase', title: '机', requestId: 'guards-0002', fields: { amount: 90000, level: 'standard' }, computed: { name: 'amount_check', input: { amount: 90000 }, answer: { level: 'standard', limit: 30000 } } })
    assert.equal(code(r), '409 COMPUTE_CHANGED')
    return '守る'
  },
  'on-create-refuse': async () => {
    const r = await w.as('u-sakai')('POST', `${api()}/records/item`, { type: 'purchase', title: '机', fields: { assignee: w.userIds['u-sakai'], amount: 90000, level: 'over', approved_amount: 90000 } })
    assert.equal(code(r), '400 FIELD_NOT_ON_CREATE')
    return '守る'
  },
  // The rule itself (the push checker and the index both ask it): a test company has no company folder to push from.
  'core-type-additions': async () => {
    const problems = (part: string, line: string, states = '') => {
      const r = checkTypeFile('task', CORE_TYPE_FILES.task.replace(`\n${part}:\n`, `\n${part}:\n${line}\n`).replace('\nstates: [', `\nstates: [${states}`))
      assert.ok(r.ok, JSON.stringify(r))
      return companyFileProblems(coreTypeOf('task')!, null, r.definition).length
    }
    const field = '  x_shelf: { label: 棚, kind: text, source: server }'
    assert.equal(problems('fields', field), 0)
    assert.equal(problems('links', '  x_store: { label: 店, target: store, cardinality: one }'), 0)
    assert.equal(problems('fields', field.replace('x_shelf', 'shelf')), 1)
    assert.equal(problems('fields', field, 'x_hold, '), 1)
    assert.equal(problems('actions', '  x_take: { label: 取る, who: [anyone], args: { assignee: person } }'), 1)
    return '守る'
  },
  'type-rules': async () => {
    assert.equal(code(await act('u-sakai', 'purchase-000002', 'set_amount', { amount: 1000000, level: 'over' })), '409 RULE_NOT_MET')
    const make = (due: object) => w.as('u-sakai')('POST', `${api()}/records/item`, { type: 'purchase', title: '机', fields: { assignee: w.userIds['u-sakai'], amount: 1000000, level: 'over', ...due } })
    const r = await make({})
    assert.equal(code(r), '409 RULE_NOT_MET')
    assert.deepEqual(r.body.unmet[0].missing.map((m: { field: string; here: boolean }) => [m.field, m.here]), [['due', true]])
    done(await make({ due: '2026-12-25' }))
    return '守る'
  },
  'create-any-field': async () => {
    // Only the AI's action writes 注文の文, and it carries no mark.
    const r = done(await w.as('u-sakai')('POST', `${api()}/records/item`, { type: 'purchase', title: '机', fields: { assignee: w.userIds['u-sakai'], amount: 90000, level: 'over', order_text: '作る人が入れた文' } }))
    assert.equal((await read('u-sakai', r.data.record.id)).fields.order_text, '作る人が入れた文')
    return '守らない'
  },
  'field-follows-answer': async () => {
    // The answer sent along is right; the field written beside it is not what it says.
    const r = await screen('u-sakai', 'records.create', { type: 'purchase', title: '机', requestId: 'guards-0003', fields: { assignee: w.userIds['u-sakai'], amount: 90000, level: 'standard' }, computed: { name: 'amount_check', input: { amount: 90000 }, answer: { level: 'over', limit: 30000 } } })
    done(r)
    return '守らない'
  },
  'compute-is-asked': async () => {
    // No answer sent along at all: the high amount is called 「要らない」 and goes on with no OK.
    done(await act('u-sakai', 'purchase-000001', 'set_amount', { amount: 58000, level: 'standard' }))
    assert.equal(done(await act('u-sakai', 'purchase-000001', 'proceed')).data.record.state, 'writing')
    return '守らない'
  },
  'audience-hides-from-admins': async () => {
    for (const who of ['u-kanri', 'kit-owner']) assert.equal((await w.as(who)('GET', item('purchase-000001'))).status, 200, who)
    return '守らない'
  },
  'role-holders-are-told': async () => {
    // Both hold the role; only the one named in the record's field is handed the turn.
    const id = w.recordIds['purchase-000003']
    assert.ok((await myTurn('u-hara')).includes(id))
    assert.ok(!(await myTurn('u-mori')).includes(id))
    return '守らない'
  },
  'approval-prior': async () => {
    done(await act('u-sakai', 'purchase-000004', 'write_myself'))
    assert.equal(done(await act('u-sakai', 'purchase-000004', 'prior_order')).data.record.state, 'ordered')
    return '守らない'
  },
  'ai-step-for-the-desk': async () => {
    const id = w.recordIds['purchase-000004']
    assert.deepEqual([await turns('u-sakai'), await turns('u-hara'), await turns('kit-owner')], [[id], [], []])
    return '守らない'
  },
}

test('README の表と、ここで試す物は同じ', () => {
  assert.deepEqual([...LINES.keys()].sort(), Object.keys(ATTEMPTS).sort())
})

// One world: a reset before each would take minutes in all, so each attempt keeps to a record or a reading of its own order.
test('README の「守る・守らない」は、本物のサーバーで試した結果と同じ', { timeout: 300_000 }, async t => {
  let first = true
  for (const [id, attempt] of Object.entries(ATTEMPTS)) {
    if (!first) await w.reset()
    first = false
    await t.test(id, async () => { assert.equal(await attempt(), LINES.get(id)) })
  }
  assert.deepEqual(w.refusedOutside(), [])
})

test('見本の受け入れのケースが、本物のサーバーで通る', { timeout: 180_000 }, async () => {
  await w.reset()
  const cases = readCases(join(SAMPLE, 'acceptance')).map(r => {
    if (!r.parsed.ok) throw new Error(`${r.file}: ${r.parsed.problems.join(' / ')}`)
    return r.parsed.value
  })
  assert.equal(cases.length, 3)
  const results = await runCases(w, cases, '0.1.0')
  assert.deepEqual(results.filter(r => !r.pass).map(r => `${r.case.file} 手順 ${r.failure?.step}: ${JSON.stringify(r.failure)}`), [])
})
