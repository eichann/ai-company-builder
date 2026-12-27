/**
 * A screen's action or approval request that carries a 業務の関数's answer waits for it to be computed again: a role
 * changed during that wait stops it before the write, so nothing is written or asked for with the role of before.
 */
import { describe, expect, it } from 'vitest'
import type { Member } from '../../src/services/access'
import { createRecordsTools, type RecordsGrant, type RecordsToolsDeps } from '../../src/services/operations/records-tools'

const RECORD = 'deal-000001'

function world() {
  const state = { role: 'admin' }
  const wrote: Array<{ op: string; role: string }> = []
  const asMember = (): Member => ({ companyId: 'co', userId: 'u-me', role: state.role }) as Member
  const deps = {
    listedNow: () => true,
    memberNow: () => asMember(),
    records: {
      get: (_m: Member, id: string) => (id === RECORD
        ? { ok: true, value: { record: { id, type: 'deal', title: 't', state: 'open', version: 1, fields: {} }, links: [] } }
        : { ok: false, kind: 'not-found', body: { error: 'ない', code: 'RECORD_NOT_FOUND' } }),
      typeOf: () => null,
    },
    // The function's run is the wait: the role changes while it runs (as an owner's change from the admin console would).
    compute: { run: async () => { state.role = 'member'; return { ok: true, text: '{"ok":true}' } } },
    line: { enter: async () => ({ holds: () => true, giveBack: () => {} }) },
    confirmations: { keep: () => {} },
    now: () => '2026-12-22T00:00:00.000Z',
    act: async (m: Member) => { wrote.push({ op: 'act', role: m.role }); return { ok: true, value: { record: { id: RECORD, type: 'deal', fields: {} }, entry: null } } },
    requestApproval: async (m: Member) => { wrote.push({ op: 'request', role: m.role }); return { ok: true, value: { outcome: 'approval-requested', approval: { id: 'ap1' }, existing: false } } },
    approvalCard: async () => ({ ok: true, value: { approval: { id: 'ap1' } } }),
  } as unknown as RecordsToolsDeps
  const plugin = {
    id: 'p', version: '1.0.0', fingerprint: 'f',
    manifest: {
      role: 'business', roles: {}, types: ['deal'],
      uses: { operations: { svc_update: { via: ['screen', 'plugin'] } } },
      compute: { pick: { label: '選ぶ', input: {}, reads: [], output: { ok: { kind: 'boolean' } }, rule: { kind: 'function', file: 'f.js' } } },
    },
    functions: { 'f.js': 'function compute() { return { ok: true } }' },
    types: new Set(['deal']), fields: new Map([['deal', null]]), creates: new Map(), narrowed: false,
  } as unknown as RecordsGrant
  const tools = createRecordsTools(deps, { asked: asMember(), who: { kind: 'human' }, member: asMember(), plugin, memberAgain: asMember, grantedAgain: async () => plugin })
  return { tools, wrote, deps, plugin }
}

const COMPUTED = { name: 'pick', answer: { ok: true } }

describe('業務の関数の答えを待つ間に役割が変わったら、操作も承認のお願いもしない', () => {
  it('操作（records.act）', async () => {
    const { tools, wrote } = world()
    const r = await tools.records!['declared-action'].act(RECORD, 'admin_only', { expectedVersion: 1, computed: COMPUTED } as never)
    expect(r).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(wrote).toEqual([])
  })

  it('承認のお願い（approvals.request）', async () => {
    const { tools, wrote } = world()
    const r = await tools.records!['approval-request'].request(RECORD, 'svc_update', {}, COMPUTED)
    expect(r).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(wrote).toEqual([])
  })
})

it('AI の回が読める記録の絞りは、関数が読む前も、待った後の読み直しでも残る', async () => {
  const { deps, plugin } = world()
  const near = new Set([RECORD])
  const kept: Member = { companyId: 'co', userId: 'u-me', role: 'member', recordsWithin: near }
  const readWith: Array<Member['recordsWithin']> = []
  const records = { ...deps.records, all: (m: Member) => { readWith.push(m.recordsWithin); return { ok: true, value: { records: [], complete: true } } } }
  const reading = { ...plugin, manifest: { ...plugin.manifest, compute: { pick: { ...plugin.manifest.compute?.pick, reads: ['deal'] } } } } as unknown as RecordsGrant
  const tools = createRecordsTools({ ...deps, records } as unknown as RecordsToolsDeps,
    { asked: kept, who: { kind: 'ai', unattended: true }, member: kept, plugin: reading, memberAgain: () => kept, grantedAgain: async () => reading })
  expect(await tools.compute.compute.run({ name: 'pick', input: {} })).toMatchObject({ ok: true })
  expect(readWith.length).toBeGreaterThanOrEqual(2)
  expect(readWith.every(w => w === near)).toBe(true)
})
