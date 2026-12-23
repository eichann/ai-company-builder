/**
 * The number of a member's cloud runner (`RUNNER_ID_RE`: 8–64 of [A-Za-z0-9_-]). A new one is random: it says nothing of whose
 * it is, and nobody can work out the next from an earlier one.
 */
import { createHash, randomBytes } from 'crypto'

export const newRunnerNumber = (): string => `m${randomBytes(24).toString('hex')}`

/**
 * The number the builds before member_runners gave a member (made from the company and the member). Only the migration that
 * wrote the members of that day down uses it (db/schema/member-runners.ts): a member connected then stays connected.
 */
export function earlierRunnerNumber(companyId: string, userId: string): string {
  return `m${createHash('sha256').update(`acb-runner\n${companyId}\n${userId}`).digest('hex').slice(0, 40)}`
}
