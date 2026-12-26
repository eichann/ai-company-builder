/**
 * 「承認のお願い」 in a demo: what waits for someone's OK on the practice company, and their one press. The page draws the
 * app's own card (client/src/features/chat/components/ApprovalCard.tsx); this file only answers what that card asks, in
 * the server's shapes (server/src/services/approvals.ts).
 *
 * Two places make a request, and both are answered here: a plugin's screen (`approvals.request`, kept by the practice
 * company) and a slot of 「確かめて送る」 that waits for someone else (prepared.ts). Who may approve is the core's rule over
 * the plugin's mapping (`approverOfRequest`), never the script's.
 *
 * Nothing leaves the page: an OK writes in the practice company. `onPress` is told before anything of a press starts.
 *
 * Pure (no Node): the page runs it. `approval:` of a script is read in approvals-script.ts.
 */
import { APPROVER_LABELS, approvalReasonProblem, type ApproverSpec } from '../../../shared/core/approvals'
import { parseYen, yenText } from '../../../shared/core/money'
import { approverFor, closingFieldsOf, type PolicyPlugin } from '../../../shared/core/plugin-policies'
import type { AcbValue } from '../../../shared/core/plugin-values'
import { CONTENT_CHANGED_TEXT, type ApprovalFieldView, type ApprovalView } from '../../../shared/types/approvals'
import type { DecideItemView } from '../../../shared/types/decide-list'
import type { LedgerValue } from '../contract'
import type { World } from '../world'
import { outsideValue } from './outside-look'

/** The app's own button on the card. */
export const APPROVE_BUTTON = '承認する'

/** What the script says of an approver's step. */
export interface ApprovalScript {
  /** The record whose waiting request is opened. */
  record: string
  /** The approver's words, put in the card's 理由 (the app takes no OK without them). */
  reason: string
}

/** 64 hex digits that change with the text: the page only compares them (nothing is protected by it). */
export function hashOf(value: unknown): string {
  const text = JSON.stringify(value)
  let out = ''
  for (let seed = 0; seed < 8; seed++) {
    let h = 0x811c9dc5 ^ (seed * 0x9e3779b1)
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
    out += (h >>> 0).toString(16).padStart(8, '0')
  }
  return `sha256:${out}`
}

/** Who approves a change a person asked for from a screen, as the server decides it (plugin-operation-approvals.ts). */
export function approverOfRequest(plugin: PolicyPlugin): (operation: string, fields: Record<string, LedgerValue>, current: Record<string, LedgerValue>) => ApproverSpec {
  return (operation, fields, current) => approverFor(plugin.manifest, plugin.mapping, operation, fields as Record<string, AcbValue>,
    closingFieldsOf(plugin, operation, Object.keys(fields), { asked: fields as Record<string, AcbValue>, current: current as Record<string, AcbValue> }))
}

/** One request, whoever keeps it. */
export interface AskedChange {
  id: string
  state: 'pending' | 'approved' | 'stale'
  recordId: string
  operation: string
  fields: Record<string, LedgerValue>
  /** The values when it was asked: what the card shows as before. */
  before: Record<string, LedgerValue>
  approver: ApproverSpec
  requestedBy: string
  requestedByAi: boolean
  /** The meeting's own words (an AI's), or null. */
  quote: string | null
  /** The one who asked's own words, the approver's draft. */
  note: string | null
  at: string
  outcome: { by: string; at: string; note: string | null } | null
  /** What the card shows, as one mark: an OK of another text than this is refused. */
  hash: string
  /** The one who asked gives its OK by 「確かめて送る」's one press, not on this card. */
  inSet?: boolean
}

