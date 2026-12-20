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
import type { RecordDetail, RecordQueryResult } from '../../../shared/types/records'
import { PLUGIN_BRIDGE_REFUSED } from '../../../shared/types/plugin-bridge'
import { ok, refuse, type Outcome } from '../outcome'

/** The entrances that call the door. The phone page and the official AI join with their own PRs. */
export type Surface = 'bridge'
export type OperationKind = 'read' | 'declared-action' | 'approval-request'

interface ScopeTools {
  /** A record of the call's scope the caller can read now (with its record links), else null. */
  record(recordId: unknown): RecordDetail | null
  /** Whether records of this type are in the call's scope. */
  inScope(type: string): boolean
}
export interface ReadTools extends ScopeTools {
  query(body: unknown): Outcome<RecordQueryResult>
}
export interface DeclaredActionTools extends ScopeTools {
  /** Run a declared action on a record of the scope as the caller; the answer holds only what the caller may still see. */
  act(recordId: unknown, action: string, body: Record<string, unknown>): Promise<Outcome<unknown>>
}
export interface ApprovalRequestTools extends ScopeTools {
  /** Whether the caller's declaration lets this entrance ask for an approval of this operation. */
  declares(operation: string): boolean
  /** Make (never run) an approval request; the answer is the card as the caller sees it now. */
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
