/**
 * 「確かめて送る」 in a demo: what an AI run prepared for one record, and the one press that sends it, on the practice
 * company. The page draws the app's own card (client/src/features/chat/components/PreparedSetCard.tsx); this file only
 * answers what that card asks, in the server's shapes (server/src/services/prepared-press.ts), by the core's own rules of
 * the press (shared/core/prepared-press.ts, approvals.ts).
 *
 * Nothing leaves the page: a change to the outside service is written in the practice company, and a mail is only marked
 * as gone. `onPress` is told before anything of a press starts, so the page can say it is a demo before the card says
 * 「送りました」.
 *
 * Pure (no Node): the page runs it. What the FDE writes is read in prepared-script.ts.
 */
import { mayApprove, type ApproverSpec } from '../../../shared/core/approvals'
import { parseYen, yenText } from '../../../shared/core/money'
import { pressOutcome, restsOnOf, slotGate, type SlotState } from '../../../shared/core/prepared-press'
import type { ApprovalFieldView, ApprovalView } from '../../../shared/types/approvals'
import type { MailRecipientView, OutboundMailView } from '../../../shared/types/outbound-mail'
import type { PreparedSetView, PressAnswer, PressSlotResult } from '../../../shared/types/prepared-press'
import type { LedgerValue, PluginManifest } from '../contract'
import type { World } from '../world'
import { outsideValue } from './outside-look'

export type PluginStepSend = NonNullable<PluginManifest['steps'][string]['sends']>[number]
/** What the run put in a slot. `null`: an optional one it left empty. */
export type PreparedContent =
  | { kind: 'mail'; to: string[]; cc: string[]; subject: string; body: string }
  | {
    kind: 'operation'; fields: Record<string, LedgerValue>; label: string; service: string
    /** Who gives its OK, by the plugin's mapping (`approval_by`). */
    approver: ApproverSpec; approverLabel: string
    /** The meeting's own words it rests on. */
    quote: string | null
  }
export interface PreparedScript {
  /** The plugin step whose `sends:` it is. */
  step: string
  record: string
  /** Every slot the step declares, in its order. */
  slots: Array<{ send: PluginStepSend; content: PreparedContent | null }>
}

/** What the guide says from the first press on, on every step after it. */
export const NOT_SENT_NOTE = 'デモなので送っていません。カードに「送りました」と出ても、メールも、外のサービスへの書き込みも、どこにも出ていません。'

/** `名前 <address>`, or the address alone. */
export function mailPerson(text: string): { name: string; email: string } | null {
  const [, name, email] = /^(?:(.*?)\s*<)?([^<>]*)>?$/.exec(text.trim()) ?? []
  return email && /^[^\s@]+@[^\s@]+$/.test(email) ? { name: name || email, email } : null
}

/** 64 hex digits that change with the text: the page only compares them (nothing is protected by it). */
function hashOf(value: unknown): string {
  const text = JSON.stringify(value)
  let out = ''
  for (let seed = 0; seed < 8; seed++) {
    let h = 0x811c9dc5 ^ (seed * 0x9e3779b1)
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
    out += (h >>> 0).toString(16).padStart(8, '0')
  }
  return `sha256:${out}`
}

interface SlotNow {
  send: PluginStepSend
  content: PreparedContent | null
  /** What a press made of it; null: not tried yet. */
  became: SlotState | null
  /** The values the card shows as 「いま」: a record that moved on since is not written over. */
  before: Record<string, LedgerValue>
  version: number
  sentAt: string | null
  byPerson: boolean
}
interface SetNow { step: number; runId: string; script: PreparedScript; by: string; slots: SlotNow[]; at: string; pressing: boolean }

export type PreparedPress = { ok: true; step: number; press: PressAnswer } | { ok: false; code: string; error: string }
export type MailPress = { ok: true; step: number; draft: OutboundMailView } | { ok: false; code: string; error: string }

const no = (code: string, error: string) => ({ ok: false as const, code, error })
const NOTHING = no('PREPARED_NOTHING', '（デモ）用意したものがありません')

