/**
 * 業務の関数 for one call of the door (shared/core/plugin-compute-declaration.ts): the answer now, the answer a person
 * acts on compared with it (`computed` on an action, a create or an approval request), and that answer held in the
 * write it was confirmed for. The door hands in what the call's grant reads and how to ask whether it still holds
 * (`ComputeScope`): nothing here decides who may read what.
 */
import { COMPUTE_TOO_MANY_TEXT, computeInputOf, computeInputProblem, rowsWithinLimits, runTable, type ComputeInput, type ComputeRows, type PluginCompute } from '../../../shared/core/plugin-compute-declaration'
import { runCompute } from '../../../shared/core/plugin-compute-run'
import { emptyComputeInputs } from '../../../shared/core/plugin-compute-tools'
import { canonicalJson } from '../../../shared/core/fixed-content'
import type { ComputeConfirmation, ComputeConfirmations, ComputeSandbox } from '../../ports/compute'
import type { HeldInWrite } from '../../ports/transactions'
import type { ComputeAsker, ComputeLine } from '../../lib/compute-line'
import type { HandedRecord } from './handed'
import { ok, refuse, refused, type ComputeTools, type Outcome } from './operation'

type Refusal = ReturnType<typeof refuse>
/** Whoever the call runs as; the scope takes the same back to read as them. */
type Person = { companyId: string; userId: string }

export interface ComputeDeps {
  /** Where a 業務の関数's file runs (adapters/compute-sandbox.ts: QuickJS, no host functions, limits). */
  compute: ComputeSandbox
  /** A confirmed answer, kept with what it was confirmed for (append-only; never logged). */
  confirmations: ComputeConfirmations
  /** The line a function that reads records waits in (compute-line.ts): one for the whole server. */
  line: ComputeLine
  now: () => string
}

/** What the call's grant gives a 業務の関数. All but `stillNow` answer with no await. */
export interface ComputeScope<Member extends Person> {
  member: Member
  /** Whose line it waits in (compute-line.ts). */
  asker: ComputeAsker
  /** Nobody is there to be asked for a value or to doubt the answer: one left empty is refused, never computed. */
  unattended: boolean
  /** The package the call came with. */
  plugin: { id: string; version: string; compute: Record<string, PluginCompute>; functions: Record<string, string> }
  /** Every record of a type `as` reads now, as handed to this entrance; `complete` false when not all could be read. */
  rowsOf(type: string, as: Member): Outcome<{ rows: HandedRecord[]; complete: boolean }>
  /** After an await: the grant and the membership asked again; null: no longer there. */
  stillNow(): Promise<unknown>
  /** The same as listed now, with the membership as it is now. */
  holdsNow(): { member: Member } | null
  memberNow(): Member | null
  /** The version of a record the caller reads now, else null. */
  versionOf(recordId: string): number | null
}

/** An answer now, with the values it is on; `rows`: what a function ran on (canonical JSON), null for a table. */
export interface Computed { name: string; c: PluginCompute; input: ComputeInput; answer: Record<string, unknown>; rows: string | null }

const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
/** Busy (the line is full or the wait too long): nothing was read or run; the same call a little later may go. */
const BUSY_TEXT = 'いま計算が混み合っています。少し待ってから、もう一度お試しください'
const changedAnswer = (c: PluginCompute) => refuse('conflict', `「${c.label}」の答えが、確かめた時と変わりました。画面でもう一度確かめてから押してください`, { code: 'COMPUTE_CHANGED' })

