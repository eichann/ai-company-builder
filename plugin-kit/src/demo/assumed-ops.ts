/**
 * DEMO ONLY — operations a plugin's screen would need that ACB does not have, played over the sample company so a
 * demo shows the whole flow before they are built (and so it is seen which of them are really needed).
 *
 * They are no contract: nothing in the app, the server or `shared/` knows them. The real app answers each one
 * UNKNOWN_OP, and so does the fake bridge unless a demo script brings a `world:` file (tests/assumed-ops.test.ts).
 * Their names name no business: what a record is linked to, what changed on it, how its approvals stand. Each asks
 * the same gate as the others (a record the person reads, a field the plugin hands its screen; one refusal), and
 * decides nothing by itself: a field is corrected here only where the declaration says `auto`
 * (`field_policy_defaults`) — anything else stays an approval request. Sending and approving are never among them.
 */
import { PLUGIN_BRIDGE_REFUSED, roleOfWho, type PluginBridgeAnswer } from '../contract'
import type { World, WorldEntry } from '../world'

/** Each assumed op: what it is for, its arguments, its answer (the list the demo's pull request reports). */
export const ASSUMED_OPS = {
  'records.linked': { about: 'What is linked to a record (meetings, mails, tasks, decisions): name, day and state only. The content opens in ACB (ui.open).', args: '{ recordId }', answer: '{ items: [{ id, kind, kindLabel, title, at, state, stateLabel }] }' },
  'records.history': { about: 'What changed on the plugin\'s records: before and after, who, why, and whether it reached the outside system.', args: '{ recordId? }', answer: '{ changes: [{ id, recordId, field, before, after, by, byName, how, at, reason?, quote?, sourceId?, outside: [{ label, state, at }], undone?: { by, at } }] }, newest first' },
  'records.correct': { about: 'Correct one field whose policy is auto, in ACB and in the outside system.', args: '{ recordId, field, value, expectedVersion }', answer: '{ version }' },
  'records.undo': { about: 'Take one change back to what it was before.', args: '{ changeId }', answer: '{ version }' },
  'approvals.status': { about: 'How the approvals asked for a record stand, and who would be asked (a screen cannot name a role\'s holders otherwise).', args: '{ recordId }', answer: '{ approvals: [{ id, operation, state, input, waitingFor: [name], askedAt, byName?, at?, note? }], approvers: { operation: [name] } }, newest first' },
  'changes.since': { about: 'Which records changed since the screen last read (no content: it reads them again).', args: '{ after? }', answer: '{ seq, recordIds, retryAfterMs }' },
  'documents.read': { about: 'The documents the plugin\'s steps made for a record, to read inside the screen.', args: '{ recordId }', answer: '{ documents: [{ id, kind, title, madeAt, blocks: [{ id, kind, …, before?, changedAt? }] }] }' },
  'outside.open': { about: 'Open the record where the outside systems show it (here a demo-only look at them).', args: '{ recordId }', answer: '{ opened }' },
  'me.person': { about: 'Who is looking (id and name), so a screen can put the person\'s own work first.', args: '{}', answer: '{ id, name }' },
  'consult.open': { about: 'Open ACB\'s consultation with words already typed and the part they are about; the person sends them.', args: '{ recordId, text, documentId?, blockId? }', answer: '{ opened }' },
} as const
export type AssumedOp = keyof typeof ASSUMED_OPS
export const isAssumedOp = (op: unknown): op is AssumedOp => typeof op === 'string' && Object.prototype.hasOwnProperty.call(ASSUMED_OPS, op)

