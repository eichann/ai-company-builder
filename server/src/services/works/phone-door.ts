/**
 * The phone page's door to the 任せた仕事 operations (operations/; 「業務の操作の口をひとつに」 §2-2, until the company's one
 * registry lands and takes these files as they are). It does only what a door does: the operation must be in the list and
 * open to the phone, its input must parse (one plain refusal, never zod's text or the values), and it runs with the
 * member's own session (the route's guard read the membership now). One log line: the operation's name, the entrance and
 * the outcome's code — never the words, a title or a folder.
 *
 * No operation here approves or sends: an approval is the member's own press on the approval card through
 * `routes/approvals.ts`, the same route the desktop app uses.
 */
import type { SafeLog } from '../../lib/error-log'
import { logCode } from '../../lib/error-log'
import type { Member } from '../access'
import { refuse, type Outcome } from '../outcome'
import { WORK_OPERATIONS } from './operations'
import type { WorkOperation, WorkOperationTools } from './operations/operation'

/** One answer for an operation not there, not open to the phone, or an input that does not parse. */
const REFUSED = () => refuse('bad-request', 'この画面からはできない操作です。', { code: 'PHONE_OPERATION_REFUSED' })

export interface PhoneDoorDeps {
  works: WorkOperationTools['works']
  log: SafeLog
  /** The operations (tests hand in their own); absent: the 任せた仕事 operations. */
  operations?: readonly WorkOperation[]
}

export function createPhoneDoor(deps: PhoneDoorDeps) {
  const operations = deps.operations ?? WORK_OPERATIONS
  const byName = new Map(operations.map(op => [op.name, op]))
  return {
    /** The operations the phone may call (the page asks once). */
    names: (): string[] => operations.filter(op => op.surfaces.includes('phone')).map(op => op.name),

    async call(member: Member, name: unknown, body: unknown): Promise<Outcome<unknown>> {
      const op = typeof name === 'string' ? byName.get(name) : undefined
      if (!op || !op.surfaces.includes('phone')) {
        deps.log.info('phone', 'An operation was refused', { op: logCode('unknown') })
        return REFUSED()
      }
      const input = op.input(body ?? {})
      if (input === null) {
        deps.log.info('phone', 'An operation was refused', { op: logCode(op.name) })
        return REFUSED()
      }
      const out = await op.run({ member, works: deps.works }, input)
      // The outcome's kind only (a fixed word), never anything of the answer's body.
      deps.log.info('phone', 'An operation ran', { op: logCode(op.name), outcome: logCode(out.ok ? 'ok' : out.kind) })
      return out
    },
  }
}

export type PhoneDoor = ReturnType<typeof createPhoneDoor>
