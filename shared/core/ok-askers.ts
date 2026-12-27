/**
 * 「頼んだ本人は OK を出せない」 (`ok_by: other:<who>`, type-rules.ts): who the asker of a record's OK is. Read from what
 * happened (the ledger), never from the record's values alone: an assignee handed over to someone else is still one.
 *
 * Pure: the caller hands the record's whole ledger; one that is not whole answers null, and nobody's OK counts then.
 */
import type { LedgerEntry } from './record-ledger'

/** Said when a request could be answered by nobody but its askers; `label`: who gives the OK, as the company calls them. */
export const nobodyElseText = (label: string): string => `この件の担当や頼んだ人のほかに、${label}がいません。管理者に、もう1人決めてもらってください。`
/** Said to an asker who presses OK on their own; `names`: who may give it. */
export const ownOkText = (names: readonly string[]): string =>
  `自分の分には OK を出せません。${names.length > 0 ? names.slice(0, 3).map(n => `${n}さん`).join('か') : 'ほかの承認できる人'}に頼んでください。`

/** The fields naming whom the record is for (the engine's own names). */
const ASKER_FIELDS = ['assignee', 'requested_by'] as const

/** What the ledger is read for: an entry's people, the state it moved to and what it changed. */
export type AskerEntry = Pick<LedgerEntry, 'version' | 'fromState' | 'toState' | 'actorId' | 'onBehalfOf' | 'changes' | 'reversesVersion'>

/** Whom a record is for, as these values name them. */
export const askersNamed = (values: Readonly<Record<string, unknown>>): string[] =>
  ASKER_FIELDS.map(f => values[f]).filter((v): v is string => typeof v === 'string' && v !== '')

export interface AskedWrite {
  /** The values the write would leave: whoever it puts in as assignee or asker counts too. */
  after: Readonly<Record<string, unknown>>
  /** Whether it moves the record to another state (an action that is itself the OK): who brought it to its state now asked for that. */
  moves: boolean
  /** Those who asked for this write besides (who pressed 「OK を頼む」, and whom they stood in for). */
  askedBy: readonly (string | null | undefined)[]
}

/**
 * The people whose OK of this write is no other person's: who made the record, everyone who is, was or would become its
 * assignee or `requested_by`, who asked, and — when the write moves the state — who brought it to the state it is in
 * (an undo back to it brings nobody new: the one who had is still it); of a delegate's act, both. `ledger`: reads the record's whole ledger, oldest first (at each ask, in the write's own
 * transaction); null for a record not made yet. One that cannot be read whole answers null.
 */
export function askersOf(ledger: (() => readonly AskerEntry[]) | null, write: AskedWrite): ReadonlySet<string> | null {
  const out = new Set<string>()
  const add = (v: unknown) => { if (typeof v === 'string' && v !== '') out.add(v) }
  write.askedBy.forEach(add)
  askersNamed(write.after).forEach(add)
  if (ledger === null) return out
  let history: readonly AskerEntry[]
  try { history = ledger() } catch { return null }
  if (history.length === 0 || history.some((e, i) => e.version !== i + 1)) return null
  const by = (e: AskerEntry | undefined) => { add(e?.actorId); add(e?.onBehalfOf) }
  by(history[0])
  for (const e of history) for (const c of e.changes) if ((ASKER_FIELDS as readonly string[]).includes(c.field)) { add(c.before); add(c.after) }
  if (write.moves) {
    const moved = [...history].reverse().filter(e => e.toState !== null && e.toState !== e.fromState)
    by(moved.find(e => e.toState === moved[0].toState && e.reversesVersion === null))
  }
  return out
}