export interface DocumentBlock { id: string; kind: string; [k: string]: unknown }
/** A document of the demo: `short` of a block is the wording the consult's edit puts in its place (never handed out). */
export interface DemoDocument { id: string; kind: string; title: string; blocks: DocumentBlock[] }
export interface SeedChange { recordId: string; field: string; before: unknown; after: unknown; by: string; at: string; reason?: string; quote?: string; sourceId?: string }
/** The demo script's `world:` file: what happened before the demo starts, and the documents its runs make. */
export interface AssumedSeed {
  /** The outside systems the auto fields are kept in step with, as the members call them. */
  outside: OutsideSystem[]
  /** The sample's own page that shows how they would look (a file beside the script; the demo hands it `outsideOf`). */
  look?: string
  /** One entry of ACB's お知らせ that moves on (the demo's page puts it into the real 受け箱): its words at each point. */
  notice: Array<{ recordId: string; title: string; kind: string; text: string }>
  changes: SeedChange[]
  documents: Record<string, DemoDocument>
  /** Documents already there: name in `documents` → the record. */
  made: Array<{ document: string; recordId: string; at: string }>
}

export interface OutsideSystem { label: string; fields: string[] }
/** One cell of an outside system as it stands there now (an ACB change reaches it a moment later). */
export interface OutsideCell { value: unknown; changedAt: string | null; writing: boolean }

/** What one outside system holds of the records of a type now. */
export interface OutsideHeld { label: string; rows: Array<{ id: string; title: string; fields: Record<string, OutsideCell & { label: string }> }> }

export interface Pointed { recordId: string; documentId: string; blockId: string }
export interface AssumedGate { viewer: string; readable(recordId: unknown): { id: string; type: string; version: number } | null; hands(type: string, field: string): boolean }
export interface AssumedHost {
  now(): string
  /** Run later (the outside system's answer takes a moment). */
  later(fn: () => void, ms: number): void
  /** Open the core's consultation with these words typed. */
  openConsult?(text: string): void
  /** Show the outside systems' side of a record. */
  openOutside?(recordId: string): void
  /** Something the demo's page itself draws changed (an approval waits, was decided). */
  onChange?(): void
}

/** How a change came: a step of the AI, a person's action, a correction in place, or what an approval let through. */
type How = 'step' | 'action' | 'corrected' | 'approved'
type Change = SeedChange & { id: string; how: How; outside: Array<{ label: string; state: 'writing' | 'written'; at: string }>; undone?: { by: string; at: string } }
export const CHANGES_POLL_MS = 400
const OUTSIDE_MS = [1200, 2400]

const ok = (data: unknown): PluginBridgeAnswer => ({ ok: true, data })
const no = (code: string, message: string): PluginBridgeAnswer => ({ ok: false, error: { code, message } })
const refuse = (): PluginBridgeAnswer => no(PLUGIN_BRIDGE_REFUSED.code, PLUGIN_BRIDGE_REFUSED.error)
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const only = (a: Record<string, unknown>, keys: string[]) => Object.keys(a).every(k => keys.includes(k))

