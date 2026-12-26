/**
 * 「確かめて1回押す」 (shared/core/prepared-press.ts, services/prepared-press.ts; the owner's 12/23 rules 1–6): what an
 * AI run prepared is sent by its person's one press, slot by slot in the order its step's `sends:` declares.
 *
 * The approvals and the mail are stand-ins here: what is under test is the press's own decisions (what it calls, in
 * which order, with which claim, and what it answers), not approve's or send's (their own tests). Each crash point is a
 * claim left by a press that died, then pressed again.
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { pressOutcome, PRESSED_REASON, slotGate } from '../../../shared/core/prepared-press'
import { changedLines } from '../../../shared/core/run-correction'
import { sendsOneMail, type PluginStepSend } from '../../../shared/core/plugin-declaration'
import { validatePluginPackage } from '../../../shared/core/plugins'
import { createPreparedPress, createRunCorrections, requestLines, PREPARED_UNREADABLE, PRESS_IN_PROGRESS, PRESS_LEASE_MS, type PressApprovals, type PressMail, type PressRecords } from '../../src/services/prepared-press'
import type { AiRunOperationRow, AiRunPress } from '../../src/ports/ai-runs'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { Member } from '../../src/services/access'
import type { ApprovalView } from '../../../shared/types/approvals'
import type { PluginOperationRow } from '../../src/ports/plugins'
import type { OutboundMailView } from '../../../shared/types/outbound-mail'
import type { AiRunView } from '../../../shared/types/ai-runs'
import { ok, refuse, type Refusal } from '../../src/services/outcome'
import { notSentVault } from '../../src/services/plugins/plugin-operation-common'
import { NOT_SENT_VAULT_TEXT } from '../../../shared/core/vault-words'

const MAIL: PluginStepSend = { slot: 'thanks', kind: 'mail', optional: false }
const AMOUNT: PluginStepSend = { slot: 'amount', kind: 'operation', operation: 'update_deal', optional: false }
const NOTE: PluginStepSend = { slot: 'note', kind: 'operation', operation: 'add_note', optional: false }

describe('a slot goes only when what it rests on went (slotGate)', () => {
  it('not sent, unknown or held before it holds it; an empty optional slot is passed over', () => {
    const slots = [AMOUNT, NOTE]
    expect(slotGate(slots, 1, ['not-sent'])).toBe('hold')
    expect(slotGate(slots, 1, ['unknown'])).toBe('hold')
    expect(slotGate(slots, 1, ['held'])).toBe('hold')
    expect(slotGate(slots, 1, ['absent'])).toBe('go')
    expect(slotGate(slots, 1, ['sent'])).toBe('go')
  })

  it('an OK someone else still gives makes what follows wait, a mail that names nothing it rests on too; rests_on: [] goes', () => {
    expect(slotGate([AMOUNT, NOTE], 1, ['waiting'])).toBe('wait')
    // A quote attached to the mail never leaves before the OK on its amount.
    expect(slotGate([AMOUNT, MAIL], 1, ['waiting'])).toBe('wait')
    // Said so, a mail that rests on nothing goes whatever came before.
    expect(slotGate([AMOUNT, { ...MAIL, restsOn: [] }], 1, ['waiting'])).toBe('go')
    expect(slotGate([AMOUNT, { ...MAIL, restsOn: [] }], 1, ['not-sent'])).toBe('go')
    // Written, rests_on is kept for a mail too.
    expect(slotGate([AMOUNT, { ...MAIL, restsOn: ['amount'] }], 1, ['waiting'])).toBe('wait')
    // Named, only those: a slot that does not rest on the waiting one goes.
    expect(slotGate([AMOUNT, MAIL, { ...NOTE, restsOn: ['thanks'] }], 2, ['waiting', 'sent'])).toBe('go')
  })

  it('the press in one word: stopped when a slot did not go, waiting when one waits, else done', () => {
    expect(pressOutcome(['sent', 'held'])).toBe('stopped')
    expect(pressOutcome(['sent', 'unknown'])).toBe('stopped')
    expect(pressOutcome(['sent', 'waiting'])).toBe('waiting')
    // One that waits never hides one that did not go.
    expect(pressOutcome(['waiting', 'not-sent'])).toBe('stopped')
    expect(pressOutcome(['sent', 'absent'])).toBe('done')
    // Settled is only ever read of what was surely not sent.
    expect(pressOutcome(['not-sent', 'sent'], [true, false])).toBe('done')
    expect(pressOutcome(['unknown'], [true])).toBe('stopped')
    expect(pressOutcome(['held'], [true])).toBe('stopped')
  })
})

describe('a step\'s sends: (the order is the declaration\'s)', () => {
  const DIR = join(__dirname, '../fixtures/plugins/sample-flow')
  const FLOW = {
    manifest: readFileSync(join(DIR, 'plugin.yaml'), 'utf8'),
    types: Object.fromEntries(readdirSync(join(DIR, 'types')).map(f => [f.replace(/\.md$/, ''), readFileSync(join(DIR, 'types', f), 'utf8')])),
    steps: Object.fromEntries(readdirSync(join(DIR, 'steps')).map(f => [`steps/${f}`, readFileSync(join(DIR, 'steps', f), 'utf8')])),
    mapping: null, ui: ['ui/deal.html', 'ui/index.html'],
  }
  const withSends = (sends: string, tools = '[records, approvals, outbound_draft]') => validatePluginPackage({
    ...FLOW,
    manifest: FLOW.manifest.replace('    tools: [records, approvals, outbound_draft]\n    connector_roles: [meeting.read, mail.send]\n',
      `    tools: ${tools}\n    connector_roles: [meeting.read, mail.send]\n    sends:\n${sends}`),
  })
  const errorsOf = (r: ReturnType<typeof withSends>) => (r.ok ? '' : r.errors.join('\n'))

  it('a step sends one mail only when its sends: name exactly one (then its run\'s drafts are that one mail)', () => {
    expect(sendsOneMail([AMOUNT, MAIL])).toBe(true)
    expect(sendsOneMail([MAIL, { ...MAIL, slot: 'proposal' }])).toBe(false)
    expect(sendsOneMail([AMOUNT])).toBe(false)
    expect(sendsOneMail(undefined)).toBe(false)
  })

  it('reads the slots in order', () => {
    const r = withSends('      - { slot: thanks, kind: mail }\n      - { slot: amount, kind: operation, operation: update_deal, rests_on: [thanks], optional: true }\n')
    expect(errorsOf(r)).toBe('')
    expect(r.ok && r.value.manifest.steps.read_minutes.sends).toEqual([
      { slot: 'thanks', kind: 'mail', optional: false },
      { slot: 'amount', kind: 'operation', operation: 'update_deal', optional: true, restsOn: ['thanks'] },
    ])
  })

  it('rests_on: [] is kept as resting on nothing, never read as not written (which rests on every earlier slot)', () => {
    const r = withSends('      - { slot: amount, kind: operation, operation: update_deal }\n      - { slot: thanks, kind: mail, rests_on: [] }\n')
    expect(errorsOf(r)).toBe('')
    expect(r.ok && r.value.manifest.steps.read_minutes.sends?.[1]).toEqual({ slot: 'thanks', kind: 'mail', optional: false, restsOn: [] })
  })

  it('refuses what would leave the order or the slot to a guess', () => {
    expect(errorsOf(withSends('      - { slot: amount, kind: operation, operation: update_deal, rests_on: [thanks] }\n      - { slot: thanks, kind: mail }\n')))
      .toMatch(/rests_on「thanks」は、この slot より前にありません/)
    expect(errorsOf(withSends('      - { slot: a, kind: mail }\n      - { slot: b, kind: mail }\n'))).toMatch(/mail は1つまで/)
    expect(errorsOf(withSends('      - { slot: a, kind: operation, operation: no_such }\n'))).toMatch(/操作「no_such」はこのプラグインにありません/)
    expect(errorsOf(withSends('      - { slot: a, kind: operation, operation: update_deal }\n', '[records, outbound_draft]'))).toMatch(/tools に approvals/)
    expect(errorsOf(withSends('      - { slot: a, kind: action }\n'))).toMatch(/kind は mail か operation/)
  })
})

const member = { companyId: 'c1', userId: 'u1', role: 'member' } as Member
const decidedByMe = { at: 'x', by: 'u1', onBehalfOf: null, note: null, resultOperationId: 'op' }
const approval = (id: string, over: Partial<ApprovalView> = {}): ApprovalView =>
  ({ id, state: 'pending', hash: `sha256:${id}`, viewerMayApprove: true, outcome: null, pluginId: 'p', operation: 'update_deal', ...over }) as ApprovalView
const draft = (id: string, over: Partial<OutboundMailView> = {}): OutboundMailView => ({ id, state: 'draft', hash: `sha256:${id}`, subject: 'お礼', body: '本文', ...over }) as OutboundMailView
const op = (o: Partial<AiRunOperationRow> & Pick<AiRunOperationRow, 'key' | 'kind'>): AiRunOperationRow => ({
  runId: 'run-1', fingerprint: 'f', state: 'done', generation: 1, refKind: null, refId: null, status: 200, reconciledBy: null,
  createdAt: '2026-12-23T00:00:00Z', updatedAt: '2026-12-23T00:00:00Z', ...o,
} as AiRunOperationRow)

/** A run that made `approvals` and `drafts` (in that order: the AI's order, never the press's), its step declaring `sends`. */
function world(o: {
  sends: PluginStepSend[]; approvals: ApprovalView[]; drafts: OutboundMailView[]; unreadable?: string[]; runState?: string
  /** The member's runs closed lately, newest closed first (`closedOnRecordsSince`). */
  closed?: Array<{ id: string; userId: string; step: string; subject: { kind: 'record'; id: string } }>
  /** Requests the member reads that no run here made. */
  elsewhere?: ApprovalView[]
  /** The record's runs, oldest first (`runsOf`). */
  runsOf?: Array<{ id: string; userId: string; step: string }>
  /** The plugin operations a decided request's outcome names (`resultOperationId` → its state). */
  pluginOps?: Record<string, string>
  approve?: (id: string) => ReturnType<PressApprovals['approve']>
  send?: (id: string) => ReturnType<PressMail['send']>
  /** The writes started on the deal, newest first, and what the deal holds now. */
  writes?: Array<Partial<PluginOperationRow> & { fields: string }>
  dealNow?: Record<string, unknown>
  /** Why a mail may not go with its files now, by its id. */
  fileRefusals?: Record<string, Refusal>
  /** The run's record's meetings (`at`: when held) and the 案 of each; absent: the press is given no records. */
  meetings?: Array<{ id: string; at: string; unreadable?: boolean }>
  proposals?: Array<{ id: string; meeting: string; state?: string; version?: number; title?: string; may?: boolean; type?: string }>
  /** 案 someone else adds in the moment between this press reading them and adding them. */
  addedMeanwhile?: string[]
  /** The run is a correction (「直す」) begun then, of a run of 2026-12-20. */
  correctionBegan?: string
}) {
  const calls: string[] = []
  const mailBodies: unknown[] = []
  const seenByApprove: { id: string; hash: string; showsOkReasons: boolean }[] = []
  const approvals = new Map([...o.approvals, ...(o.elsewhere ?? [])].map(a => [a.id, a]))
  const drafts = new Map(o.drafts.map(d => [d.id, d]))
  const ops = [
    ...o.approvals.map((a, i) => op({ key: `a${i}`, kind: 'plugin-operation', refKind: 'approval', refId: a.id })),
    ...o.drafts.map((d, i) => op({ key: `m${i}`, kind: 'mail-draft', refKind: 'outbound', refId: d.id })),
  ]
  let press: AiRunPress | null = null
  let clock = Date.parse('2026-12-23T10:00:00Z')
  const aiRuns = {
    operations: () => ops,
    runsOf: () => o.runsOf ?? [],
    closedOnRecordsSince: () => o.closed ?? [],
    openOf: () => (o.closed ?? []).map(run => ({ ...run, state: 'running', claimExpiresAt: '2026-12-23T10:05:00.000Z', createdAt: '2026-12-23T09:59:00.000Z' })),
    newestRunsOf: () => [...(o.runsOf ?? [])].reverse(),
    byId: (id: string) => ({ ...(o.correctionBegan && id === 'run-1' ? { revises: 'run-0' } : {}), id, userId: o.runsOf?.find(r => r.id === id)?.userId ?? 'u1', step: 'p__after_meeting', state: o.runState ?? 'done', updatedAt: '2026-12-20T09:00:00.000Z', createdAt: (id === 'run-1' && o.correctionBegan) || '2026-12-20T08:00:00.000Z', subject: { kind: 'record', id: 'deal-abc123' } }),
    runsThatMade: (_kind: string, id: string) => (ops.some(x => x.refId === id) ? ['run-1'] : []),
    press: () => press,
    correctionOf: () => null,
    correctionLeft: () => null,
    claimPress: (_r: string, p: { hash: string; claim: string; by: string; at: string; leaseUntil: string }, nowIso: string) => {
      calls.push('claim')
      if (press && press.state === 'pressing' && press.leaseUntil >= nowIso) return false
      press = { state: 'pressing', ...p }
      return true
    },
    finishPress: (_r: string, claim: string, state: AiRunPress['state']) => {
      if (!press || press.state !== 'pressing' || press.claim !== claim) return false
      press = { ...press, state }
      return true
    },
  }
  const plugins = { operation: (id: string) => (o.pluginOps?.[id] ? { id, state: o.pluginOps[id] } : null),
    operationsOn: (_p: string, _r: string, limit: number) => (o.writes ?? []).slice(0, limit),
    startedOperationOf: (id: string) => (o.writes ?? []).find(w => w.approvalId === id && w.state !== 'failed') ?? null }
  // The 案: each its state and version, moved only by `adopt` below (a proposed one at its version → todo).
  const props = new Map((o.proposals ?? []).map((p, i) => [p.id, { type: 'task', state: 'proposed', version: 1, title: `案${i}`, may: true, ...p }]))
  const meetings = new Map((o.meetings ?? []).map(m => [m.id, m]))
  const adopts: string[] = []
  const records = {
    // A record's ledger (the set's run reads who made each item).
    ledger: () => [{ runId: 'run-1' }],
    writtenByRun: () => [],
    linksTo: (ids: string[]) => ids.flatMap(id => id === 'deal-abc123'
      ? [...meetings.keys()].map(m => ({ sourceId: m, name: 'bundle', targetId: id }))
      : [...props.values()].filter(p => p.meeting === id).map(p => ({ sourceId: p.id, name: 'meeting', targetId: id }))),
    byIds: (ids: string[]) => ids.flatMap(id => meetings.has(id) ? [{ id, type: 'meeting', removedAt: null, createdAt: 'x' }]
      : props.has(id) ? [{ id, type: props.get(id)!.type, title: props.get(id)!.title, removedAt: null, createdAt: `2026-12-20T07:00:0${[...props.keys()].indexOf(id)}Z` }] : []),
    states: (ids: string[]) => ids.flatMap(id => id === 'deal-abc123' && o.dealNow ? [{ recordId: id, state: 'open', version: 1, fields: JSON.stringify(o.dealNow) }] : meetings.has(id) ? [{ recordId: id, state: 'read', version: 1, fields: JSON.stringify({ meeting_at: meetings.get(id)!.at }) }]
      : props.has(id) ? [{ recordId: id, state: props.get(id)!.state, version: props.get(id)!.version, fields: JSON.stringify({ assignee: 'u1', due: '2027-01-08' }) }] : []),
  }
  const companyData = { forCompany: () => ({ aiRuns, plugins, records }) } as unknown as CompanyDataSource
  const pressRecords: PressRecords = {
    whoMay: (_m, id, actions) => {
      if (meetings.has(id)) return meetings.get(id)!.unreadable ? null : { may: {} }
      const p = props.get(id)
      return p ? { may: Object.fromEntries(actions.map(a => [a, a === 'adopt' && p.may && p.state === 'proposed'])) } : null
    },
    act: async (_m, _actor, id, action, body) => {
      adopts.push(`${action}:${id}`)
      const p = props.get(id)!
      if (o.addedMeanwhile?.includes(id)) { p.state = 'todo'; p.version++ }
      if (p.state !== 'proposed' || (body as { expectedVersion: number }).expectedVersion !== p.version) return refuse('conflict', 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', { code: 'VERSION_CONFLICT' })
      p.state = 'todo'; p.version++
      return ok({})
    },
  }
  /** The requests whose card (`get`) was read. */
  const cards: string[] = []
  const presses: PressApprovals = {
    async get(_m, id) {
      cards.push(id)
      const a = approvals.get(id)
      return a && !o.unreadable?.includes(id) ? ok({ approval: a }) : refuse('not-found', 'ありません')
    },
    glance(_m, id) {
      const a = approvals.get(id)
      return a && !o.unreadable?.includes(id) ? a : null
    },
    async approve(_m, id, body, route) {
      calls.push(`approve:${id}:${(body as { reason: string }).reason}`)
      seenByApprove.push({ id, hash: (body as { hash: string }).hash, showsOkReasons: route?.showsOkReasons === true })
      if (o.approve) return o.approve(id)
      const a = { ...approvals.get(id)!, state: 'approved' as const, outcome: decidedByMe }
      approvals.set(id, a)
      return ok({ approval: a })
    },
  }
  const filesAsked: string[] = []
  const mail: PressMail = {
    lines: () => [],
    filesRefusal: async (_m, id) => { filesAsked.push(id); return o.fileRefusals?.[id] ?? null },
    get: (_m, id) => {
      const d = drafts.get(id as string)
      return d && !o.unreadable?.includes(id as string) ? ok({ draft: d }) : refuse('not-found', 'ありません')
    },
    async send(_m, id, body) {
      calls.push(`send:${id as string}`)
      mailBodies.push(body)
      if (o.send) return o.send(id as string)
      const d = { ...drafts.get(id as string)!, state: 'sent' as const }
      drafts.set(id as string, d)
      return ok({ outcome: 'sent' as const, draft: d })
    },
  }
  let claims = 0
  const service = createPreparedPress({
    companyData, approvals: presses, mail, corrections: createRunCorrections({ companyData, reads: () => true, nowMs: () => clock }), now: () => new Date(clock), newClaim: () => `claim-${++claims}`,
    runs: { claimCorrection: async () => { throw new Error('not here') }, get: (_m, runId) => runId === 'run-1' ? ok({ run: { id: 'run-1' } as AiRunView }) : refuse('not-found', '実行の記録が見つかりません', { code: 'RUN_NOT_FOUND' }) },
    plugin: async () => ({ version: '1.0.0', fingerprint: 'fp', sends: step => (step === 'after_meeting' ? o.sends : undefined) }),
    ...(o.meetings ? { records: pressRecords } : {}),
  })
  /** What the person saw: the set's hash and each slot's, as the app sends them back with the press. */
  const hash = async () => { const v = await service.view(member, 'run-1'); if (!v.ok) throw new Error(JSON.stringify(v)); return { hash: v.value.prepared.hash, slots: v.value.prepared.slots.map(x => ({ slot: x.slot, hash: x.hash })) } }
  return {
    service, calls, filesAsked, cards, hash, approvals, drafts, seenByApprove, adopts, props,
    /** What each mail's own send was given. */
    mailBodies,
    pressNow: async (more: Record<string, unknown> = {}) => service.press(member, 'run-1', { ...await hash(), ...more }),
    /** A crash: a press took the claim and the process died (its finally never ran). */
    leftClaim: () => { press = { state: 'pressing', hash: 'h', claim: 'claim-dead', by: 'u1', at: new Date(clock).toISOString(), leaseUntil: new Date(clock + PRESS_LEASE_MS).toISOString() } },
    advance: (ms: number) => { clock += ms },
    pressState: () => press?.state ?? null,
  }
}

describe('the press sends the slots in the declared order, as the presser, through the existing approve and send', () => {
  it('the mail first when it is declared first, though the AI made the request first', async () => {
    const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')] })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(w.calls).toEqual(['claim', 'send:mail-1', `approve:apr-1:${PRESSED_REASON}`])
    expect(w.pressState()).toBe('pressed')
  })

  it('a slot not declared, or one filled twice, makes the set incomplete: nothing is pressed', async () => {
    const w = world({ sends: [MAIL], approvals: [approval('apr-1')], drafts: [draft('mail-1')] })
    const v = await w.service.view(member, 'run-1')
    expect(v.ok && v.value.prepared.readiness).toBe('incomplete')
    const r = await w.service.press(member, 'run-1', { hash: v.ok ? v.value.prepared.hash : '', slots: [] })
    expect(r).toMatchObject({ ok: false, body: { code: 'PREPARE_INCOMPLETE' } })
    expect(w.calls).toEqual([])
  })

  it('anything changed after it was shown starts nothing and takes no claim', async () => {
    const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')] })
    const shown = await w.hash()
    w.drafts.set('mail-1', draft('mail-1', { hash: 'sha256:edited' }))
    const r = await w.service.press(member, 'run-1', shown)
    expect(r.ok && r.value.press.outcome).toBe('changed')
    expect(w.calls).toEqual([])
  })

  it('a slot the presser cannot read stops all, and is not named', async () => {
    const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')], unreadable: ['apr-1'] })
    const r = await w.service.press(member, 'run-1', { hash: 'x', slots: [] })
    expect(r).toMatchObject({ ok: false, body: { code: PREPARED_UNREADABLE.code } })
    expect(JSON.stringify(r)).not.toContain('apr-1')
    expect(w.calls).toEqual([])
  })
})

describe('what is pressed is what was shown, slot by slot', () => {
  it('one slot\'s hash different from what is held sends nothing, even with the set\'s hash right', async () => {
    const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')] })
    const shown = await w.hash()
    const r = await w.service.press(member, 'run-1', { ...shown, slots: [shown.slots[0], { ...shown.slots[1], hash: 'sha256:other' }] })
    expect(r.ok && r.value.press.outcome).toBe('changed')
    expect(w.calls).toEqual([])
  })

  it('each request is approved with the hash the person saw; an OK only when the press says its reasons were shown', async () => {
    for (const showsOkReasons of [false, true]) {
      const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')] })
      const shown = await w.hash()
      expect((await w.service.press(member, 'run-1', shown, { showsOkReasons })).ok).toBe(true)
      expect(w.seenByApprove).toEqual([{ id: 'apr-1', hash: shown.slots.find(x => x.slot === 'amount')!.hash, showsOkReasons }])
    }
  })

  it('a write left not settled (an earlier one still open) or a slot that throws is 分からない, never 送れていない', async () => {
    for (const code of ['WRITE_UNSETTLED', 'THROWS']) {
      const w = world({
        sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')],
        approve: async () => { if (code === 'THROWS') throw new Error('settle failed'); return refuse('conflict', '…', { code }) },
      })
      const r = await w.pressNow()
      expect(r.ok && r.value.press.slots.find(x => x.slot === 'amount')!.state, code).toBe('unknown')
    }
  })
})

describe('a change refused because its fields hold something else now', () => {
  const AT = '2026-12-23T09:00:00.000Z'
  const LATER = '2026-12-23T09:30:00.000Z'
  const change = (field: string, label: string, after: unknown) => ({ field, label, before: null, after }) as unknown as ApprovalView['changes'][number]
  const request = approval('apr-1', { recordId: 'deal-abc123', createdAt: AT, changes: [change('amount', '金額', 950000), change('confidence', '確度', 'a'), change('next_step', '次の一歩', '見積りを送る')] })
  const mine = (fields: Record<string, unknown>, over: Partial<PluginOperationRow> = {}) =>
    ({ id: 'w', state: 'applied', actorId: 'u1', actorKind: 'human', approvedBy: null, approvalId: null, createdAt: LATER, fields: JSON.stringify(fields), ...over }) as Partial<PluginOperationRow> & { fields: string }
  const pressed = async (o: { writes?: ReturnType<typeof mine>[]; dealNow?: Record<string, unknown>; sends?: PluginStepSend[]; request?: ApprovalView; notHeld?: string[] | null }) => {
    const a = o.request ?? request
    const w = world({
      sends: o.sends ?? [AMOUNT, { ...MAIL, restsOn: [] }], approvals: [a], drafts: [draft('mail-1')], writes: o.writes, dealNow: o.dealNow,
      approve: async id => { w.approvals.set(id, { ...a, state: 'stale' }); return refuse('conflict', '外で変わっています', { code: 'CHANGED_OUTSIDE', ...(o.notHeld === null ? {} : { notHeld: o.notHeld ?? [] }) }) },
    })
    const r = await w.pressNow()
    if (!r.ok) throw new Error(JSON.stringify(r))
    return { ...r.value.press.slots.find(x => x.slot === 'amount')!, outcome: r.value.press.outcome, mail: r.value.press.slots.find(x => x.slot === 'thanks')!.state }
  }

  it('every field is the presser\'s later value, or what it would have written: done, and never said to be sent', async () => {
    expect(await pressed({ writes: [mine({ amount: 900000, next_step: '電話する' })], dealNow: { amount: 900000, confidence: 'a', next_step: '電話する' } }))
      .toMatchObject({ outcome: 'done', state: 'not-sent', overtaken: { mine: ['金額', '次の一歩'], same: ['確度'], left: [] }, mail: 'sent' })
    expect(await pressed({ writes: [], dealNow: { amount: 950000, confidence: 'a', next_step: '見積りを送る' } }))
      .toMatchObject({ outcome: 'done', state: 'not-sent', error: 'もう同じ内容になっています', overtaken: { mine: [], same: ['金額', '確度', '次の一歩'], left: [] } })
  })

  it('a field left over is named, and the press is never done', async () => {
    const r = await pressed({ writes: [mine({ amount: 900000 }, { actorKind: 'ai', actorId: 'u2', approvedBy: 'u1', approvalId: 'apr-9' })], dealNow: { amount: 900000, confidence: 'c', next_step: 'x' } })
    expect(r).toMatchObject({ outcome: 'stopped', state: 'not-sent', overtaken: { mine: ['金額'], same: [], left: ['確度', '次の一歩'] }, mail: 'sent' })
    expect(r.error).toContain('確度・次の一歩は変えていません')
  })

  it('a field whose value outside the record does not hold is left over, whatever the record says; not told which: nothing is said to have stayed', async () => {
    const o = { writes: [mine({ amount: 900000, next_step: '電話する' })], dealNow: { amount: 900000, confidence: 'a', next_step: '電話する' } }
    expect(await pressed({ ...o, notHeld: ['next_step', 'confidence'] })).toMatchObject({ outcome: 'stopped', overtaken: { mine: ['金額'], same: [], left: ['確度', '次の一歩'] } })
    const r = await pressed({ ...o, notHeld: null })
    expect(r).toMatchObject({ outcome: 'stopped', state: 'not-sent' })
    expect(r.overtaken).toBeUndefined()
  })

  it('a mail that rests on it is held, though nothing of it is left to do', async () => {
    expect(await pressed({ sends: [AMOUNT, MAIL], writes: [mine({ amount: 900000 })], dealNow: { amount: 900000, confidence: 'a', next_step: '見積りを送る' } }))
      .toMatchObject({ outcome: 'stopped', mail: 'held', overtaken: { left: [] } })
  })

  it('what is there is the presser\'s only when their own newest write put it there', async () => {
    const dealNow = { amount: 900000, confidence: 'a', next_step: '見積りを送る' }
    const theirs = mine({ amount: 900000 }, { actorId: 'u2' })
    for (const [why, writes] of Object.entries({
      'someone else wrote it': [theirs], 'someone else wrote it after': [theirs, mine({ amount: 900000 })],
      'their AI wrote it': [mine({ amount: 900000 }, { actorKind: 'ai' })], 'changed again outside': [mine({ amount: 800000 })],
      'not known to have arrived': [mine({ amount: 900000 }, { state: 'sent-unknown' })], 'before the change was prepared': [mine({ amount: 900000 }, { createdAt: '2026-12-23T08:00:00.000Z' })],
    })) {
      const r = await pressed({ writes, dealNow })
      expect(r, why).toMatchObject({ outcome: 'stopped', state: 'not-sent', error: '外で変わっています' })
      expect(r.overtaken, why).toBeUndefined()
    }
  })

  it('分からない whenever a write of it may have left: one of its own, an approved one that names no request, or more writes than are looked through', async () => {
    const own = mine({ amount: 900000 })
    const dealNow = { amount: 900000, confidence: 'a', next_step: '見積りを送る' }
    for (const state of ['pending', 'sent-unknown', 'external-ok', 'applied', 'observed'] as const) {
      expect(await pressed({ writes: [own, mine({ amount: 950000 }, { state, approvalId: 'apr-1', approvedBy: 'u1' })], dealNow }), state).toMatchObject({ outcome: 'stopped', state: 'unknown' })
      expect(await pressed({ writes: [own, mine({ amount: 950000 }, { state, approvedBy: 'u1' })], dealNow }), `${state}, unnamed`).toMatchObject({ outcome: 'stopped', state: 'unknown' })
    }
    expect(await pressed({ writes: Array.from({ length: 200 }, () => own), dealNow })).toMatchObject({ state: 'unknown' })
    expect(await pressed({ request: { ...request, recordId: null }, writes: [own], dealNow })).toMatchObject({ state: 'unknown' })
    // The control: one refused for sure never left.
    expect(await pressed({ writes: [own, mine({ amount: 950000 }, { state: 'failed', approvalId: 'apr-1', approvedBy: 'u1' })], dealNow })).toMatchObject({ outcome: 'done', state: 'not-sent' })
  })
})

describe('a request closed before it went fills no slot', () => {
  it('withdrawn, sent back or stale, and asked again in the same run: the new one fills the slot and the set is pressable', async () => {
    for (const closed of ['withdrawn', 'sent_back', 'stale'] as const) {
      const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-old', { state: closed }), approval('apr-1')], drafts: [draft('mail-1')] })
      const v = await w.service.view(member, 'run-1')
      expect(v.ok && v.value.prepared.readiness, closed).toBe('ready')
      expect(v.ok && v.value.prepared.slots.find(x => x.slot === 'amount')!.id).toBe('apr-1')
    }
  })
})

describe('someone else\'s OK: what rests on it waits, a mail that names nothing too', () => {
  it('a request only someone else approves waits; the mail after it waits for it; nothing is sent', async () => {
    const w = world({
      sends: [AMOUNT, MAIL, { ...NOTE, restsOn: ['amount'] }],
      approvals: [approval('apr-1', { viewerMayApprove: false }), approval('apr-2', { operation: 'add_note' })], drafts: [draft('mail-1')],
    })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.outcome).toBe('waiting')
    expect(r.ok && r.value.press.slots.map(s => s.state)).toEqual(['waiting', 'waiting', 'waiting'])
    expect(w.calls).toEqual(['claim'])
    expect(w.pressState()).toBe('waiting')
  })

  it('a mail declared rests_on: [] goes first', async () => {
    const w = world({ sends: [AMOUNT, { ...MAIL, restsOn: [] }], approvals: [approval('apr-1', { viewerMayApprove: false })], drafts: [draft('mail-1')] })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.slots.map(s => s.state)).toEqual(['waiting', 'sent'])
    expect(w.calls).toEqual(['claim', 'send:mail-1'])
  })
})

