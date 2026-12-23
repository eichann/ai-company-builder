/**
 * 「自動の仕事」's 準備の答え, the pure rule (shared/core/automation-readiness.ts): the cases the integration test does not reach —
 * the server's own stop before an ordinary pause, a pause by the responsible person (theirs to resume), a stopped watch chain,
 * and a name the server does not know (said as 「責任者」, never an id).
 */
import { describe, expect, it } from 'vitest'
import { automationReadiness, type AutomationReadinessFacts } from '../../../shared/core/automation-readiness'

const base: AutomationReadinessFacts = {
  viewerIsAdmin: false, viewerIsResponsible: false, viewerMayResume: false, pausedByViewer: false, pauserName: null, responsibleName: '有田 明子', noResponsible: false, stepRuns: null,
  paused: false, pausedReason: null, allJobsStopped: false, aiStopped: false, approved: true, accepted: true, chainStopped: null,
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
    expect(next({ paused: true, pausedReason: 'BY_RESPONSIBLE', viewerIsResponsible: true, viewerMayResume: true, pausedByViewer: true })).toMatchObject({ condition: 'paused', who: 'you', canAct: true, words: 'あなたが止めています。再開すると動きます。' })
    // Handed to the viewer after the earlier person paused it (the server's `mayResume` says no): their name, nothing to press.
    expect(next({ paused: true, pausedReason: 'BY_RESPONSIBLE', viewerIsResponsible: true, viewerMayResume: false, pauserName: '武田 一郎' }))
      .toMatchObject({ who: 'person', canAct: false, words: '武田 一郎さんが止めています。再開すると動きます。' })
    expect(next({ paused: true, pausedReason: 'BY_RESPONSIBLE', viewerIsAdmin: true, viewerMayResume: true, pauserName: '有田 明子' })).toMatchObject({ who: 'admin', canAct: true, words: '有田 明子さんが止めています。再開すると動きます。' })
  })

  it('a stopped watch chain: the server\'s words for this viewer, then what to do; last, after everything else', () => {
    expect(next({ chainStopped: '見張っていたやることが消えました', viewerIsResponsible: true })).toMatchObject({ condition: 'chain-stopped', who: 'you', canAct: true, words: '見張っていたやることが消えました。次に見張るやることを選び直すと動きます。' })
    expect(next({ chainStopped: 'x', viewerIsAdmin: true })).toMatchObject({ condition: 'chain-stopped', who: 'person', canAct: false })
    expect(next({ chainStopped: 'x', accepted: false })!.condition).toBe('not-accepted')
  })

  it('a business plugin\'s step job points to the business screen\'s 「手順」, never to 直す or 承認 (the server refuses those)', () => {
    expect(next({ stepRuns: true, paused: true, pausedReason: 'OWNER_LEFT', viewerIsAdmin: true })!.words).toContain('業務の画面の「手順」')
    expect(next({ stepRuns: true, approved: false, viewerIsAdmin: true })!.words).toBe('業務の画面の「手順」で動かす人を選ぶと動きます。')
    // The step's gate comes before choosing a person: a plugin turned off cannot be given one usefully.
    expect(next({ stepRuns: false, noResponsible: true, viewerIsAdmin: true })!.condition).toBe('step-unavailable')
  })

  it('an unknown name is 「責任者」, and nothing at all missing is ready', () => {
    expect(next({ accepted: false, responsibleName: null })!.words).toBe('責任者が受け取ると動きます。')
    expect(automationReadiness(base, at)).toEqual({ ready: true, checkedAt: at })
  })
})