export function createAssumedOps(world: World, seed: AssumedSeed, host: AssumedHost) {
  let seq = 0
  let changeSeq = 0
  const changed: Array<{ seq: number; recordId: string }> = []
  const history: Change[] = []
  const documents = new Map<string, Array<DemoDocument & { madeAt: string }>>()
  const decided = new Map<string, { by: string; at: string; note?: string }>()
  let pointed: Pointed | null = null

  const touch = (recordId: string) => { changed.push({ seq: ++seq, recordId }); host.onChange?.() }
  /** What each outside system holds where it differs from the record or was changed in this story. */
  const outsideCells = new Map<string, OutsideCell>()
  const cellKey = (system: string, recordId: string, field: string) => [system, recordId, field].join('\n')
  /** The outside systems' copy of a change, each written a moment later. */
  const mirror = (c: Change, from: unknown, to: unknown) => {
    c.outside = seed.outside.filter(o => o.fields.includes(c.field)).map((o, i) => {
      const cell: OutsideCell = { value: outsideCells.get(cellKey(o.label, c.recordId, c.field))?.value ?? from, changedAt: null, writing: true }
      const copy = { label: o.label, state: 'writing' as 'writing' | 'written', at: host.now() }
      outsideCells.set(cellKey(o.label, c.recordId, c.field), cell)
      host.later(() => {
        // A later change of the same field is the one that lands.
        if (outsideCells.get(cellKey(o.label, c.recordId, c.field)) === cell) Object.assign(cell, { value: to, changedAt: copy.at, writing: false })
        copy.state = 'written'
        touch(c.recordId)
      }, OUTSIDE_MS[i] ?? 2400)
      return copy
    })
  }
  const add = (c: SeedChange, how: How): Change => { const made: Change = { ...c, how, outside: [], id: `change-${String(++changeSeq).padStart(4, '0')}` }; history.unshift(made); return made }

  for (const c of seed.changes) {
    const made = add(c, 'step')
    made.outside = seed.outside.filter(o => o.fields.includes(c.field)).map(o => {
      outsideCells.set(cellKey(o.label, c.recordId, c.field), { value: c.after, changedAt: c.at, writing: false })
      return { label: o.label, state: 'written' as const, at: c.at }
    })
  }
  const keep = (c: SeedChange, how: How) => mirror(add(c, how), c.before, c.after)
  const make = (name: string, recordId: string, at = host.now()): string | null => {
    const doc = seed.documents[name]
    const rec = world.record(recordId)
    if (!doc || !rec) return `文書「${name}」がありません`
    // {{field}} is the record's value when the document was made; {{field:man}} the same in 万円.
    const fill = (s: string) => s.replace(/\{\{([a-z][a-z0-9_]*)(:man)?\}\}/g, (_m, f: string, man?: string) => { const v = rec.fields?.[f]; return v == null ? '' : man ? `${(Number(v) / 10_000).toLocaleString('ja-JP')}万円` : String(v) })
    const filled = JSON.parse(JSON.stringify(doc), (_k, v: unknown) => (typeof v === 'string' ? fill(v) : v)) as DemoDocument
    documents.set(recordId, [...(documents.get(recordId) ?? []).filter(d => d.id !== doc.id), { ...filled, madeAt: at }])
    touch(recordId)
    return null
  }
  for (const m of seed.made) make(m.document, m.recordId, m.at)

  /** Every change an action wrote, from the sample company itself. */
  world.onEntry((recordId, entry: WorldEntry) => {
    for (const c of entry.changes) if (c.field !== 'state') keep({ recordId, field: c.field, before: c.before, after: c.after, by: entry.by, at: entry.at }, entry.by === 'ai' ? 'step' : 'action')
    touch(recordId)
  })

  /** A person's name without what the sample adds in brackets. */
  const nameOf = (id: string) => (world.data.people.find(p => p.id === id)?.name ?? id).replace(/（.*）$/, '')
  const auto = (field: string) => world.manifest.fieldPolicyDefaults[field] === 'auto'
  const stale = () => no('VERSION_CONFLICT', 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください')

  function call(op: AssumedOp, a: Record<string, unknown>, gate: AssumedGate): PluginBridgeAnswer {
    const record = a.recordId === undefined ? null : gate.readable(a.recordId)
    if (a.recordId !== undefined && !record) return refuse()
    switch (op) {
      case 'records.linked': {
        if (!record || !only(a, ['recordId'])) return refuse()
        const member = world.memberOf(gate.viewer)!
        const got = world.get(member, record.id)
        const items = (got.ok ? got.value.links : []).flatMap(l => {
          const r = l.record
          const t = r && world.typeOf(member, r.type)
          const at = r && ['meeting_at', 'occurred_at', 'sent_at', 'due'].map(f => r.fields[f]).find(v => typeof v === 'string')
          return r && t ? [{ id: r.id, kind: r.type, kindLabel: t.label, title: r.title, at: at ?? null, state: r.state, stateLabel: (r.state && t.stateLabels?.[r.state]) || null }] : []
        })
        return ok({ items: items.sort((x, y) => String(y.at ?? '').localeCompare(String(x.at ?? ''))) })
      }
      case 'records.history': {
        if (!only(a, ['recordId'])) return refuse()
        const changes = history.filter(c => { const r = gate.readable(c.recordId); return !!r && (!record || c.recordId === record.id) && gate.hands(r.type, c.field) })
        return ok({ changes: changes.slice(0, 50).map(c => ({ ...structuredClone(c), byName: c.by === 'ai' ? 'AI' : nameOf(c.by), ...(c.undone ? { undone: { ...c.undone, byName: nameOf(c.undone.by) } } : {}) })) })
      }
      case 'records.correct': {
        if (!record || !only(a, ['recordId', 'field', 'value', 'expectedVersion']) || typeof a.field !== 'string' || !gate.hands(record.type, a.field)) return refuse()
        if (!auto(a.field)) return no('NEEDS_APPROVAL', 'この欄は、承認のお願いを通してだけ変えられます')
        if (a.expectedVersion !== record.version) return stale()
        const before = world.record(record.id)?.fields?.[a.field] ?? null
        const problem = world.write(record.id, a.field, a.value)
        if (problem) return no('BAD_VALUE', problem)
        if (before !== a.value) keep({ recordId: record.id, field: a.field, before, after: a.value, by: gate.viewer, at: host.now() }, 'corrected')
        touch(record.id)
        return ok({ version: gate.readable(record.id)!.version })
      }
      case 'records.undo': {
        const c = history.find(x => x.id === a.changeId)
        const r = c && gate.readable(c.recordId)
        if (!c || !r || !only(a, ['changeId']) || !gate.hands(r.type, c.field)) return refuse()
        if (!auto(c.field)) return no('NEEDS_APPROVAL', 'この欄は、承認のお願いを通してだけ変えられます')
        // Only the field's last change goes back: what someone wrote after it is not taken away with it.
        if (c.undone || history.find(x => x.recordId === c.recordId && x.field === c.field && !x.undone) !== c) return no('CHANGED_SINCE', 'このあとに、また変わっています。今の値を見て直してください')
        world.write(c.recordId, c.field, c.before)
        c.undone = { by: gate.viewer, at: host.now() }
        mirror(c, c.after, c.before)
        touch(c.recordId)
        return ok({ version: gate.readable(c.recordId)!.version })
      }
      case 'approvals.status': {
        if (!record || !only(a, ['recordId'])) return refuse()
        const asked = approvals().filter(x => x.recordId === record.id).map(({ recordId: _r, requestedBy: _q, by, waitingFor, ...x }) => { void _r; void _q; return { ...x, waitingFor: waitingFor.map(nameOf), ...(by ? { byName: nameOf(by) } : {}) } })
        const uses = Object.entries(world.manifest.uses?.operations ?? {})
        return ok({ approvals: asked, approvers: Object.fromEntries(uses.map(([name]) => [name, approversOf(name).filter(id => id !== gate.viewer).map(nameOf)])) })
      }
      case 'changes.since': {
        const after = a.after ?? seq
        if (!only(a, ['after']) || typeof after !== 'number' || !Number.isInteger(after)) return refuse()
        const recordIds = [...new Set(changed.filter(c => c.seq > after).map(c => c.recordId))].filter(id => gate.readable(id))
        return ok({ seq, recordIds, retryAfterMs: CHANGES_POLL_MS })
      }
      case 'documents.read': {
        if (!record || !only(a, ['recordId'])) return refuse()
        return ok({ documents: (documents.get(record.id) ?? []).map(d => ({ ...d, blocks: d.blocks.map(({ short: _s, ...b }) => { void _s; return b }) })) })
      }
      case 'me.person': return only(a, []) ? ok({ id: gate.viewer, name: nameOf(gate.viewer) }) : refuse()
      case 'outside.open':
        if (!record || !only(a, ['recordId'])) return refuse()
        host.openOutside?.(record.id)
        return ok({ opened: !!host.openOutside })
      case 'consult.open': {
        if (!record || !only(a, ['recordId', 'text', 'documentId', 'blockId']) || !text(a.text, 500)) return refuse()
        const has = documents.get(record.id)?.find(d => d.id === a.documentId)?.blocks.some(b => b.id === a.blockId)
        if ((a.documentId !== undefined || a.blockId !== undefined) && !has) return refuse()
        pointed = has ? { recordId: record.id, documentId: String(a.documentId), blockId: String(a.blockId) } : null
        host.openConsult?.(a.text)
        return ok({ opened: !!host.openConsult })
      }
    }
  }

  /** The people holding the roles a declared operation names. */
  function approversOf(operation: string): string[] {
    return (world.manifest.uses?.operations[operation]?.who ?? []).flatMap(w => { const role = roleOfWho(w); return role ? world.data.roles?.[role] ?? [] : [] })
  }
  /** Every approval asked, newest first, with who it waits for (the declared role's holders). */
  function approvals() {
    return world.approvals().reverse().map(x => {
      const waitingFor = approversOf(x.operation).filter(id => id !== x.requestedBy)
      return { id: x.id, recordId: x.recordId, operation: x.operation, state: x.state, input: x.input, requestedBy: x.requestedBy, waitingFor, askedAt: x.requestedAt, ...decided.get(x.id) }
    })
  }

  return {
    call, make, approvals,
    /** The approver's own press, in ACB on their phone (the demo's page plays it; never a screen's op). */
    decide(id: string, outcome: 'approved' | 'sent_back', note?: string): boolean {
      const x = approvals().find(y => y.id === id)
      if (!x || x.state !== 'pending' || !x.waitingFor[0] || !x.recordId) return false
      const by = x.waitingFor[0]
      decided.set(id, { by, at: host.now(), ...(note ? { note } : {}) })
      world.settleApproval(id, outcome)
      // Approved: what was asked is written, as the outside operation would.
      if (outcome === 'approved' && x.input.fields && typeof x.input.fields === 'object') {
        for (const [field, value] of Object.entries(x.input.fields)) {
          const before = world.record(x.recordId)?.fields?.[field] ?? null
          if (before !== value && world.write(x.recordId, field, value) === null) keep({ recordId: x.recordId, field, before, after: value, by, at: host.now() }, 'approved')
        }
      }
      touch(x.recordId)
      return true
    },
    /** What each outside system holds of the records of `type` now. */
    outsideOf(type: string): OutsideHeld[] {
      const labels = world.types.get(type)?.fields ?? {}
      return seed.outside.map(o => ({
        label: o.label,
        rows: world.data.records.filter(r => r.type === type).map(r => ({
          id: r.id, title: r.title,
          fields: Object.fromEntries(o.fields.map(f => [f, { label: labels[f]?.label ?? f, ...(outsideCells.get(cellKey(o.label, r.id, f)) ?? { value: world.record(r.id)?.fields?.[f] ?? null, changedAt: null, writing: false }) }])),
        })),
      }))
    },
    /** The part of a document the screen last opened the consultation about. */
    get pointed() { return pointed },
    /** The consult AI's tool: put the shorter wording in the pointed part's place (a sentence when it could not). */
    shorten(fallback: { recordId: string; documentId: string; blockId: string }): string | null {
      const at = pointed ?? fallback
      const block = documents.get(at.recordId)?.find(d => d.id === at.documentId)?.blocks.find(b => b.id === at.blockId)
      if (!block) return 'まだ文書ができていません'
      if (typeof block.short !== 'string' || block.changedAt) return 'この段落は、もう短くしてあります'
      Object.assign(block, { before: block.text, text: block.short, changedAt: host.now() })
      touch(at.recordId)
      return null
    },
  }
}
export type AssumedOps = ReturnType<typeof createAssumedOps>