describe('分からない is never sent again', () => {
  it('a mail of unknown outcome holds everything after it, and a second press sends nothing again', async () => {
    const w = world({
      sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')],
      send: async id => { const d = draft(id, { state: 'unknown' }); w.drafts.set(id, d); return ok({ outcome: 'unknown' as const, draft: d }) },
    })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.slots.map(s => s.state)).toEqual(['unknown', 'held'])
    expect(r.ok && r.value.press.outcome).toBe('stopped')
    const again = await w.pressNow()
    expect(again.ok && again.value.press.slots.map(s => s.state)).toEqual(['unknown', 'held'])
    expect(w.calls.filter(c => c !== 'claim')).toEqual(['send:mail-1'])
  })

  it('a request whose write may have landed holds the mail resting on it, read back as recorded', async () => {
    const w = world({
      sends: [AMOUNT, { ...MAIL, restsOn: ['amount'] }], approvals: [approval('apr-1')], drafts: [draft('mail-1')],
      approve: async () => refuse('unavailable', '分かりません', { code: 'SENT_UNKNOWN', operation: { state: 'sent-unknown' } }),
    })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.slots.map(s => s.state)).toEqual(['unknown', 'held'])
    expect(w.calls).not.toContain('send:mail-1')
  })

  it('pressed again after a stop that left the request pending with its write started: 分からない, never 送れていない', async () => {
    // What approve answers then (#1680): the operation this request already started, the request used as not known to
    // have arrived — and nothing sent again. Read back on the next view the same way.
    const w = world({
      sends: [AMOUNT, { ...MAIL, restsOn: ['amount'] }], approvals: [approval('apr-1')], drafts: [draft('mail-1')],
      approve: async id => {
        const a = { ...approval(id), state: 'failed' as const, outcome: decidedByMe }
        w.approvals.set(id, a)
        return ok({ approval: a, operation: { state: 'pending' } as never })
      },
    })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.slots.map(s => s.state)).toEqual(['unknown', 'held'])
    const v = await w.service.view(member, 'run-1')
    expect(v.ok && v.value.prepared.slots.find(x => x.slot === 'amount')!.state).toBe('unknown')
    expect(w.calls).not.toContain('send:mail-1')
  })
})