export function createComputeTools<Member extends Person>(deps: ComputeDeps, scope: ComputeScope<Member>) {
  const { member, plugin } = scope

  /**
   * What a function reads: of each type of its `reads`, every record `as` reads now, as handed. More than one answer
   * reads, or than a function may be given: refused, never a part.
   */
  function rowsFor(c: PluginCompute, as: Member): Outcome<ComputeRows> {
    const rows: ComputeRows = {}
    const read: Array<{ rows: number; complete: boolean }> = []
    for (const type of c.reads) {
      const r = scope.rowsOf(type, as)
      if (!r.ok) return refused()
      read.push({ rows: r.value.rows.length, complete: r.value.complete })
      if (!rowsWithinLimits(read)) return refuse('conflict', COMPUTE_TOO_MANY_TEXT, { code: 'COMPUTE_TOO_MANY' })
      rows[type] = r.value.rows.map(x => ({ id: x.id, title: x.title, state: x.state, fields: { ...x.fields } }))
    }
    return ok(rows)
  }

  /**
   * The plugin's 業務の関数 `name` on the caller's values (each of its declared kind) and, for a function, the rows it
   * reads now — run in the sandbox. After the sandbox's await, the grant and the membership are asked again and the
   * rows read again with no await: the answer is only handed out when they are the ones it ran on. `whole`: refused on an empty value.
   */
  async function computeNow(name: unknown, input: unknown, whole = scope.unattended): Promise<Outcome<Computed>> {
    const c = typeof name === 'string' ? own(plugin.compute, name) : undefined
    if (!c) return refused()
    const problem = computeInputProblem(c, input)
    if (problem !== null) return refuse('bad-request', problem, { code: 'COMPUTE_INPUT' })
    const values = input as Record<string, unknown> | undefined
    const given = computeInputOf(c, values)
    const empty = whole ? emptyComputeInputs(Object.entries(c.input).map(([n, i]) => ({ name: n, label: i.label })), given) : []
    if (empty.length > 0) return refuse('bad-request', `値が足りないので、計算しませんでした（空の値：${empty.join('・')}）`, { code: 'COMPUTE_INPUT_EMPTY' })
    if (c.rule.kind === 'table') return ok({ name: name as string, c, input: given, answer: runTable(c.rule, given), rows: null })
    const turn = await deps.line.enter(member.companyId, scope.asker)
    if (!turn) return refuse('conflict', BUSY_TEXT, { code: 'COMPUTE_BUSY' })
    try {
      // After the wait: the membership as it is now, before anything is read.
      const first = scope.holdsNow()
      if (!first) return refused()
      const rows = rowsFor(c, first.member)
      if (!rows.ok) return rows
      const ranOn = canonicalJson(rows.value)
      const ran = await runCompute(c, values, rows.value, own(plugin.functions, c.rule.file) ?? null, deps.compute.run)
      if (!(await scope.stillNow())) return refused()
      // The membership as it is now (a demotion meanwhile reads less): the rows read again as that member.
      const held = scope.holdsNow()
      if (!held) return refused()
      // A turn taken back meanwhile (held too long) is not read on: another run may have it now.
      if (!turn.holds()) return refuse('conflict', BUSY_TEXT, { code: 'COMPUTE_BUSY' })
      const again = rowsFor(c, held.member)
      if (!again.ok) return again
      if (canonicalJson(again.value) !== ranOn) return refuse('conflict', '計算している間に記録が変わりました。もう一度確かめてください', { code: 'COMPUTE_CHANGED' })
      if (!ran.ok) return refuse('conflict', ran.message, { code: 'COMPUTE_FAILED' })
      return ok({ name: name as string, c, input: given, answer: ran.answer, rows: ranOn })
    } finally {
      turn.giveBack()
    }
  }

  const run: ComputeTools['run'] = async ({ name, input }) => {
    const r = await computeNow(name, input)
    return r.ok ? ok({ answer: r.value.answer }) : r
  }

  /** The answer computed now, when it is `answer`; else a refusal that says so. */
  async function sameNow(name: unknown, input: unknown, answer: unknown, whole?: boolean): Promise<Outcome<Computed>> {
    const now = await computeNow(name, input, whole)
    if (!now.ok) return now
    let same = false
    try { same = canonicalJson(answer) === canonicalJson(now.value.answer) } catch { same = false }
    return same ? now : changedAnswer(now.value.c)
  }

  const into: ComputeTools['into'] = async ({ name, input, answer, fields, op }) => {
    const r = await sameNow(name, input, answer, true)
    if (!r.ok) return r
    const { c, answer: now } = r.value
    const values: Record<string, string | number | boolean> = {}
    for (const [field, output] of Object.entries(fields)) {
      const v = own(now, output)
      if ((typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') || v === '') return refuse('bad-request', `「${c.label}」の答えのこの値は、記録に入れられません（${output}）`, { code: 'COMPUTE_FIELD' })
      Object.defineProperty(values, field, { value: v, enumerable: true, writable: true, configurable: true })
    }
    if (Object.keys(values).length === 0) return refused()
    return ok({ values, held: heldFor(r.value, op, fields) })
  }

  /**
   * What a confirmation holds in the write's own transaction (owner decision 12/21): right before the write, the
   * answer is still the one confirmed — a table answers again from the same values; a function (pure) answers the
   * same while the rows it ran on are still what the caller reads — else nothing is written; right after it, the
   * answer is kept with what was written. So neither is ever there without the other. `fields`: which values of it the
   * server put into which fields (the AI's writes); a person's screen says none.
   */
  function heldFor({ c, name, input, answer, rows }: Computed, op: ComputeConfirmation['op'], fields?: Record<string, string>): HeldInWrite<Refusal> {
    return {
      check() {
        const as = scope.memberNow()
        if (!as) return refused()
        if (c.rule.kind === 'table') return canonicalJson(runTable(c.rule, input)) === canonicalJson(answer) ? null : changedAnswer(c)
        const now = rowsFor(c, as)
        return now.ok && canonicalJson(now.value) === rows ? null : changedAnswer(c)
      },
      keep(target) {
        deps.confirmations.keep({
          companyId: member.companyId, pluginId: plugin.id, pluginVersion: plugin.version, name, input: canonicalJson(input), answer: canonicalJson(answer),
          userId: member.userId, op, target, targetVersion: op === 'approval' ? null : scope.versionOf(target), fields: fields ? canonicalJson(fields) : null, at: deps.now(),
        })
      },
    }
  }

  return {
    run,
    into,
    now: computeNow,

    /** `computed: { name, input?, answer }`: the answer the screen showed is the one computed now, else a refusal that says so. */
    async confirm(computed: unknown): Promise<Outcome<Computed>> {
      if (computed === null || typeof computed !== 'object' || Array.isArray(computed)) return refused()
      const { name, input, answer, ...rest } = computed as Record<string, unknown>
      if (Object.keys(rest).length > 0 || answer === undefined) return refused()
      return sameNow(name, input, answer)
    },
    heldFor,
  }
}
