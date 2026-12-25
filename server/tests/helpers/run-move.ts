/**
 * A test's run, written the way the app writes one: a run's state changes only through the machine
 * (shared/core/ai-run-machine.ts), so a fixture that wants a run gets it claimed (`startRun`), then closed when it
 * is `done`.
 */
import { nextRun, startRun } from '../../shared/core/ai-run-machine'
import type { AiRunRepository, AiRunRow } from '../../src/ports/ai-runs'

type Fixture = Pick<AiRunRow, 'id' | 'subject' | 'step' | 'userId' | 'conversationId' | 'pluginVersion' | 'stepsVersion' | 'procedure' | 'createdAt' | 'updatedAt'>
  & { state: 'running' | 'done'; deviceId: string | null; claimExpiresAt: string | null; revises?: string }

export function insertRun(runs: AiRunRepository, row: Fixture & Record<string, unknown>): void {
  const { id, subject, step, userId, conversationId, pluginVersion, stepsVersion, procedure, createdAt, updatedAt } = row
  const started = startRun<AiRunRow>({ id, subject, step, userId, conversationId, pluginVersion, stepsVersion, procedure, createdAt, ...(row.revises ? { revises: row.revises } : {}) },
    { deviceId: row.deviceId ?? 'device-test-0001', expiresAt: row.claimExpiresAt }, updatedAt)
  runs.insert(started)
  if (row.state === 'running') return
  const closed = nextRun(started.after, { kind: 'closed', at: updatedAt })
  if (!closed.ok || !runs.update(closed.move)) throw new Error('a new run closes')
}