describe('the vault goes out of reach in the middle of the press', () => {
  const STAGE: PluginStepSend = { slot: 'stage', kind: 'operation', operation: 'move_stage', optional: false, restsOn: ['amount'] }

  it('that slot says why it did not go, only what rests on it stops, and pressing again sends just what is left', async () => {
    let down = true
    const w = world({
      sends: [MAIL, AMOUNT, { ...NOTE, restsOn: ['thanks'] }, STAGE],
      approvals: [approval('apr-1'), approval('apr-2', { operation: 'add_note' }), approval('apr-3', { operation: 'move_stage' })], drafts: [draft('mail-1')],
      approve: async id => {
        if (id === 'apr-1' && down) return notSentVault()
        const a = { ...w.approvals.get(id)!, state: 'approved' as const, outcome: decidedByMe }
        w.approvals.set(id, a)
        return ok({ approval: a })
      },
    })
    const r = await w.pressNow()
    if (!r.ok) throw new Error(JSON.stringify(r))
    expect(r.value.press.slots.map(s => [s.slot, s.state])).toEqual([['thanks', 'sent'], ['amount', 'not-sent'], ['note', 'sent'], ['stage', 'held']])
    expect(r.value.press.slots[1].error).toBe(NOT_SENT_VAULT_TEXT)
    expect(r.value.press.outcome).toBe('stopped')
    down = false
    const again = await w.pressNow()
    expect(again.ok && again.value.press.slots.map(s => s.state)).toEqual(['sent', 'sent', 'sent', 'sent'])
    expect(again.ok && again.value.press.outcome).toBe('done')
    const reached = w.calls.filter(c => c !== 'claim').map(c => c.split(':')[1])
    expect(reached).toEqual(['mail-1', 'apr-1', 'apr-2', 'apr-1', 'apr-3'])
  })

  it('a mail the vault stopped before it left stays pressable, with its reason', async () => {
    let down = true
    const w = world({
      sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')],
      send: async id => {
        if (down) return refuse('unavailable', NOT_SENT_VAULT_TEXT, { code: 'GOOGLE_UNAVAILABLE', reason: 'vault-unavailable' })
        const d = draft(id, { state: 'sent' }); w.drafts.set(id, d); return ok({ outcome: 'sent' as const, draft: d })
      },
    })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.slots.map(s => [s.state, s.error ?? null])).toEqual([['not-sent', NOT_SENT_VAULT_TEXT], ['held', null]])
    down = false
    const again = await w.pressNow()
    expect(again.ok && again.value.press.outcome).toBe('done')
  })
})