export function createPreparedSets(deps: {
  world: World
  now: () => string
  viewer: () => string
  /** The address the mails would go from. */
  from: string
  /** A press begins (before anything of it is done, and before the card can say so). */
  onPress: () => void
}) {
  const { world, now, viewer } = deps
  const sets: SetNow[] = []
  const personOf = (id: string) => world.data.people.find(p => p.id === id)
  const recordOf = (id: string) => { const m = world.memberOf(viewer()); const got = m && world.get(m, id); return got && got.ok ? got.value.record : null }
  const idOf = (s: SetNow, i: number): string | null => {
    const { content } = s.slots[i]
    return content === null ? null : `${content.kind === 'mail' ? 'outbound_message' : 'approval'}-demo${String(s.step).padStart(4, '0')}s${i}`
  }
  const hashAt = (s: SetNow, i: number): string | null => (s.slots[i].content === null ? null : hashOf([idOf(s, i), s.slots[i].content, s.slots[i].before]))
  const setHash = (s: SetNow): string => hashOf(s.slots.map((x, i) => [x.send.slot, hashAt(s, i)]))
  const find = (id: string): { set: SetNow; at: number } | null => {
    for (const set of sets) for (let at = 0; at < set.slots.length; at++) if (set.by === viewer() && idOf(set, at) === id) return { set, at }
    return null
  }

  /** Whether the one looking may give this change's OK themselves (approvals.ts, the server's own question). */
  function mayGive(spec: ApproverSpec, by: string): boolean {
    const p = personOf(viewer())
    const role = spec.startsWith('role:') ? spec.slice('role:'.length) : null
    return mayApprove(spec, {
      isRequester: viewer() === by, isDeptManager: p?.deptManager === true, isAdmin: p?.role === 'owner' || p?.role === 'admin',
      holdsRole: role !== null && world.holdsRole('', '', role, viewer()),
    })
  }
  /** Each slot as a press now would meet it (the server's `slotViews`). */
  function states(s: SetNow): Array<SlotState | 'ready'> {
    const sends = s.slots.map(x => x.send)
    const before: SlotState[] = []
    return s.slots.map((x, i) => {
      const back = x.became ?? (x.content === null ? 'absent' : x.content.kind === 'operation' && !mayGive(x.content.approver, s.by) ? 'waiting' : null)
      const gate = back === null ? slotGate(sends, i, before) : null
      const state = back ?? (gate === 'hold' ? 'held' : gate === 'wait' ? 'waiting' : 'ready')
      before.push(state === 'ready' ? 'sent' : state)
      return state
    })
  }
  const view = (s: SetNow): PreparedSetView => {
    const now = states(s)
    // No `step`: 「AI に直してもらう」 needs an AI at work, which a demo has not.
    return {
      runId: s.runId, readiness: 'ready', hash: setHash(s), pressing: null,
      slots: s.slots.map((x, i) => ({ slot: x.send.slot, kind: x.send.kind, id: idOf(s, i), hash: hashAt(s, i), state: now[i] })),
    }
  }

  function draftOf(s: SetNow, at: number): OutboundMailView | null {
    const { content, became, version, sentAt, byPerson } = s.slots[at]
    if (content?.kind !== 'mail') return null
    const people = (list: string[], k: string): MailRecipientView[] => list.flatMap((t, i) => {
      const p = mailPerson(t)
      return p ? [{ ref: `r${hashOf([k, i, t]).slice(-24)}`, email: p.email, name: p.name, source: 'thread', firstTime: false } as MailRecipientView] : []
    })
    return {
      id: idOf(s, at)!, state: became === 'sent' ? 'sent' : 'draft', version, hash: hashAt(s, at)!, channel: 'email', interactionId: null,
      from: deps.from, byMe: true, to: people(content.to, 'to'), cc: people(content.cc, 'cc'), subject: content.subject, body: content.body, bodyDeleted: false,
      linkCount: 0, meetingId: null, bundleId: null, sentAt, providerMessageId: null, lastChangedBy: byPerson ? 'human' : 'ai', wordsBy: byPerson ? 'human' : 'ai', updatedAt: s.at,
    }
  }
  function approvalOf(s: SetNow, at: number): ApprovalView | null {
    const { content, before, became } = s.slots[at]
    const op = s.slots[at].send
    const rec = recordOf(s.script.record)
    if (content?.kind !== 'operation' || op.kind !== 'operation' || !rec) return null
    const def = world.types.get(rec.type)
    const shown = (f: string, v: LedgerValue) => (v === null || v === '' ? '（空）' : outsideValue(def, f, v, id => personOf(id)?.name ?? null))
    const changes = Object.entries(content.fields).map(([field, after]): ApprovalFieldView => {
      const money = def?.fields[field]?.money === true
      const [b, a] = money ? [parseYen(before[field]), parseYen(after)] : [null, null]
      const diff = b !== null && a !== null && a !== b ? parseYen(Math.abs(a - b)) : null
      return {
        field, label: def?.fields[field]?.label ?? field, before: before[field] as ApprovalFieldView['before'], after: after as ApprovalFieldView['after'],
        beforeShown: shown(field, before[field]), afterShown: shown(field, after), changePercent: null,
        mark: money ? 'money' : null, diffShown: diff === null ? null : `${a! > b! ? '+' : '−'}${yenText(diff)}`,
      }
    })
    const role = content.approver.startsWith('role:') ? content.approver.slice('role:'.length) : null
    const pending = became === null
    return {
      id: idOf(s, at)!, state: pending ? 'pending' : became === 'sent' ? 'approved' : 'stale', recordVersion: 1, pluginId: world.manifest.id, operation: op.operation,
      operationLabel: content.label, systemLabel: content.service, recordId: rec.id, recordTitle: rec.title, changes, create: null, similar: null,
      basis: { meetingId: null, meetingTitle: null, quote: content.quote }, precedents: { total: 0, items: [] }, materials: [], proposedReason: null,
      requestedBy: s.by, requestedByAi: true, approver: mayGive(content.approver, s.by) ? s.by : null,
      approverRule: role === null ? content.approver as ApprovalView['approverRule'] : 'role', ...(role === null ? {} : { approverRole: role }), approverRuleLabel: content.approverLabel,
      hash: hashAt(s, at)!, version: 1, createdAt: s.at, viewerMayApprove: pending && mayGive(content.approver, s.by), viewerIsRequester: true, outcome: null,
    }
  }

  /** One slot done: marked before anything is awaited, so nothing goes twice. */
  async function send(s: SetNow, at: number): Promise<{ state: SlotState; code: string | null; error?: string }> {
    const x = s.slots[at]
    x.became = 'sent'
    if (x.content?.kind === 'operation' && x.send.kind === 'operation') {
      const failed = (code: string, error: string) => { x.became = 'not-sent'; return { state: 'not-sent' as const, code, error } }
      const member = world.memberOf(s.by)
      const rec = recordOf(s.script.record)
      if (!member || !rec) return failed('RECORD_NOT_FOUND', '記録が見つかりません')
      if (Object.entries(x.before).some(([f, v]) => ((rec.fields[f] ?? null) as LedgerValue) !== v)) return failed('CHANGED_OUTSIDE', '用意したあとで値が変わったため、書いていません')
      const r = await world.runUpdate(member, { kind: 'ai' }, world.manifest.id, rec.id, x.send.operation, { expectedVersion: rec.version, fields: x.content.fields }, { approved: true })
      if (!r.ok) return failed(String(r.body.code ?? 'REFUSED'), String(r.body.error))
    }
    x.sentAt = now()
    return { state: 'sent', code: null }
  }

  return {
    /** A step of the script is entered: its set is there from now on (once; the latest on a record is the one shown). */
    open(step: number, script: PreparedScript, by: string): void {
      if (sets.some(s => s.step === step)) return
      const fields = recordOf(script.record)?.fields ?? {}
      sets.unshift({
        step, runId: `run-demo${String(step).padStart(4, '0')}`, script, by, at: now(), pressing: false,
        slots: script.slots.map(({ send: declared, content }) => ({
          send: declared, content: structuredClone(content), became: null, version: 1, sentAt: null, byPerson: false,
          before: content?.kind === 'operation' ? Object.fromEntries(Object.keys(content.fields).map(f => [f, (fields[f] ?? null) as LedgerValue])) : {},
        })),
      })
    },
    /** The set of a record, to the one it was prepared for; null: none. */
    of(recordId: string): PreparedSetView | null {
      const s = sets.find(x => x.script.record === recordId && x.by === viewer())
      return s ? view(s) : null
    },
    mail(id: string): OutboundMailView | null { const f = find(id); return f && draftOf(f.set, f.at) },
    approval(id: string): ApprovalView | null { const f = find(id); return f && approvalOf(f.set, f.at) },

    /** What the person changed in the mail's own card: a new text, so a new hash (the set is read again before a press). */
    editMail(id: string, change: { subject?: string; body?: string; toRefs?: string[]; ccRefs?: string[] }): MailPress {
      const f = find(id)
      const draft = f && draftOf(f.set, f.at)
      const slot = f?.set.slots[f.at]
      if (!f || !draft || slot?.content?.kind !== 'mail') return NOTHING
      if (draft.state !== 'draft') return no('NOT_DRAFT', 'もう送ったことになっています')
      if (change.toRefs?.length === 0) return no('NO_RECIPIENT', '宛先を1つは選んでください。')
      // One moved between 宛先 and CC keeps their address: both lists are chosen from everyone on the mail.
      const everyone = [...slot.content.to.map((p, i) => ({ p, ref: draft.to[i].ref })), ...slot.content.cc.map((p, i) => ({ p, ref: draft.cc[i].ref }))]
      const kept = (list: string[], refs?: string[]) => (refs ? everyone.filter(x => refs.includes(x.ref)).map(x => x.p) : list)
      slot.content = {
        ...slot.content, to: kept(slot.content.to, change.toRefs), cc: kept(slot.content.cc, change.ccRefs),
        ...(change.subject !== undefined ? { subject: change.subject } : {}), ...(change.body !== undefined ? { body: change.body } : {}),
      }
      slot.version++
      slot.byPerson = true
      return { ok: true, step: f.set.step, draft: draftOf(f.set, f.at)! }
    },
    /** The mail sent from its own card: not before what it rests on. */
    async sendMail(id: string, hash: string): Promise<MailPress> {
      const f = find(id)
      if (!f || !draftOf(f.set, f.at)) return NOTHING
      const { set, at } = f
      if (set.slots[at].became !== null) return no('NOT_DRAFT', 'もう送ったことになっています')
      if (hash !== hashAt(set, at)) return no('CONTENT_CHANGED', '内容が変わりました。もう一度確かめてください')
      const all = states(set)
      if (restsOnOf(set.slots.map(x => x.send), at).some(j => all[j] === 'ready' || all[j] === 'waiting')) return no('SET_FIRST', '先に確かめる物があります。案件などの記録を開いて、［確かめて送る］から送ってください。')
      deps.onPress()
      await send(set, at)
      return { ok: true, step: set.step, draft: draftOf(set, at)! }
    },

    /** The one press: each slot in its order, by the core's rule of what may go (the server's `press`). */
    async press(runId: string, input: { hash: string; slots: ReadonlyArray<{ slot: string; hash: string | null }> }): Promise<PreparedPress> {
      const s = sets.find(x => x.runId === runId && x.by === viewer())
      if (!s) return NOTHING
      if (s.pressing) return no('PRESS_IN_PROGRESS', 'いま送っています')
      const answer = (list: Array<{ state: SlotState; code: string | null; error?: string }>, outcome?: 'changed'): PreparedPress => ({
        ok: true, step: s.step,
        press: { outcome: outcome ?? pressOutcome(list.map(x => x.state)), slots: s.slots.map((x, i): PressSlotResult => ({ slot: x.send.slot, kind: x.send.kind, id: idOf(s, i), ...list[i] })) },
      })
      // Another text than the one shown starts nothing.
      const same = input.hash === setHash(s) && input.slots.length === s.slots.length && input.slots.every((x, i) => x.slot === s.slots[i].send.slot && x.hash === hashAt(s, i))
      if (!same) return answer(states(s).map(state => ({ state: state === 'ready' ? 'held' : state, code: 'CONTENT_CHANGED' })), 'changed')
      s.pressing = true
      deps.onPress()
      try {
        const out: Array<{ state: SlotState; code: string | null; error?: string }> = []
        // Read again for each: what an earlier slot became decides the next.
        for (let i = 0; i < s.slots.length; i++) {
          const state = states(s)[i]
          out.push(state === 'ready' ? await send(s, i) : { state, code: null })
        }
        return answer(out)
      } finally { s.pressing = false }
    },
  }
}
export type PreparedSets = ReturnType<typeof createPreparedSets>
