/**
 * 「自動の仕事」's 準備の答え (design memo 12-23 §4, PR 4): for one 自動の仕事 — a scheduled job, a business plugin step started
 * by `when:` (its job, or the step before anyone is chosen to run it), a set watch — whether its known preparation is done
 * for the person asking, or the one next thing and who does it. The admin console, the app's inbox, the consulting AI and
 * the kit read this one answer; no screen builds these words itself.
 *
 * What it promises is smaller than "it will run at the next slot": the run itself still checks absence, record switches, a
 * deliverable place's validity and the step's procedure at that moment (services/job-runs.ts). It is the preparation the
 * person asking can see: a stopped watch chain hidden from them is not told (services/jobs.ts `chainOf`).
 *
 * Pure (shared-core.md): the server reads the facts (the same ones its gate reads) and calls `automationReadiness`.
 */
import { readinessOf, type Readiness, type ReadinessWho } from './readiness'
import { jobPauseReasonText } from './job-words'
import type { JobPauseReason } from './jobs'

/**
 * In the order they are told, which follows the jobs' own (`waitingOf`: paused → company stopped → not approved → not
 * accepted), with what makes a step unable to run at all first: nobody chosen to run it, then the step's own gate
 * (`stepNow`: the plugin off or stopped, the step gone, its procedure replaced or changed).
 */
export const AUTOMATION_READINESS_CONDITIONS = [
  'no-responsible', 'step-unavailable', 'server-stopped', 'paused', 'company-stopped', 'not-approved', 'not-accepted', 'chain-stopped',
] as const
export type AutomationReadinessCondition = typeof AUTOMATION_READINESS_CONDITIONS[number]

/** The pauses the server makes by itself (jobs.ts `JOB_SYSTEM_PAUSE_REASONS`), told as their own condition. */
const SERVER_PAUSES: readonly JobPauseReason[] = ['OWNER_LEFT', 'OWNER_RIGHTS_CHANGED']

/**
 * What the server read for one 自動の仕事 and the person asking:
 * - `viewerIsAdmin`: an owner or an admin; `viewerIsResponsible`: the person asking is the one it runs as (the approved
 *   version's responsible person, else the newest's);
 * - `responsibleName`: that person's display name for the words, null when unknown (never an email);
 * - `noResponsible`: a step started by `when:` with nobody chosen yet; `stepRuns`: for a step's job, whether its gate lets
 *   it run now (null: not a step);
 * - `paused` / `pausedReason`, `companyStopped`, `approved`, `accepted` (the approved version's consent): the job's state;
 * - `chainStopped`: the stopped watch chain's words as this viewer may read them, null when none (or hidden from them).
 */
export interface AutomationReadinessFacts {
  viewerIsAdmin: boolean
  viewerIsResponsible: boolean
  responsibleName: string | null
  noResponsible: boolean
  stepRuns: boolean | null
  paused: boolean
  pausedReason: JobPauseReason | null
  companyStopped: boolean
  approved: boolean
  accepted: boolean
  chainStopped: string | null
}

const someone = (name: string | null) => (name ? `${name}さん` : '責任者')

/** The words of each condition for this viewer (only the first missing one is shown). */
function wordsFor(f: AutomationReadinessFacts): Record<AutomationReadinessCondition, { who: ReadinessWho; words: string; canAct: boolean }> {
  const admin = f.viewerIsAdmin
  const responsibleWho: ReadinessWho = f.viewerIsResponsible ? 'you' : 'person'
  const pauseReason = f.pausedReason ? jobPauseReasonText(f.pausedReason) : '止まっています'
  return {
    'no-responsible': admin
      ? { who: 'admin', canAct: true, words: '動かす人がまだ決まっていません。業務の画面の「手順」で動かす人を選ぶと、その人が受け取ったあと動きます。' }
      : { who: 'admin', canAct: false, words: '動かす人がまだ決まっていません。管理者が選ぶと動きます。' },
    'step-unavailable': admin
      ? { who: 'admin', canAct: true, words: 'この業務の手順は、いまは動かせません（業務が止まっているか、手順が変わったか、置き換えられています）。業務の画面で確かめてください。' }
      : { who: 'admin', canAct: false, words: 'この業務の手順は、いまは動かせません。管理者に確かめてもらってください。' },
    'server-stopped': admin
      ? { who: 'admin', canAct: true, words: `${pauseReason}。［直す］から責任者や内容を選び直せます。` }
      : { who: 'admin', canAct: false, words: `${pauseReason}。管理者が選び直すと動きます。` },
    // A pause by a person: resumed by an owner / admin, or by its responsible person (who may pause and resume their own).
    paused: f.pausedReason === 'BY_RESPONSIBLE'
      ? { who: f.viewerIsResponsible ? 'you' : admin ? 'admin' : 'person', canAct: f.viewerIsResponsible || admin, words: f.viewerIsResponsible ? 'あなたが止めています。再開すると動きます。' : `${someone(f.responsibleName)}が止めています。再開すると動きます。` }
      : { who: 'admin', canAct: admin, words: admin ? '止めています。再開すると動きます。' : '管理者が止めています。再開すると動きます。' },
    'company-stopped': { who: 'admin', canAct: admin, words: admin ? 'この会社の自動の仕事をすべて止めています。動かせるようにすると動きます。' : '管理者がこの会社の自動の仕事をすべて止めています。' },
    'not-approved': { who: 'admin', canAct: admin, words: admin ? '内容を確かめて承認すると動きます。' : '管理者の承認を待っています。' },
    'not-accepted': f.viewerIsResponsible
      ? { who: 'you', canAct: true, words: '内容を確かめて受け取ると動きます。' }
      : { who: 'person', canAct: false, words: `${someone(f.responsibleName)}が受け取ると動きます。` },
    'chain-stopped': { who: responsibleWho, canAct: f.viewerIsResponsible || admin, words: `${f.chainStopped ?? '止まりました'}。次に見張るやることを選び直すと動きます。` },
  }
}

/** The answer: the first condition still missing (in `AUTOMATION_READINESS_CONDITIONS`' order), or ready. */
export function automationReadiness(f: AutomationReadinessFacts, checkedAt: string): Readiness<AutomationReadinessCondition> {
  const missing = (c: AutomationReadinessCondition): boolean => {
    switch (c) {
      case 'no-responsible': return f.noResponsible
      case 'step-unavailable': return !f.noResponsible && f.stepRuns === false
      case 'server-stopped': return f.paused && f.pausedReason !== null && SERVER_PAUSES.includes(f.pausedReason)
      case 'paused': return f.paused
      case 'company-stopped': return f.companyStopped
      case 'not-approved': return !f.noResponsible && !f.approved
      case 'not-accepted': return !f.noResponsible && !f.accepted
      case 'chain-stopped': return f.chainStopped !== null
    }
  }
  return readinessOf(AUTOMATION_READINESS_CONDITIONS, missing, wordsFor(f), checkedAt)
}