describe('one claim per set, and the crash points', () => {
  it('two presses at once: the second is told a press is going, and sends nothing', async () => {
    let release!: () => void
    const w = world({
      sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')],
      send: async id => { await new Promise<void>(r => { release = r }); const d = draft(id, { state: 'sent' }); w.drafts.set(id, d); return ok({ outcome: 'sent' as const, draft: d }) },
    })
    const shown = await w.hash()
    const first = w.service.press(member, 'run-1', shown)
    await new Promise(r => setTimeout(r, 0))
    const second = await w.service.press(member, 'run-1', shown)
    expect(second).toMatchObject({ ok: false, body: { code: PRESS_IN_PROGRESS.code } })
    release()
    expect((await first).ok).toBe(true)
    expect(w.calls.filter(c => c.startsWith('send'))).toEqual(['send:mail-1'])
  })

  it('crashed before anything was sent: within the lease nothing presses; after it, the press runs once', async () => {
    const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')] })
    const shown = await w.hash()
    w.leftClaim()
    w.advance(PRESS_LEASE_MS / 2)
    expect(await w.service.press(member, 'run-1', shown)).toMatchObject({ ok: false, body: { code: PRESS_IN_PROGRESS.code } })
    w.advance(PRESS_LEASE_MS)
    const r = await w.service.press(member, 'run-1', shown)
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(w.calls.filter(c => c !== 'claim')).toEqual(['send:mail-1', `approve:apr-1:${PRESSED_REASON}`])
  })

  it('crashed after the mail went, before the request: the mail is read back as sent, never sent again', async () => {
    const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')] })
    const shown = await w.hash()
    // What the first press left: the mail's own record says sent, the request is still pending, the claim stands.
    w.drafts.set('mail-1', draft('mail-1', { state: 'sent' }))
    w.leftClaim()
    // Meanwhile the card says what already went and when it may be pressed again — never an endless wait.
    const seen = await w.service.view(member, 'run-1')
    expect(seen.ok && seen.value.prepared).toMatchObject({ pressing: { pressAgainAt: expect.any(String) }, slots: [{ state: 'sent' }, { state: 'ready' }] })
    expect(await w.service.press(member, 'run-1', shown)).toMatchObject({ ok: false, body: { code: PRESS_IN_PROGRESS.code, pressing: { pressAgainAt: expect.any(String) }, slots: [{ state: 'sent' }, { state: 'ready' }] } })
    w.advance(PRESS_LEASE_MS + 1)
    const after = await w.service.view(member, 'run-1')
    expect(after.ok && after.value.prepared.pressing).toBeNull()
    const r = await w.service.press(member, 'run-1', shown)
    expect(r.ok && r.value.press.slots.map(s => s.state)).toEqual(['sent', 'sent'])
    expect(w.calls.filter(c => c !== 'claim')).toEqual([`approve:apr-1:${PRESSED_REASON}`])
  })

  it('crashed while the request\'s write was open: the request answers with its open write, read as unknown; nothing after it goes', async () => {
    const w = world({
      sends: [AMOUNT, MAIL], approvals: [approval('apr-1')], drafts: [draft('mail-1')],
      // approve again refuses: the earlier write of this request is still open (plugin-operation-approvals `open()`).
      approve: async () => refuse('conflict', '前の書き込みの結果を待っています', { code: 'WRITE_OPEN', operation: { state: 'pending' } }),
    })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.slots.map(s => s.state)).toEqual(['unknown', 'held'])
    expect(w.calls).not.toContain('send:mail-1')
  })
})