/** The changes asked for from the plugin's own screen, which the practice company keeps. */
export const askedFromScreen = (world: World): AskedKeeper => ({
  asked: () => world.approvalRequests().flatMap((r): AskedChange[] => {
    const fields = r.input.fields
    if (r.recordId === null || typeof fields !== 'object' || fields === null || Array.isArray(fields)) return []
    return [{
      id: r.id, state: r.state, recordId: r.recordId, operation: r.operation, fields: fields as Record<string, LedgerValue>, before: r.before, approver: r.approver ?? 'dept_manager',
      requestedBy: r.requestedBy, requestedByAi: false, quote: null, note: typeof r.input.note === 'string' && r.input.note.trim() !== '' ? r.input.note : null, at: r.requestedAt, outcome: r.outcome,
      hash: hashOf([r.id, r.operation, fields, r.before]),
    }]
  }),
  async approve(id, by, reason) {
    const r = await world.approveRequest(id, by, reason)
    return r.ok ? { ok: true } : { ok: false, code: String(r.body.code ?? 'REFUSED'), error: String(r.body.error) }
  },
})

/** The request as the one looking sees it; null: they do not read its record. */
export function approvalViewOf(world: World, a: AskedChange, viewer: string, service: string): ApprovalView | null {
  const member = world.memberOf(viewer)
  const got = member && world.get(member, a.recordId)
  if (!got || !got.ok) return null
  const { record } = got.value
  const def = world.types.get(record.type)
  const shown = (f: string, v: LedgerValue) => (v === null || v === '' ? '（空）' : outsideValue(def, f, v, id => world.data.people.find(p => p.id === id)?.name ?? null))
  const changes = Object.entries(a.fields).map(([field, after]): ApprovalFieldView => {
    const before = a.before[field] ?? null
    const money = def?.fields[field]?.money === true
    const [b, n] = money ? [parseYen(before), parseYen(after)] : [null, null]
    const diff = b !== null && n !== null && n !== b ? parseYen(Math.abs(n - b)) : null
    return {
      field, label: def?.fields[field]?.label ?? field, before: before as ApprovalFieldView['before'], after: after as ApprovalFieldView['after'],
      beforeShown: shown(field, before), afterShown: shown(field, after), changePercent: null,
      mark: money ? 'money' : null, diffShown: diff === null ? null : `${n! > b! ? '+' : '−'}${yenText(diff)}`,
    }
  })
  const role = a.approver.startsWith('role:') ? a.approver.slice('role:'.length) : null
  const { manifest } = world
  return {
    id: a.id, state: a.state, recordVersion: 1, pluginId: manifest.id, operation: a.operation,
    operationLabel: manifest.operations[a.operation]?.label ?? a.operation, systemLabel: service, recordId: record.id, recordTitle: record.title, changes, create: null, similar: null,
    basis: { meetingId: null, meetingTitle: null, quote: a.quote }, precedents: { total: 0, items: [] }, materials: [], proposedReason: a.note,
    requestedBy: a.requestedBy, requestedByAi: a.requestedByAi, approver: world.mayGiveOk(a.approver, a.requestedBy, a.requestedBy) ? a.requestedBy : world.okGivers(a.approver, a.requestedBy)[0] ?? null,
    approverRule: role === null ? a.approver as ApprovalView['approverRule'] : 'role', ...(role === null ? {} : { approverRole: role }),
    approverRuleLabel: role === null ? APPROVER_LABELS[a.approver as keyof typeof APPROVER_LABELS] : manifest.roles?.[role]?.label ?? role,
    hash: a.hash, version: 1, createdAt: a.at, viewerMayApprove: a.state === 'pending' && world.mayGiveOk(a.approver, a.requestedBy, viewer),
    viewerIsRequester: a.requestedBy === viewer, outcome: a.outcome && { ...a.outcome, onBehalfOf: null, resultOperationId: null },
  }
}

/** Where requests are kept: the practice company's own (a screen's), and 「確かめて送る」's (prepared.ts). */
export interface AskedKeeper {
  asked: () => AskedChange[]
  /** The OK given: the change written once, as the one who asked. */
  approve: (id: string, by: string, reason: string) => Promise<{ ok: true } | { ok: false; code: string; error: string }>
}
export type ApprovalPress = { ok: true; approval: ApprovalView } | { ok: false; code: string; error: string; approval?: ApprovalView }

