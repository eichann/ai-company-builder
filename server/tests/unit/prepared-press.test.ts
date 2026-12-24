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
import type { PluginStepSend } from '../../../shared/core/plugin-declaration'
import { validatePluginPackage } from '../../../shared/core/plugins'
import { createPreparedPress, PREPARED_UNREADABLE, PRESS_IN_PROGRESS, PRESS_LEASE_MS, type PressApprovals, type PressMail } from '../../src/services/prepared-press'
import type { AiRunOperationRow, AiRunPress } from '../../src/ports/ai-runs'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { Member } from '../../src/services/access'
import type { ApprovalView } from '../../../shared/types/approvals'
import type { OutboundMailView } from '../../../shared/types/outbound-mail'
import type { AiRunView } from '../../../shared/types/ai-runs'
import { ok, refuse } from '../../src/services/outcome'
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
    expect(pressOutcome(['sent', 'absent'])).toBe('done')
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
  /**
   * The meeting whose request the run answered (`meetingOfRun`; null: not known) and the member's mails of it, each with
   * when it was made (the run started 08:00 and ended 09:00). `runBy`: whose run it is (default the member's).
   */
  thanks?: { meetingId: string | null; mails: Array<{ draft: OutboundMailView; createdAt: string }> }
  runBy?: string
}) {
  const calls: string[] = []
  const seenByApprove: { id: string; hash: string; showsOkReasons: boolean }[] = []
  const approvals = new Map([...o.approvals, ...(o.elsewhere ?? [])].map(a => [a.id, a]))
  const drafts = new Map([...o.drafts, ...(o.thanks?.mails ?? []).map(m => m.draft)].map(d => [d.id, d]))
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
    newestRunsOf: () => [...(o.runsOf ?? [])].reverse(),
    byId: () => ({
      id: 'run-1', userId: o.runBy ?? 'u1', step: 'p__after_meeting', state: o.runState ?? 'done', subject: { kind: 'record', id: 'deal-abc123' },
      createdAt: '2026-12-20T08:00:00.000Z', closedAt: (o.runState ?? 'done') === 'done' ? '2026-12-20T09:00:00.000Z' : null, updatedAt: '2026-12-20T09:00:00.000Z',
    }),
    press: () => press,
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
  const plugins = { operation: (id: string) => (o.pluginOps?.[id] ? { id, state: o.pluginOps[id] } : null) }
  /** What `meetingOfRun` was asked: the まとまり, the plugin, the step and when the run started. */
  const meetingAsks: string[] = []
  const pluginSteps = {
    meetingOfRun: (recordId: string, pluginId: string, step: string, startedAt: string) => {
      meetingAsks.push(`${recordId}:${pluginId}:${step}:${startedAt}`)
      return o.thanks?.meetingId ?? null
    },
  }
  const companyData = { forCompany: () => ({ aiRuns, plugins, pluginSteps }) } as unknown as CompanyDataSource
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
  const mail: PressMail = {
    ownMailsOfMeeting: (_m, meetingId, bundleId) => (meetingId === o.thanks?.meetingId && bundleId === 'deal-abc123' ? o.thanks.mails : [])
      .map(m => ({ view: drafts.get(m.draft.id)!, createdAt: m.createdAt })).filter(m => m.view.state !== 'discarded'),
    get: (_m, id) => {
      const d = drafts.get(id as string)
      return d && !o.unreadable?.includes(id as string) ? ok({ draft: d }) : refuse('not-found', 'ありません')
    },
    async send(_m, id) {
      calls.push(`send:${id as string}`)
      if (o.send) return o.send(id as string)
      const d = { ...drafts.get(id as string)!, state: 'sent' as const }
      drafts.set(id as string, d)
      return ok({ outcome: 'sent' as const, draft: d })
    },
  }
  let claims = 0
  const service = createPreparedPress({
    companyData, approvals: presses, mail, now: () => new Date(clock), newClaim: () => `claim-${++claims}`,
    runs: { get: (_m, runId) => runId === 'run-1' ? ok({ run: { id: 'run-1' } as AiRunView }) : refuse('not-found', '実行の記録が見つかりません', { code: 'RUN_NOT_FOUND' }) },
    plugin: async () => ({ version: '1.0.0', fingerprint: 'fp', sends: step => (step === 'after_meeting' ? o.sends : undefined) }),
  })
  /** What the person saw: the set's hash and each slot's, as the app sends them back with the press. */
  const hash = async () => { const v = await service.view(member, 'run-1'); if (!v.ok) throw new Error(JSON.stringify(v)); return { hash: v.value.prepared.hash, slots: v.value.prepared.slots.map(x => ({ slot: x.slot, hash: x.hash })) } }
  return {
    service, calls, cards, hash, approvals, drafts, seenByApprove, meetingAsks,
    pressNow: async () => service.press(member, 'run-1', await hash()),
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

  it('a write left not settled (an earlier one still open, changed outside after ours) or a slot that throws is 分からない, never 送れていない', async () => {
    for (const code of ['WRITE_UNSETTLED', 'CHANGED_OUTSIDE', 'THROWS']) {
      const w = world({
        sends: [MAIL, AMOUNT], approvals: [approval('apr-1')], drafts: [draft('mail-1')],
        approve: async () => { if (code === 'THROWS') throw new Error('settle failed'); return refuse('conflict', '…', { code }) },
      })
      const r = await w.pressNow()
      expect(r.ok && r.value.press.slots.find(x => x.slot === 'amount')!.state, code).toBe('unknown')
    }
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

describe('a first Slack message is sent on its own card, never inside the set', () => {
  it('the whole set is refused before anything starts: its send must name whom it was shown to', async () => {
    const w = world({
      sends: [AMOUNT, MAIL], approvals: [approval('apr-1')], drafts: [draft('mail-1', { channel: 'slack', interactionId: null, subject: '', body: '見積もりを送りました' })],
    })
    const r = await w.pressNow()
    expect(!r.ok && r.body.code).toBe('CHAT_START_ALONE')
    expect(w.calls).toEqual([])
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

describe('the thank-you the meeting\'s reading drafted fills the run\'s empty mail slot (the run kept it as it was)', () => {
  // The trial's step: the deal's change and the thank-you, both optional; the run changed the deal and only read the mail.
  const DEAL: PluginStepSend = { slot: 'deal', kind: 'operation', operation: 'update_deal', optional: true }
  const THANKS: PluginStepSend = { slot: 'thanks', kind: 'mail', optional: true }
  const BEFORE_END = '2026-12-20T07:30:00.000Z'
  const one = (over: Partial<Parameters<typeof world>[0]> = {}) => world({
    sends: [DEAL, THANKS], approvals: [approval('apr-1')], drafts: [],
    thanks: { meetingId: 'meeting-abc123', mails: [{ draft: draft('outbound_message-1'), createdAt: BEFORE_END }] }, ...over,
  })
  const slotsOf = async (w: ReturnType<typeof world>) => {
    const v = await w.service.view(member, 'run-1')
    if (!v.ok) throw new Error(JSON.stringify(v))
    return v.value.prepared
  }

  it('the meeting that asked for this run, its one mail made before the run ended: in the slot, pressed once in the declared order', async () => {
    const w = one()
    const set = await slotsOf(w)
    expect(set.readiness).toBe('ready')
    expect(set.slots.map(s => [s.slot, s.id, s.state])).toEqual([['deal', 'apr-1', 'ready'], ['thanks', 'outbound_message-1', 'ready']])
    // Asked of the request this very run answered: its まとまり, its plugin and step, when it started.
    expect(w.meetingAsks).toContain('deal-abc123:p:after_meeting:2026-12-20T08:00:00.000Z')
    const r = await w.pressNow()
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(w.calls).toEqual(['claim', `approve:apr-1:${PRESSED_REASON}`, 'send:outbound_message-1'])
  })

  it('left empty when the meeting is not known, the run is someone else\'s or not finished, or the mail was made after it ended', async () => {
    const empty = async (w: ReturnType<typeof world>) => (await slotsOf(w)).slots.find(s => s.slot === 'thanks')
    expect(await empty(one({ thanks: { meetingId: null, mails: [] } }))).toMatchObject({ id: null, state: 'absent' })
    expect(await empty(one({ runBy: 'u2' }))).toMatchObject({ id: null, state: 'absent' })
    const later = one({ thanks: { meetingId: 'meeting-abc123', mails: [{ draft: draft('outbound_message-1'), createdAt: '2026-12-20T09:00:01.000Z' }] } })
    expect(await empty(later)).toMatchObject({ id: null, state: 'absent' })
    const working = one({ runState: 'running' })
    expect((await slotsOf(working)).readiness).toBe('preparing')
    expect(working.meetingAsks).toEqual([])
    // Nothing of it is sent by the press: the deal's change alone goes.
    const r = await later.pressNow()
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(later.calls).toEqual(['claim', `approve:apr-1:${PRESSED_REASON}`])
  })

  it('two mails of the meeting: neither is taken, and the slot says there are several', async () => {
    const w = one({ thanks: { meetingId: 'meeting-abc123', mails: [{ draft: draft('outbound_message-1'), createdAt: BEFORE_END }, { draft: draft('outbound_message-2'), createdAt: BEFORE_END }] } })
    const thanks = (await slotsOf(w)).slots.find(s => s.slot === 'thanks')
    expect(thanks).toMatchObject({ id: null, state: 'absent', absentWhy: 'several' })
    const r = await w.pressNow()
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(w.calls.filter(c => c.startsWith('send:'))).toEqual([])
  })

  it('a run that drafted or rewrote its own mail keeps it: the meeting\'s other mail is not looked for', async () => {
    const w = one({ drafts: [draft('outbound_message-own')] })
    expect((await slotsOf(w)).slots.find(s => s.slot === 'thanks')).toMatchObject({ id: 'outbound_message-own' })
    expect(w.meetingAsks).toEqual([])
  })

  it('a second mail of the meeting made after it was shown: the press starts nothing (the set changed)', async () => {
    const thanks = { meetingId: 'meeting-abc123', mails: [{ draft: draft('outbound_message-1'), createdAt: BEFORE_END }] }
    const w = one({ thanks })
    const shown = await w.hash()
    thanks.mails.push({ draft: draft('outbound_message-2'), createdAt: '2026-12-20T10:00:00.000Z' })
    w.drafts.set('outbound_message-2', draft('outbound_message-2'))
    const r = await w.service.press(member, 'run-1', shown)
    expect(r.ok && r.value.press.outcome).toBe('changed')
    expect(w.calls).toEqual([])
  })

  it('the mail changed, thrown away, or sent from its own card after it was shown: never sent by the set', async () => {
    const edited = one()
    const shownEdited = await edited.hash()
    edited.drafts.set('outbound_message-1', draft('outbound_message-1', { hash: 'sha256:edited' }))
    expect(await edited.service.press(member, 'run-1', shownEdited)).toMatchObject({ ok: true, value: { press: { outcome: 'changed' } } })
    expect(edited.calls).toEqual([])

    const thrown = one()
    const shownThrown = await thrown.hash()
    thrown.drafts.set('outbound_message-1', draft('outbound_message-1', { state: 'discarded' }))
    expect(await thrown.service.press(member, 'run-1', shownThrown)).toMatchObject({ ok: true, value: { press: { outcome: 'changed' } } })
    expect(thrown.calls).toEqual([])

    // Sent on its own card first: the set reads it back as sent, and its press sends only the deal's change.
    const card = one()
    card.drafts.set('outbound_message-1', draft('outbound_message-1', { state: 'sent' }))
    expect((await slotsOf(card)).slots.find(s => s.slot === 'thanks')).toMatchObject({ id: 'outbound_message-1', state: 'sent' })
    const r = await card.pressNow()
    expect(r.ok && r.value.press.slots.map(s => s.state)).toEqual(['sent', 'sent'])
    expect(card.calls).toEqual(['claim', `approve:apr-1:${PRESSED_REASON}`])
  })

  it('pressed again after the mail went: it is sent once (its own record says sent; a second set holding it reads the same)', async () => {
    const w = one()
    expect((await w.pressNow()).ok).toBe(true)
    const again = await w.pressNow()
    expect(again.ok && again.value.press.slots.map(s => s.state)).toEqual(['sent', 'sent'])
    expect(w.calls.filter(c => c.startsWith('send:'))).toEqual(['send:outbound_message-1'])
  })
})
