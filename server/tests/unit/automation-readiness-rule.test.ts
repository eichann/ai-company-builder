/**
 * 「自動の仕事」's 準備の答え, the pure rule (shared/core/automation-readiness.ts): the cases the integration test does not reach —
 * the server's own stop before an ordinary pause, a pause by the responsible person (theirs to resume), a stopped watch chain,
 * and a name the server does not know (said as 「責任者」, never an id).
 */
import { describe, expect, it } from 'vitest'
import { automationReadiness, type AutomationReadinessFacts } from '../../../shared/core/automation-readiness'

const base: AutomationReadinessFacts = {
  viewerIsAdmin: false, viewerIsResponsible: false, responsibleName: '有田 明子', noResponsible: false, stepRuns: null,
  paused: false, pausedReason: null, companyStopped: false, approved: true, accepted: true, chainStopped: null,
}
const at = '2026-12-23T00:00:00.000Z'
const next = (f: Partial<AutomationReadinessFacts>) => {
  const r = automationReadiness({ ...base, ...f }, at)
  return r.ready ? null : r.next
}

describe('automationReadiness', () => {
  it('the server\'s own stop (the person left) is told as such, with 「直す」 for an owner / admin only', () => {
    expect(next({ paused: true, pausedReason: 'OWNER_LEFT', viewerIsAdmin: true })).toMatchObject({ condition: 'server-stopped', who: 'admin', canAct: true })
    expect(next({ paused: true, pausedReason: 'OWNER_LEFT', viewerIsAdmin: true })!.words).toContain('［直す］')
    expect(next({ paused: true, pausedReason: 'OWNER_LEFT' })).toMatchObject({ condition: 'server-stopped', canAct: false })
  })

  it('a pause by the responsible person is theirs to resume; an owner / admin may too; anyone else reads their name', () => {
    expect(next({ paused: true, pausedReason: 'BY_RESPONSIBLE', viewerIsResponsible: true })).toMatchObject({ condition: 'paused', who: 'you', canAct: true, words: 'あなたが止めています。再開すると動きます。' })
    expect(next({ paused: true, pausedReason: 'BY_RESPONSIBLE', viewerIsAdmin: true })).toMatchObject({ who: 'admin', canAct: true, words: '有田 明子さんが止めています。再開すると動きます。' })
  })

  it('a stopped watch chain: the server\'s words for this viewer, then what to do; last, after everything else', () => {
    expect(next({ chainStopped: '見張っていたやることが消えました', viewerIsResponsible: true })).toMatchObject({ condition: 'chain-stopped', who: 'you', canAct: true, words: '見張っていたやることが消えました。次に見張るやることを選び直すと動きます。' })
    expect(next({ chainStopped: 'x', accepted: false })!.condition).toBe('not-accepted')
  })

  it('an unknown name is 「責任者」, and nothing at all missing is ready', () => {
    expect(next({ accepted: false, responsibleName: null })!.words).toBe('責任者が受け取ると動きます。')
    expect(automationReadiness(base, at)).toEqual({ ready: true, checkedAt: at })
  })
})