export function createDemoApprovals(deps: { world: World; viewer: () => string; service: string; keepers: AskedKeeper[]; onPress: () => void }) {
  const { world, viewer } = deps
  const all = () => deps.keepers.flatMap(keeper => keeper.asked().map(a => ({ a, keeper })))
  const view = (a: AskedChange) => approvalViewOf(world, a, viewer(), deps.service)
  /** Its people alone see a request (approval-access.ts `involvedIn`): who asked, and who may approve it. */
  const nameOf = (id: string) => world.data.people.find(p => p.id === id)?.name ?? '—'
  const mine = (a: AskedChange) => a.requestedBy === viewer() || world.mayGiveOk(a.approver, a.requestedBy, viewer())
  const byTheSet = (a: AskedChange) => a.inSet === true && a.requestedBy === viewer()
  const find = (id: string) => all().find(x => x.a.id === id && mine(x.a)) ?? null
  const of = (id: string): ApprovalView | null => { const f = find(id); return f && view(f.a) }
  /** What the one looking may approve now, newest first. */
  const waiting = (): ApprovalView[] => all().flatMap(({ a }) => { const v = mine(a) && !byTheSet(a) ? view(a) : null; return v?.viewerMayApprove ? [v] : [] }).reverse().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const busy = new Set<string>()
  return {
    of,
    /** The request a step opens: the newest one waiting for the one looking, else the newest they see (already approved, or someone else's to approve). */
    on: (recordId: string): ApprovalView | null => waiting().find(v => v.recordId === recordId)
      ?? all().flatMap(({ a }) => { const v = a.recordId === recordId && mine(a) && !byTheSet(a) ? view(a) : null; return v ? [v] : [] }).at(-1) ?? null,
    /** Who gives the OK of what waits on a record, by name (what a script that opened it for someone else is told). */
    whoMay: (recordId: string): string[] => [...new Set(all().filter(({ a }) => a.recordId === recordId && a.state === 'pending' && !a.inSet).flatMap(({ a }) => world.okGivers(a.approver, a.requestedBy)))].map(nameOf),
    /** The fields of a record whose outside write waits for someone's OK (the 「外のサービスでの見え方」 says so). */
    waitingFields: (recordId: string): Set<string> => new Set(all().filter(({ a }) => a.recordId === recordId && a.state === 'pending' && !a.inSet).flatMap(({ a }) => Object.keys(a.fields))),
    /** Their rows of 決めること (decide-list.ts). */
    rows: (): DecideItemView[] => waiting().map(v => ({ key: `record:${v.id}`, kind: 'approval', recordId: v.id, recordType: 'approval', title: v.recordTitle ? `${v.recordTitle}：${v.operationLabel}` : v.operationLabel, at: v.createdAt, due: null })),
    async approve(id: string, hash: string, reason: string): Promise<ApprovalPress> {
      const f = find(id)
      if (!f) return { ok: false, code: 'APPROVAL_NOT_FOUND', error: '（デモ）見本にないお願いです' }
      const no = (code: string, error: string): ApprovalPress => { const v = of(id); return { ok: false, code, error, ...(v ? { approval: v } : {}) } }
      if (!world.mayGiveOk(f.a.approver, f.a.requestedBy, viewer())) return no('NOT_APPROVER', 'この承認のお願いを承認できるのは、決められた人だけです')
      if (byTheSet(f.a)) return no('SET_FIRST', 'デモでは、このカードからは押せません。記録の画面の［確かめて送る］から押してください。')
      const problem = approvalReasonProblem(reason)
      if (problem) return no('REASON_REQUIRED', problem)
      if (f.a.state !== 'pending' || busy.has(id)) return no('NOT_PENDING', 'このお願いはもう決まっています')
      if (hash !== f.a.hash) return no('CONTENT_CHANGED', CONTENT_CHANGED_TEXT)
      busy.add(id)
      deps.onPress()
      try {
        const r = await f.keeper.approve(id, viewer(), reason)
        if (!r.ok) return no(r.code, r.error)
        return { ok: true, approval: of(id)! }
      } finally { busy.delete(id) }
    },
  }
}
export type DemoApprovals = ReturnType<typeof createDemoApprovals>
