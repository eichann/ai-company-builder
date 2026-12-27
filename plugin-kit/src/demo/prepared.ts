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
import type { ApproverSpec } from '../../../shared/core/approvals'
import { pressOutcome, restsOnOf, slotGate, type SlotState } from '../../../shared/core/prepared-press'
import type { DecideItemView } from '../../../shared/types/decide-list'
import type { MailRecipientView, OutboundMailView } from '../../../shared/types/outbound-mail'
import type { PreparedSetView, PressAnswer, PressOvertaken, PressSlotResult } from '../../../shared/types/prepared-press'
import type { LedgerValue, PluginManifest } from '../contract'
import type { World } from '../world'
import { hashOf, type AskedChange, type AskedKeeper } from './approvals'

export type PluginStepSend = NonNullable<PluginManifest['steps'][string]['sends']>[number]
/** What the run put in a slot. `null`: an optional one it left empty. */
export type PreparedContent =
  | { kind: 'mail'; to: string[]; cc: string[]; subject: string; body: string }
  | {
    kind: 'operation'; fields: Record<string, LedgerValue>
    /** Who gives its OK, by the plugin's mapping (`approval_by`). */
    approver: ApproverSpec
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
export const NOT_SENT_NOTE = 'デモなので送っていません。「送りました」「なりました」と出ても、メールも外のサービスへの書き込みも、出ていません。'

/** `名前 <address>`, or the address alone. */
export function mailPerson(text: string): { name: string; email: string } | null {
  const [, name, email] = /^(?:(.*?)\s*<)?([^<>]*)>?$/.exec(text.trim()) ?? []
  return email && /^[^\s@]+@[^\s@]+$/.test(email) ? { name: name || email, email } : null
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
  /** Another person's OK of it, from their own card. */
  outcome: AskedChange['outcome']
}
type RecordNow = Extract<ReturnType<World['get']>, { ok: true }>['value']['record']
type ActionNow = NonNullable<ReturnType<World['types']['get']>>['actions'][string]
interface SetNow { step: number; runId: string; script: PreparedScript; by: string; slots: SlotNow[]; at: string; pressing: boolean }

export type PreparedPress = { ok: true; step: number; press: PressAnswer } | { ok: false; code: string; error: string }
export type MailPress = { ok: true; step: number; draft: OutboundMailView } | { ok: false; code: string; error: string }

interface SlotTry { state: SlotState; code: string | null; error?: string; overtaken?: PressOvertaken }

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

  /** Whether the one it was prepared for gives this change's OK by the one press; else it waits for the other person's own. */
  const byThePress = (s: SetNow, spec: ApproverSpec) => world.mayGiveOk(spec, s.by, s.by)
  /** Each slot as a press now would meet it (the server's `slotViews`). */
  function states(s: SetNow): Array<SlotState | 'ready'> {
    const sends = s.slots.map(x => x.send)
    const before: SlotState[] = []
    return s.slots.map((x, i) => {
      const back = x.became ?? (x.content === null ? 'absent' : x.content.kind === 'operation' && !byThePress(s, x.content.approver) ? 'waiting' : null)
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

  const afterSentView = (s: SetNow): Pick<OutboundMailView, 'afterSent'> => {
    const m = afterSentOf(s)
    return m ? { afterSent: { record: m.record.title, action: m.def.label, state: (m.def.to && world.types.get(m.record.type)?.stateLabels?.[m.def.to]) || null } } : {}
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
      ...afterSentView(s),
    }
  }
  /** A change of a set as the 「承認のお願い」 it is (approvals.ts); null: that slot asks nobody. */
  function askedOf(s: SetNow, at: number): AskedChange | null {
    const { content, before, became, outcome } = s.slots[at]
    const op = s.slots[at].send
    if (content?.kind !== 'operation' || op.kind !== 'operation') return null
    return {
      id: idOf(s, at)!, state: became === null ? 'pending' : became === 'sent' ? 'approved' : 'stale', recordId: s.script.record, operation: op.operation,
      fields: content.fields, before, approver: content.approver, requestedBy: s.by, requestedByAi: true, quote: content.quote, note: null, at: s.at, outcome,
      hash: hashAt(s, at)!, inSet: byThePress(s, content.approver),
    }
  }

  /**
   * What became of each field of a change whose record moved on since it was prepared (the server's `overtakenOf`): the
   * presser's own newest value (their write, or one they gave the OK to), what it would have written, or neither. Null when neither explains it (someone else's change).
   */
  function overtakenOf(s: SetNow, x: SlotNow, now: Record<string, unknown>, by: string): PressOvertaken | null {
    if (x.content?.kind !== 'operation') return null
    const own = (f: string) => {
      const last = [...world.ledgerOf(s.script.record)].reverse().find(e => e.changes.some(c => c.field === f))
      const wrote = last && world.operationsOn(s.script.record).find(o => o.recordVersion === last.version)
      return now[f] !== x.before[f] && !!wrote && ((wrote.actorKind === 'person' && wrote.actorId === by) || wrote.approvedBy === by)
    }
    const fields = Object.entries(x.content.fields)
    const mine = fields.filter(([f]) => own(f))
    const rest = fields.filter(([f]) => !own(f))
    const left = rest.filter(([f, v]) => now[f] !== v)
    if (mine.length === 0 && left.length > 0) return null
    const label = (f: string) => world.types.get(world.record(s.script.record)?.type ?? '')?.fields[f]?.label ?? f
    const labels = (list: typeof fields) => list.map(([f]) => label(f))
    return { mine: labels(mine), same: labels(rest.filter(r => !left.includes(r))), left: labels(left) }
  }

  /** What the mail of the set moves with it (the step's `on_sent`), while its record is still where the step prepared it. */
  function afterSentOf(s: SetNow): { action: string; record: RecordNow; def: ActionNow } | null {
    const step = world.manifest.steps[s.script.step]
    const record = step?.onSent ? recordOf(s.script.record) : null
    const def = record && step?.onSent ? world.types.get(record.type)?.actions[step.onSent] : undefined
    return record && def && step?.onSent && record.state === step.for?.state ? { action: step.onSent, record, def } : null
  }
  async function moveOn(s: SetNow): Promise<void> {
    const [m, member] = [afterSentOf(s), world.memberOf(s.by)]
    if (m && member) await world.act(member, { kind: 'human' }, m.record.id, m.action, { expectedVersion: m.record.version, note: 'メールを送ったので進めました' })
  }

  /** One slot done by who pressed: marked before anything is awaited, so nothing goes twice. */
  async function send(s: SetNow, at: number, by: string): Promise<SlotTry> {
    const x = s.slots[at]
    x.became = 'sent'
    if (x.content?.kind === 'operation' && x.send.kind === 'operation') {
      const failed = (code: string, error: string) => { x.became = 'not-sent'; return { state: 'not-sent' as const, code, error } }
      const member = world.memberOf(s.by)
      const rec = recordOf(s.script.record)
      if (!member || !rec) return failed('RECORD_NOT_FOUND', '記録が見つかりません')
      const values = Object.fromEntries(Object.keys(x.before).map(f => [f, (rec.fields[f] ?? null) as LedgerValue]))
      if (Object.entries(x.before).some(([f, v]) => values[f] !== v)) {
        const overtaken = overtakenOf(s, x, values, by)
        return { ...failed('CHANGED_OUTSIDE', '用意したあとで値が変わったため、書いていません'), ...(overtaken ? { overtaken } : {}) }
      }
      const r = await world.runUpdate(member, { kind: 'ai' }, world.manifest.id, rec.id, x.send.operation, { expectedVersion: rec.version, fields: x.content.fields }, { approvedBy: by })
      if (!r.ok) return failed(String(r.body.code ?? 'REFUSED'), String(r.body.error))
    }
    x.sentAt = now()
    if (x.content?.kind === 'mail') await moveOn(s)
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
          send: declared, content: structuredClone(content), became: null, version: 1, sentAt: null, byPerson: false, outcome: null,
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
    /** Their rows of 決めること: a set still to press is one row that opens its record (client/shared/decide-inbox.ts). */
    rows: (): DecideItemView[] => sets.flatMap((s, n): DecideItemView[] => {
      const record = recordOf(s.script.record)
      const count = states(s).filter(x => x === 'ready').length
      if (s.by !== viewer() || !record || count === 0 || sets.findIndex(x => x.script.record === s.script.record && x.by === s.by) !== n) return []
      const own = s.slots.some((x, i) => x.send.kind === 'operation' && states(s)[i] === 'ready') ? { kind: 'approval' as const } : { kind: 'came_back' as const, back: 'draft_ready' as const }
      return [{ ...own, key: `record:${record.id}`, recordId: record.id, recordType: record.type, title: record.title, at: s.at, due: null, set: { key: `set:${s.runId}`, recordId: record.id, title: record.title, count } }]
    }),
    /** Its changes as 「承認のお願い」, for whoever gives their OK (approvals.ts); an OK given there does that change alone. */
    asks: {
      asked: () => sets.flatMap(s => s.slots.flatMap((_x, i) => askedOf(s, i) ?? [])),
      async approve(id, by, reason) {
        for (const s of sets) for (let i = 0; i < s.slots.length; i++) {
          if (askedOf(s, i)?.id !== id) continue
          const r = await send(s, i, by)
          s.slots[i].outcome = { by, at: now(), note: reason }
          return r.state === 'sent' ? { ok: true } : { ok: false, code: r.code ?? 'REFUSED', error: r.error ?? '書けませんでした' }
        }
        return { ok: false, code: 'APPROVAL_NOT_FOUND', error: '（デモ）見本にないお願いです' }
      },
    } satisfies AskedKeeper,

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
      await send(set, at, set.by)
      return { ok: true, step: set.step, draft: draftOf(set, at)! }
    },

    /** The one press: each slot in its order, by the core's rule of what may go (the server's `press`). */
    async press(runId: string, input: { hash: string; slots: ReadonlyArray<{ slot: string; hash: string | null }> }): Promise<PreparedPress> {
      const s = sets.find(x => x.runId === runId && x.by === viewer())
      if (!s) return NOTHING
      if (s.pressing) return no('PRESS_IN_PROGRESS', 'いま送っています')
      const answer = (list: SlotTry[], outcome?: 'changed'): PreparedPress => ({
        ok: true, step: s.step,
        press: { outcome: outcome ?? pressOutcome(list.map(x => x.state), list.map(x => x.overtaken?.left.length === 0)), slots: s.slots.map((x, i): PressSlotResult => ({ slot: x.send.slot, kind: x.send.kind, id: idOf(s, i), ...list[i] })) },
      })
      // Another text than the one shown starts nothing.
      const same = input.hash === setHash(s) && input.slots.length === s.slots.length && input.slots.every((x, i) => x.slot === s.slots[i].send.slot && x.hash === hashAt(s, i))
      if (!same) return answer(states(s).map(state => ({ state: state === 'ready' ? 'held' : state, code: 'CONTENT_CHANGED' })), 'changed')
      s.pressing = true
      deps.onPress()
      try {
        const out: SlotTry[] = []
        // Read again for each: what an earlier slot became decides the next.
        for (let i = 0; i < s.slots.length; i++) {
          const state = states(s)[i]
          out.push(state === 'ready' ? await send(s, i, s.by) : { state, code: null })
        }
        return answer(out)
      } finally { s.pressing = false }
    },
  }
}
export type PreparedSets = ReturnType<typeof createPreparedSets>
