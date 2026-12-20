/**
 * What one business operation declares (one file each, listed in registry.ts), and the tools the door hands it.
 *
 * An operation is exactly one kind, and the kind decides its tools:
 * - `read`: reads in the call's scope; no write;
 * - `declared-action`: runs one action its record type declares (`via`); no field written directly;
 * - `approval-request`: makes an approval request, never runs the operation (approving and sending are the core's
 *   cards, on the person's own screen).
 * Who calls, through which entrance, in which scope, and whether that still holds is the door's (door.ts): an
 * operation file never sees the member, the plugin or the services — it imports only this file, zod and shared/
 * (tests/unit/door-paths.test.ts).
 */
import type { z } from 'zod'
import { PLUGIN_BRIDGE_REFUSED } from '../../../shared/types/plugin-bridge'
import { ok, refuse, type Outcome } from '../outcome'
import type { CountAnswer, SumAnswer } from '../../../shared/core/record-aggregates'
import type { HandedDetail, HandedQueryResult, HandedRecord } from './handed'

/** The entrances that call the door. The official AI joins with its own PR. */
export type Surface = 'bridge' | 'phone'
export type OperationKind = 'read' | 'declared-action' | 'approval-request'

// Each tool keeps to the call's scope itself (the door builds it per caller): a record outside it, one the caller
// cannot read now, or an operation the caller's declaration does not let this entrance ask for is the one refusal.
// A read answers with records built from the handed fields only (handed.ts): a field the plugin does not hand to
// this entrance is neither in an answer nor usable to search or sort by.
export interface ReadTools {
  /** Records of one type of the scope, through the core's query (its read filters, as the caller). */
  query(body: { type: string }): Outcome<HandedQueryResult>
  /** A record of the scope the caller can read now, with only its links to records of the scope (no file links); else null. */
  record(recordId: string): HandedDetail | null
  /** How many records of one handed type the caller reads now (filters and `by` on handed fields only). */
  count(body: { type: string; by?: string; state?: unknown; fields?: unknown }): Outcome<CountAnswer>
  /** The total of one handed number field over those records (filters and `by` on handed fields only). */
  sum(body: { type: string; field: string; by?: string; state?: unknown; fields?: unknown }): Outcome<SumAnswer>
  /** The names of those of `ids` held in a handed person field of a record the caller reads now. */
  names(ids: readonly string[]): Outcome<{ people: Record<string, string> }>
  /** The plugin's roles the caller holds. */
  roles(): Outcome<{ roles: string[] }>
  /** The caller's own 任せた仕事 (`mine`) or those they check (`check`), as the caller may see them now. */
  works(view: 'mine' | 'check'): Outcome<unknown>
}
export interface DeclaredActionTools {
  /** Run a declared action on a record of the scope as the caller; the answer holds only what the caller may still see. */
  act(recordId: string, action: string, body: Record<string, unknown>): Promise<Outcome<unknown>>
  /** Make a record the way the plugin declares a create of its type (`hands.bridge.<type>.create`), once per request id. */
  create(body: { type: string; title: string; requestId: string; fields?: Record<string, unknown>; links?: Record<string, unknown>; folder?: string }): Promise<Outcome<{ record: HandedRecord; reused?: true }>>
  /**
   * One of a 任せた仕事's own moves, as its requester (shared/core/works.ts `WORK_MOVES`; `request` makes a draft the
   * requester then confirms). Never a run, an approval or a send.
   */
  work(move: 'request' | 'confirm' | 'drop' | 'stop', workId: string | null, body: Record<string, unknown>): Promise<Outcome<unknown>>
}
export interface ApprovalRequestTools {
  /** Make (never run) an approval request the caller's declaration allows here; the answer is the card as the caller sees it now. */
  request(recordId: string | null, operation: string, input: Record<string, unknown>): Promise<Outcome<unknown>>
}
interface ToolsOf { read: ReadTools; 'declared-action': DeclaredActionTools; 'approval-request': ApprovalRequestTools }

export interface Operation<K extends OperationKind, I extends z.ZodType> {
  /** The contract's name: once released, never removed and never given another meaning. */
  name: string
  kind: K
  /** The entrances that may call it. */
  surfaces: readonly Surface[]
  /** Its arguments (an unknown key or a wrong shape is the door's one refusal). */
  input: I
  /** Its answer: the HTTP status and the shared type it is (in the released contract). */
  output: { status: 200 | 202; shape: string }
  run(tools: ToolsOf[K], input: z.output<I>): Outcome<unknown> | Promise<Outcome<unknown>>
}
export type AnyOperation = { [K in OperationKind]: Operation<K, z.ZodType> }[OperationKind]

export function operation<K extends OperationKind, I extends z.ZodType>(op: Operation<K, I>): Operation<K, I> {
  return op
}

/** The door's one refusal: it tells nothing apart (off, stopped, not here, out of scope, unreadable, missing). */
export const refused = () => refuse('forbidden', PLUGIN_BRIDGE_REFUSED.error, { code: PLUGIN_BRIDGE_REFUSED.code })
export { ok }
