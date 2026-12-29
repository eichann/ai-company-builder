/**
 * Who made a record (「誰が作ったか」), judged from its ledger: one rule for every place that asks — 「決めること」's
 * 頼まれごと (`decide-list.ts`) and the notices a member's 「画面に出す物」 leaves out (`server/src/services/record-switch-notices.ts`).
 * Pure: the caller reads the newest `ORIGIN_ACTIONS` entry (`newestEntries`) and hands it in.
 */
import type { ActorKind, LedgerValue } from './record-ledger'

/** The ledger actions that made a record somebody's to do: its creation, or a proposal (案) taken up (「足す」). */
export const ORIGIN_ACTIONS = ['create', 'adopt'] as const

/** The newest of a record's `ORIGIN_ACTIONS` entries: who made it. */
export interface OriginEntry {
  actorId: string
  actorKind: ActorKind
  askedBy: string | null
  onBehalfOf: string | null
  runId: string | null
}

/**
 * Whether one of `people` (the member, or whom they cover) made the task: in person, or by their own AI in a
 * conversation. Not theirs: another member's, the server's own (自動の仕事, 「議事録を確認する」, a plugin), and an AI **run**'s
 * (it works by itself, whoever's PC it is on). Judged from the ledger: `requested_by` is a field any creator may fill in
 * with anyone's name, so it is asked only of a record without an origin entry.
 */
export function madeBySelf(origin: OriginEntry | null, requestedBy: LedgerValue | undefined, people: readonly string[]): boolean {
  if (!origin) return typeof requestedBy === 'string' && people.includes(requestedBy)
  if (origin.actorKind === 'external' || (origin.actorKind === 'ai' && origin.runId !== null)) return false
  return [origin.actorId, origin.askedBy, origin.onBehalfOf].some(who => who !== null && people.includes(who))
}
