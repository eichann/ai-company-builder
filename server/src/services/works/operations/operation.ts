/**
 * The shape of one business operation (「業務の操作の口をひとつに」 design 12/20 §2-1): one file per operation, a name that is a
 * contract (never removed, never changed in meaning), one kind, the entrances that may call it, its input, and `run` with
 * the tools its kind gets. The 任せた仕事 operations are declared in this shape so they move into the company's one registry
 * (`services/operations/`) when it lands; until then `phone-door.ts` is their only door. The input is a plain parser
 * (services import no package: `tests/unit/layering.test.ts`); the registry may give it its zod form.
 *
 * Kinds: `read` (changes nothing), `declared-action` (one of the work's own moves), `approval-request` (asks for an approval,
 * never grants one). There is no kind that approves or sends: an approval is the member's own press on the approval
 * card, through its own session route (`routes/approvals.ts`), on whatever screen they use.
 */
import type { Outcome } from '../../outcome'
import type { Member } from '../../access'
import type { WorkService } from '../works'

export const OPERATION_KINDS = ['read', 'declared-action', 'approval-request'] as const
export type OperationKind = typeof OPERATION_KINDS[number]
export const OPERATION_SURFACES = ['bridge', 'phone', 'mcp'] as const
export type OperationSurface = typeof OPERATION_SURFACES[number]

/** What `run` gets: the member it acts for and the works area's own operations (nothing that approves or sends). */
export interface WorkOperationTools {
  member: Member
  works: Pick<WorkService, 'list' | 'create' | 'confirm' | 'drop' | 'stop'>
}

export interface WorkOperation<I = unknown> {
  name: string
  kind: OperationKind
  surfaces: readonly OperationSurface[]
  /** The input as sent, checked: the value, or null (the door answers one plain refusal; never the values). */
  input: (raw: unknown) => I | null
  run(tools: WorkOperationTools, input: I): Outcome<unknown> | Promise<Outcome<unknown>>
}

export function operation<I>(op: WorkOperation<I>): WorkOperation<I> {
  return op
}

/** An object with exactly these keys allowed (others refused). */
export function objectOf(raw: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return Object.keys(raw).every(k => keys.includes(k)) ? raw as Record<string, unknown> : null
}
export const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max
export const isVersion = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1