describe('the record\'s set is found from the record, for its own person only', () => {
  it('the newest run of the member whose step declares sends; someone else\'s run, or a step without sends, is never answered', async () => {
    const w = world({ sends: [MAIL], approvals: [], drafts: [], runsOf: [
      { id: 'run-old', userId: 'u1', step: 'p__after_meeting' },
      { id: 'run-plain', userId: 'u1', step: 'p__other_step' },
      { id: 'run-theirs', userId: 'u2', step: 'p__after_meeting' },
    ] })
    expect(await w.service.ofRecord(member, 'task-abc123')).toEqual(ok({ runId: 'run-old' }))
    const theirs = world({ sends: [MAIL], approvals: [], drafts: [], runsOf: [{ id: 'run-theirs', userId: 'u2', step: 'p__after_meeting' }] })
    expect(await theirs.service.ofRecord(member, 'task-abc123')).toEqual(ok({ runId: null }))
    const builtIn = world({ sends: [MAIL], approvals: [], drafts: [], runsOf: [{ id: 'run-core', userId: 'u1', step: 'after_meeting' }] })
    expect(await builtIn.service.ofRecord(member, 'task-abc123')).toEqual(ok({ runId: null }))
  })
})

describe('a message sent on its own card keeps its set\'s order (openBefore)', () => {
  const mine = [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting' }]
  const before = (o: Partial<Parameters<typeof world>[0]>) => world({ sends: [AMOUNT, MAIL], approvals: [approval('apr-1')], drafts: [draft('mail-1')], runsOf: mine, ...o }).service.openBefore(member, 'mail-1')

  it('something it rests on still to be looked at, by the member or by someone else, comes first', async () => {
    expect(await before({})).toEqual({ recordId: 'deal-abc123' })
    // Only others' OK is left: whose, or null when no one person is asked.
    const theirs = (id: string, approver: string | null) => approval(id, { viewerMayApprove: false, approver })
    expect(await before({ approvals: [theirs('apr-1', 'u2')] })).toEqual({ recordId: 'deal-abc123', approver: 'u2' })
    expect(await before({ approvals: [theirs('apr-1', null)] })).toEqual({ recordId: 'deal-abc123', approver: null })
    // Something of the member's own is left too: that comes first.
    expect(await before({ sends: [AMOUNT, NOTE, MAIL], approvals: [approval('apr-1'), { ...theirs('apr-2', 'u2'), operation: 'add_note' }] })).toEqual({ recordId: 'deal-abc123' })
  })

  it('nothing before it: declared first, or resting on nothing', async () => {
    expect(await before({ sends: [MAIL, AMOUNT] })).toBeNull()
    expect(await before({ sends: [AMOUNT, { ...MAIL, restsOn: [] }] })).toBeNull()
  })

  it('what was before it is settled, whichever way: its own card is the way on', async () => {
    expect(await before({ approvals: [approval('apr-1', { state: 'approved', outcome: decidedByMe })] })).toBeNull()
    expect(await before({ approvals: [approval('apr-1', { state: 'withdrawn' })] })).toBeNull()
  })

  it('a set that cannot be pressed holds nothing back: not finished, no longer the record\'s newest, another member\'s, or none', async () => {
    expect(await before({ runState: 'failed' })).toBeNull()
    expect(await before({ runsOf: [...mine, { id: 'run-2', userId: 'u1', step: 'p__after_meeting' }] })).toBeNull()
    expect(await before({ runsOf: [{ ...mine[0], userId: 'u2' }] })).toBeNull()
    expect(await world({ sends: [AMOUNT, MAIL], approvals: [approval('apr-1')], drafts: [], runsOf: mine }).service.openBefore(member, 'mail-9')).toBeNull()
  })
})

describe('the sets still to press, for 決めること (one job, one row)', () => {
  const onDeal = [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting', subject: { kind: 'record' as const, id: 'deal-abc123' } }]
  it('the newest set of each record with its items ready to press; one waiting for someone else\'s OK is not among them', async () => {
    const w = world({
      sends: [AMOUNT, { ...AMOUNT, slot: 'stage', operation: 'add_note' }], approvals: [approval('apr-1'), approval('apr-2', { operation: 'add_note', viewerMayApprove: false })], drafts: [],
      closed: onDeal, runsOf: [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting' }],
    })
    expect(await w.service.pendingSets(member)).toStrictEqual([{ runId: 'run-1', recordId: 'deal-abc123', itemIds: ['apr-1'], at: '2026-12-20T09:00:00.000Z' }])
    // A list reads no request's card (the card looks outside for similar records and may bring one in): only `glance`.
    expect(w.cards).toEqual([])
  })

  it('a set holding something the member cannot read, or not the record\'s newest, is left out whole', async () => {
    const hidden = world({ sends: [AMOUNT], approvals: [approval('apr-1')], drafts: [], unreadable: ['apr-1'], closed: onDeal, runsOf: [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting' }] })
    expect(await hidden.service.pendingSets(member)).toEqual([])
    const older = world({ sends: [AMOUNT], approvals: [approval('apr-1')], drafts: [], closed: onDeal,
      runsOf: [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting' }, { id: 'run-2', userId: 'u1', step: 'p__after_meeting' }] })
    expect(await older.service.pendingSets(member)).toEqual([])
  })

  it('a later run on the record without a set does not hide the set the record\'s card shows', async () => {
    const w = world({ sends: [AMOUNT], approvals: [approval('apr-1')], drafts: [],
      closed: [{ id: 'run-9', userId: 'u1', step: 'p__other_step', subject: { kind: 'record', id: 'deal-abc123' } }, ...onDeal],
      runsOf: [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting' }, { id: 'run-9', userId: 'u1', step: 'p__other_step' }] })
    expect(await w.service.pendingSets(member)).toEqual([{ runId: 'run-1', recordId: 'deal-abc123', itemIds: ['apr-1'], at: '2026-12-20T09:00:00.000Z' }])
  })
})

describe('what a run at work still prepares a set around (no rows in 決めること meanwhile)', () => {
  const working = (step: string) => [{ id: 'run-1', userId: 'u1', step, subject: { kind: 'record' as const, id: 'deal-abc123' } }]
  it('only the requests its step declares a slot for, of its own plugin; a step with no set holds nothing back', async () => {
    const asked = [approval('apr-1'), approval('apr-2', { operation: 'add_note' }), approval('apr-3', { pluginId: 'other' })]
    const w = world({ sends: [AMOUNT], approvals: asked, drafts: [draft('m1')], closed: working('p__after_meeting') })
    expect(await w.service.preparing(member)).toEqual(new Set(['apr-1']))
    expect(await world({ sends: [AMOUNT], approvals: asked, drafts: [], closed: working('p__other_step') }).service.preparing(member)).toEqual(new Set())
  })
})

describe('an approval request opened on its own finds the set that made it', () => {
  it('the run on the record it is about, only when that run made it; one the member cannot read finds nothing', async () => {
    const mine = approval('approval-abc123', { recordId: 'deal-abc123' })
    const w = world({ sends: [AMOUNT], approvals: [mine], drafts: [], runsOf: [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting' }] })
    expect(await w.service.ofRecord(member, 'approval-abc123')).toEqual(ok({ runId: 'run-1' }))
    const other = world({ sends: [AMOUNT], approvals: [mine], elsewhere: [approval('approval-zzz999', { recordId: 'deal-abc123' })], drafts: [], runsOf: [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting' }] })
    expect(await other.service.ofRecord(member, 'approval-zzz999')).toEqual(ok({ runId: null }))
    const hidden = world({ sends: [AMOUNT], approvals: [mine], drafts: [], unreadable: ['approval-abc123'], runsOf: [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting' }] })
    expect(await hidden.service.ofRecord(member, 'approval-abc123')).toEqual(ok({ runId: null }))
    const create = world({ sends: [AMOUNT], approvals: [approval('approval-abc123', { recordId: null })], drafts: [], runsOf: [{ id: 'run-1', userId: 'u1', step: 'p__after_meeting' }] })
    expect(await create.service.ofRecord(member, 'approval-abc123')).toEqual(ok({ runId: null }))
  })
})

describe('the set as shown is the set as a press would meet it', () => {
  it('a slot resting on one that waits for someone else reads as waiting, not as ready to press', async () => {
    const w = world({
      sends: [AMOUNT, MAIL, { ...NOTE, restsOn: ['amount'] }],
      approvals: [approval('apr-1', { viewerMayApprove: false }), approval('apr-2', { operation: 'add_note' })], drafts: [draft('mail-1')],
    })
    const v = await w.service.view(member, 'run-1')
    expect(v.ok && v.value.prepared.slots.map(s => s.state)).toEqual(['waiting', 'waiting', 'waiting'])
  })

  it('a slot after one of unknown outcome reads as held', async () => {
    const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1', { state: 'unknown' })] })
    const v = await w.service.view(member, 'run-1')
    expect(v.ok && v.value.prepared.slots.map(s => s.state)).toEqual(['unknown', 'held'])
  })
})

describe('a mail still marked 「要確認」 refuses the whole set before anything starts', () => {
  it('nothing is approved or sent, and no claim is taken; the mail\'s own words say why', async () => {
    const w = world({
      sends: [AMOUNT, MAIL], approvals: [approval('apr-1')], drafts: [draft('mail-1', { subject: 'お礼', body: '次回は（要確認：日程）に伺います' })],
    })
    const r = await w.pressNow()
    expect(r.ok).toBe(false)
    expect(!r.ok && r.body.code).toBe('UNFILLED_LEFT')
    expect(!r.ok && String(r.body.error)).toContain('日程')
    expect(w.calls).toEqual([])
  })
})

describe('a mail that may not go with its files refuses the whole set before anything starts', () => {
  const gone = { 'mail-1': refuse('conflict', '添付のファイルがありません。何も送っていません。', { code: 'ATTACHMENT_GONE' }) }
  it('no request approved, nothing sent, no claim; the view says it beforehand, on the mail\'s own slot', async () => {
    const w = world({ sends: [AMOUNT, MAIL], approvals: [approval('apr-1')], drafts: [draft('mail-1')], fileRefusals: gone })
    const r = await w.pressNow()
    expect(!r.ok && r.body).toMatchObject({ code: 'ATTACHMENT_GONE', error: '添付のファイルがありません。何も送っていません。' })
    expect(w.calls).toEqual([])
    expect(w.pressState()).toBeNull()
    const v = await w.service.view(member, 'run-1')
    expect(v.ok && v.value.prepared.slots.map(s => s.blocked)).toEqual([undefined, { code: 'ATTACHMENT_GONE', error: '添付のファイルがありません。何も送っていません。' }])
  })

  it('a mail that went already is not asked about: the rest of the set still goes', async () => {
    const w = world({ sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1', { state: 'sent' })], fileRefusals: gone })
    expect(await w.pressNow()).toMatchObject({ ok: true })
    expect(w.filesAsked).toEqual([])
  })
})

describe('a first Slack message goes with the set only when the press names the colleague it shows', () => {
  const START = { channel: 'slack', interactionId: null, subject: '', body: '確認をお願いできますか', to: [{ ref: 'r1', email: 'moriya@example.com', name: '森谷 舞', source: 'member', firstTime: false }], cc: [] }
  const setOf = (more: Record<string, unknown> = {}) => world({ sends: [AMOUNT, MAIL], approvals: [approval('apr-1')], drafts: [draft('mail-1', { ...START, ...more } as never)] })

  it('not named, another person, or nobody readable in it: refused before anything of the set starts', async () => {
    for (const recipientsShown of [undefined, [], ['someone@example.com'], ['moriya@example.com', 'someone@example.com'], 'moriya@example.com']) {
      const w = setOf()
      const r = await w.pressNow({ recipientsShown })
      expect(!r.ok && r.body.code).toBe('RECIPIENT_NOT_SHOWN')
      expect(w.calls).toEqual([])
    }
    const gone = setOf({ to: [] })
    const r = await gone.pressNow({ recipientsShown: [] })
    expect(!r.ok && r.body.code).toBe('RECIPIENT_NOT_SHOWN')
    expect(gone.calls).toEqual([])
  })

  it('waiting for its turn, it asks for no name: what the presser may approve goes, and the rest waits for the other person\'s OK', async () => {
    const w = world({
      sends: [AMOUNT, NOTE, MAIL], drafts: [draft('mail-1', START as never)],
      approvals: [approval('apr-1'), approval('apr-2', { operation: 'add_note', viewerMayApprove: false })],
    })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.slots.map(x => x.state)).toEqual(['sent', 'waiting', 'waiting'])
    expect(w.calls).toEqual(['claim', `approve:apr-1:${PRESSED_REASON}`])
    // The other person gave theirs: it is the message's turn, and now its colleague has to be shown.
    w.approvals.set('apr-2', { ...w.approvals.get('apr-2')!, state: 'approved', outcome: { ...decidedByMe, by: 'u2' } } as ApprovalView)
    const next = await w.pressNow()
    expect(!next.ok && next.body.code).toBe('RECIPIENT_NOT_SHOWN')
  })

  it('named: it goes in its turn, and its own send is told who was shown', async () => {
    const w = setOf()
    const r = await w.pressNow({ recipientsShown: ['moriya@example.com'] })
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(w.mailBodies.map(b => (b as { recipientsShown?: unknown }).recipientsShown)).toEqual([['moriya@example.com']])
  })

  it('an earlier message to them the card did not show: nothing of the set starts; shown, it goes and its send is told', async () => {
    const earlierToSame = { sendId: 'send-1', messageId: 'outbound_message-000001', message: '12/24 10:05 に、この件で同じ相手へ送っています' }
    for (const earlierShown of [undefined, null, 'send-0']) {
      const w = setOf({ earlierToSame })
      const r = await w.pressNow({ recipientsShown: ['moriya@example.com'], earlierShown })
      expect(!r.ok && r.body.code).toBe('EARLIER_SEND_NOT_SHOWN')
      expect(w.calls).toEqual([])
    }
    const w = setOf({ earlierToSame })
    expect((await w.pressNow({ recipientsShown: ['moriya@example.com'], earlierShown: 'send-1' })).ok).toBe(true)
    expect(w.mailBodies.map(b => (b as { earlierShown?: unknown }).earlierShown)).toEqual(['send-1'])
  })

  it('a Slack reply in a thread still goes with the set', async () => {
    const w = world({
      sends: [AMOUNT, MAIL], approvals: [approval('apr-1')], drafts: [draft('mail-1', { channel: 'slack', interactionId: 'int-1', subject: '', body: '承知しました' })],
    })
    const r = await w.pressNow()
    expect(r.ok).toBe(true)
  })
})

describe('a slot that did not go says why, in its refusal\'s own words', () => {
  it('a mail refused at its send carries the mail\'s words with not-sent', async () => {
    const w = world({
      sends: [MAIL], approvals: [], drafts: [draft('mail-1')],
      send: async () => refuse('conflict', '資料が変わりました。新しい PDF を確かめてから送ってください。', { code: 'DOCUMENT_CHANGED' }),
    })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.outcome).toBe('stopped')
    expect(r.ok && r.value.press.slots[0]).toMatchObject({ state: 'not-sent', code: 'DOCUMENT_CHANGED', error: '資料が変わりました。新しい PDF を確かめてから送ってください。' })
  })
})

describe('a write the outside refused for sure is 送れていない, with its words; one that may have landed stays 分からない', () => {
  const failedBy = (op: string) => ({ state: 'failed' as const, outcome: { ...decidedByMe, resultOperationId: op } })

  it('refused at the press: not-sent with the refusal\'s words; read back after, still not-sent (its write recorded failed)', async () => {
    const w = world({
      sends: [AMOUNT, MAIL], approvals: [approval('apr-1')], drafts: [draft('mail-1')], pluginOps: { 'op-1': 'failed' },
      approve: async id => { w.approvals.set(id, approval(id, failedBy('op-1'))); return refuse('unavailable', 'サンプルCRM が書き込みを断りました。', { code: 'WRITE_FAILED', operation: { state: 'failed' } }) },
    })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.slots[0]).toMatchObject({ state: 'not-sent', code: 'WRITE_FAILED', error: 'サンプルCRM が書き込みを断りました。' })
    // The outside service failed first: the mail after it is not sent (the set stops there).
    expect(w.calls.some(c => c.startsWith('send:'))).toBe(false)
    expect(r.ok && r.value.press.outcome).toBe('stopped')
    const v = await w.service.view(member, 'run-1')
    expect(v.ok && v.value.prepared.slots.map(s => s.state)).toEqual(['not-sent', 'held'])
  })

  it('a used request whose write may have landed, or whose write is not found, is never read as not-sent', async () => {
    const maybe = world({ sends: [AMOUNT], approvals: [approval('apr-1', failedBy('op-1'))], drafts: [], pluginOps: { 'op-1': 'sent-unknown' } })
    const v1 = await maybe.service.view(member, 'run-1')
    expect(v1.ok && v1.value.prepared.slots[0]!.state).toBe('unknown')
    const none = world({ sends: [AMOUNT], approvals: [approval('apr-1', failedBy('op-gone'))], drafts: [] })
    const v2 = await none.service.view(member, 'run-1')
    expect(v2.ok && v2.value.prepared.slots[0]!.state).toBe('unknown')
  })
})

describe('what a correction changed in a request (「前→後」)', () => {
  it('is told by the values: another person of the same name is a change', () => {
    const change = (after: string) => requestLines({ create: null, proposedReason: null, changes: [{ field: 'assignee', label: '担当', before: null, after, beforeShown: '（なし）', afterShown: '架空 太郎', changePercent: null }] })
    expect(changedLines(change('u-1'), change('u-1'))).toEqual([])
    expect(changedLines(change('u-1'), change('u-2'))).toEqual([{ label: '担当', before: '架空 太郎', after: '架空 太郎（名前は同じですが、中身が変わりました）' }])
  })
})

describe('the 案 of the meeting the record came from are offered beside the set, and added by the same press (owner decision 2026-12-24, 片付け ア)', () => {
  const meetings = [{ id: 'meeting-old', at: '2026-12-01T10:00:00Z' }, { id: 'meeting-1', at: '2026-12-19T10:00:00Z' }, { id: 'meeting-later', at: '2026-12-21T10:00:00Z' }]
  const proposals = [
    { id: 'task-aaaaaa', meeting: 'meeting-1', title: '1/8 までに見積を送る' },
    { id: 'task-bbbbbb', meeting: 'meeting-1', title: '別の人の案', may: false },
    { id: 'task-cccccc', meeting: 'meeting-1', state: 'dismissed' },
    { id: 'task-dddddd', meeting: 'meeting-1', type: 'decision' },
    { id: 'task-oldold', meeting: 'meeting-old' },
    { id: 'task-later1', meeting: 'meeting-later' },
  ]
  const adoptOf = (w: ReturnType<typeof world>, ids: string[]) => async () => {
    const v = await w.service.view(member, 'run-1')
    if (!v.ok) throw new Error(JSON.stringify(v))
    const shown = v.value.prepared.proposals ?? []
    return w.service.press(member, 'run-1', { ...(await w.hash()), adopt: ids.map(id => ({ id, version: shown.find(p => p.id === id)?.version ?? 1 })) })
  }

  it('only the 案 still to add of the newest meeting held before the run, that the member may add: never another meeting\'s, one put away, or one they could not add', async () => {
    const w = world({ sends: [MAIL], approvals: [], drafts: [draft('mail-1')], meetings, proposals })
    const v = await w.service.view(member, 'run-1')
    expect(v.ok && v.value.prepared.proposals).toEqual([{ id: 'task-aaaaaa', version: 1, title: '1/8 までに見積を送る', assignee: 'u1', due: '2027-01-08' }])
    // The newest meeting the member cannot read is not the record's meeting for them: the one before it is.
    const hidden = world({ sends: [MAIL], approvals: [], drafts: [draft('mail-1')], meetings: [meetings[0]!, { ...meetings[1]!, unreadable: true }], proposals })
    const h = await hidden.service.view(member, 'run-1')
    expect(h.ok && h.value.prepared.proposals?.map(p => p.id)).toEqual(['task-oldold'])
    // No records given (a server without them): nothing offered, and the answer is as before.
    const before = world({ sends: [MAIL], approvals: [], drafts: [draft('mail-1')] })
    const b = await before.service.view(member, 'run-1')
    expect(b.ok && 'proposals' in b.value.prepared).toBe(false)
  })

  it('a correction offers those of the meeting its first run was about, not of one held since', async () => {
    const w = world({ sends: [MAIL], approvals: [], drafts: [draft('mail-1')], meetings, proposals, correctionBegan: '2026-12-22T08:00:00.000Z' })
    const v = await w.service.view(member, 'run-1')
    expect(v.ok && v.value.prepared.proposals?.map(p => p.id)).toEqual(['task-aaaaaa'])
  })

  it('added after the sends, as the presser; pressed again it is already a やること, never a second one; an 案 not offered is never pressed', async () => {
    const w = world({ sends: [MAIL], approvals: [], drafts: [draft('mail-1')], meetings, proposals })
    const r = await adoptOf(w, ['task-aaaaaa', 'task-oldold', 'task-bbbbbb'])()
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(w.calls).toEqual(['claim', 'send:mail-1'])
    expect(w.adopts).toEqual(['adopt:task-aaaaaa'])
    expect(r.ok && r.value.press.adopted).toEqual([
      { id: 'task-aaaaaa', state: 'added' },
      { id: 'task-oldold', state: 'not-added', error: 'この案は、ここからは足せません。議事録の確認から足してください' },
      { id: 'task-bbbbbb', state: 'not-added', error: 'この案は、ここからは足せません。議事録の確認から足してください' },
    ])
    const again = await w.service.press(member, 'run-1', { ...(await w.hash()), adopt: [{ id: 'task-aaaaaa', version: 1 }] })
    expect(again.ok && again.value.press.adopted).toEqual([{ id: 'task-aaaaaa', state: 'already' }])
    expect(w.adopts).toEqual(['adopt:task-aaaaaa'])
    expect(w.props.get('task-aaaaaa')!.state).toBe('todo')
  })

  it('a mail that did not go never stops the 案 being added, and an 案 changed since it was shown never stops the send: each says what became of it', async () => {
    const refused = world({
      sends: [MAIL], approvals: [], drafts: [draft('mail-1')], meetings, proposals,
      send: async () => refuse('conflict', '資料が変わりました。', { code: 'DOCUMENT_CHANGED' }),
    })
    const r1 = await adoptOf(refused, ['task-aaaaaa'])()
    expect(r1.ok && [r1.value.press.outcome, r1.value.press.slots[0]!.state]).toEqual(['stopped', 'not-sent'])
    expect(r1.ok && r1.value.press.adopted).toEqual([{ id: 'task-aaaaaa', state: 'added' }])

    const moved = world({ sends: [MAIL], approvals: [], drafts: [draft('mail-1')], meetings, proposals })
    const shown = await moved.hash()
    moved.props.get('task-aaaaaa')!.version = 2
    const r2 = await moved.service.press(member, 'run-1', { ...shown, adopt: [{ id: 'task-aaaaaa', version: 1 }] })
    expect(r2.ok && r2.value.press.slots[0]!.state).toBe('sent')
    expect(r2.ok && r2.value.press.adopted).toEqual([{ id: 'task-aaaaaa', state: 'not-added', error: 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください' }])
    expect(moved.props.get('task-aaaaaa')!.state).toBe('proposed')
  })

  it('added by someone else in the moment between: already a やること, not said to be not added', async () => {
    const w = world({ sends: [MAIL], approvals: [], drafts: [draft('mail-1')], meetings, proposals, addedMeanwhile: ['task-aaaaaa'] })
    const r = await adoptOf(w, ['task-aaaaaa'])()
    expect(r.ok && r.value.press.adopted).toEqual([{ id: 'task-aaaaaa', state: 'already' }])
  })

  it('a press that starts nothing adds nothing; an older app (no adopt) gets the answer as before', async () => {
    const w = world({ sends: [MAIL], approvals: [], drafts: [draft('mail-1')], meetings, proposals })
    const shown = await w.hash()
    const r = await w.service.press(member, 'run-1', { ...shown, hash: 'sha256:other', adopt: [{ id: 'task-aaaaaa', version: 1 }] })
    expect(r.ok && r.value.press.outcome).toBe('changed')
    expect(w.adopts).toEqual([])
    const plain = await w.service.press(member, 'run-1', shown)
    expect(plain.ok && 'adopted' in plain.value.press).toBe(false)
    expect(w.adopts).toEqual([])
    expect((await w.service.press(member, 'run-1', { ...shown, adopt: [{ id: '../x', version: 1 }] })).ok).toBe(false)
  })
})
