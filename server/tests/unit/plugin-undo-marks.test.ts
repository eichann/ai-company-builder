/**
 * `markUndone` (plugin-operation-common.ts): an operation counts as written back as a whole only once its applied undos
 * took back every outside property it wrote — a field at a time (records.undo with `fields`) or all at once. The undo's
 * own send and a later read that settles it both mark through it.
 */
import { describe, expect, it } from 'vitest'
import { markUndone } from '../../src/services/plugins/plugin-operation-common'
import type { PluginOperationRow } from '../../src/ports/plugins'

const row = (id: string, written: Record<string, string>, extra: Partial<PluginOperationRow> = {}) =>
  ({ id, pluginId: 'p', recordId: 'r1', state: 'applied', undoOf: null, undoneBy: null, written: JSON.stringify(written), ...extra }) as PluginOperationRow

function repoOf(rows: PluginOperationRow[]) {
  const byId = new Map(rows.map(r => [r.id, r]))
  return {
    operation: (id: string) => byId.get(id) ?? null,
    operationsOn: (pluginId: string, recordId: string) => rows.filter(r => r.pluginId === pluginId && r.recordId === recordId),
    updateOperation: (id: string, changes: Partial<PluginOperationRow>) => { Object.assign(byId.get(id)!, changes) },
  }
}

describe('markUndone', () => {
  it('one field of two taken back: not written back as a whole; the second makes it so', () => {
    const op = row('op', { kakudo: 'high', next: 'x' })
    const first = row('u1', { kakudo: 'low' }, { undoOf: 'op' })
    const repo = repoOf([op, first])
    markUndone(repo, first, 'now')
    expect(op.undoneBy).toBeNull()
    // The second, still `accepted` in the copy a settling read holds: it counts as the one being marked.
    const second = row('u2', { next: '' }, { undoOf: 'op', state: 'accepted' as PluginOperationRow['state'] })
    const both = repoOf([op, first, second])
    markUndone(both, second, 'now')
    expect(op.undoneBy).toBe('u2')
  })

  it('an undo that failed takes nothing back', () => {
    const op = row('op', { kakudo: 'high', next: 'x' })
    const failed = row('u1', { kakudo: 'low' }, { undoOf: 'op', state: 'failed' as PluginOperationRow['state'] })
    const now = row('u2', { next: '' }, { undoOf: 'op' })
    markUndone(repoOf([op, failed, now]), now, 'now')
    expect(op.undoneBy).toBeNull()
  })

  it('the whole operation at once: written back', () => {
    const op = row('op', { kakudo: 'high', next: 'x' })
    const all = row('u1', { kakudo: 'low', next: '' }, { undoOf: 'op' })
    markUndone(repoOf([op, all]), all, 'now')
    expect(op.undoneBy).toBe('u1')
  })
})
