/**
 * Whose change a field holds when the outside system's value arrives (an import read it, or an operation the outside
 * confirmed wrote it): the one rule of the external writer (external-writer.ts), so a change made in ACB alone is never
 * written over in silence.
 *
 * The basis is what ACB last saw the outside hold (`plugin_outside_values`, same connection). Without one — a record
 * written before that table, or by another connection — the ledger answers: the field's last change was ACB's own (not
 * an entry with a receipt) → ACB changed it alone. That side loses no work: at worst a value the outside also changed is
 * kept and told, never dropped.
 */
import type { LedgerEntry, LedgerValue } from '../../../shared/core/record-ledger'
import { canonicalJson } from '../../../shared/core/fixed-content'
import { hashCanonical } from '../../lib/content-hash'
import type { OutsideValueRow } from '../../ports/records'

/** What is stored of a value seen outside: its hash only (content text stays erasable). Unset and null are the same. */
export const outsideValueHash = (v: LedgerValue | undefined): string => hashCanonical(canonicalJson(v ?? null))

const sameValue = (a: LedgerValue | undefined, b: LedgerValue | undefined): boolean => canonicalJson(a ?? null) === canonicalJson(b ?? null)

/**
 * - `take`: the outside's value is written (ACB had not changed it alone, or it already holds it).
 * - `keep`: ACB changed it alone and the outside did not: ACB's value stays, marked as differing.
 * - `replace`: both changed: the outside's value is written (it is the field's source), ACB's is told and stays in the ledger.
 */
export type OutsideDecision = 'take' | 'keep' | 'replace'

export function outsideDecision(f: {
  acb: LedgerValue | undefined
  outside: LedgerValue
  /** The hash of what ACB last saw the outside hold of this field through this connection; undefined = no basis. */
  seenHash: string | undefined
  /** Without a basis: whether the field's last change in the ledger was ACB's own. */
  lastChangeByAcb: () => boolean
  /** An operation's write: ACB's value when it was sent; it differs from `acb` when someone changed ACB while it waited. */
  sentOver?: LedgerValue
  /** An operation's write (the outside now holds `outside` because ACB asked). */
  written: boolean
}): OutsideDecision {
  if (sameValue(f.acb, f.outside)) return 'take'
  if (f.written) {
    // A person's (or the AI's) change while the write waited for its answer is newer than what was written: kept.
    return f.sentOver !== undefined && !sameValue(f.acb, f.sentOver) ? 'keep' : 'take'
  }
  if (f.seenHash !== undefined) {
    if (outsideValueHash(f.acb) === f.seenHash) return 'take'
    return outsideValueHash(f.outside) === f.seenHash ? 'keep' : 'replace'
  }
  return f.lastChangeByAcb() ? 'keep' : 'take'
}

/** Whether a field's last change in the ledger was ACB's own (an entry without a receipt): the basis when none is stored. */
export function lastChangeByAcb(ledger: readonly LedgerEntry[], field: string): boolean {
  for (let i = ledger.length - 1; i >= 0; i--) {
    const e = ledger[i]
    if (!e.changes.some(c => c.field === field)) continue
    return e.receipt == null
  }
  return false
}

/** The basis rows of a record by field, only those of this connection. */
export function basisOf(rows: readonly OutsideValueRow[], connectionId: string): Map<string, OutsideValueRow> {
  return new Map(rows.filter(r => r.connectionId === connectionId).map(r => [r.field, r]))
}
