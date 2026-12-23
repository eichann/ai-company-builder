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
import { JOB_SYSTEM_PAUSE_REASONS, type JobPauseReason } from './jobs'

/**
 * In the order they are told, which follows the jobs' own (`waitingOf`: paused → company stopped → not approved → not
 * accepted), with what makes a step unable to run at all first: the step's own gate (`stepNow`: the plugin off or stopped,
 * the step gone, its procedure replaced or changed — nobody can be chosen usefully then), then nobody chosen to run it.
 * The AI's emergency stop for the person it runs as comes beside the jobs' own stop: the run's claim refuses it too.
 */
export const AUTOMATION_READINESS_CONDITIONS = [
  'step-unavailable', 'no-responsible', 'server-stopped', 'paused', 'company-stopped', 'ai-stopped', 'not-approved', 'not-accepted', 'chain-stopped',
] as const
export type AutomationReadinessCondition = typeof AUTOMATION_READINESS_CONDITIONS[number]


/**
 * What the server read for one 自動の仕事 and the person asking:
 * - `viewerIsAdmin`: an owner or an admin; `viewerIsResponsible`: the person asking is the one it runs as (the approved
 *   version's responsible person, else the newest's);
 * - `viewerMayResume`: the server's own rule for lifting this job's pause (an owner / admin, or the member's own pause while
 *   they still run it); `pausedByViewer` / `pauserName`: who made a person's pause (it may outlive a hand-over to another);
 * - `responsibleName`: that person's display name for the words, null when unknown (never an email);
 * - `noResponsible`: a step started by `when:` with nobody chosen yet; `stepRuns`: for a business plugin's step, whether its
 *   gate lets it run now (null: not a step — a step's job is fixed on the business screen's 「手順」, never by 直す or 承認);
 * - `paused` / `pausedReason`, `allJobsStopped`, `approved`, `accepted` (the approved version's consent): the job's state;
 *   `allJobsStopped` is the jobs' own switch 「自動の仕事をすべて止める」 (`jobs.stopped()`), not the AI's emergency stop
 *   (`agent-stop.ts` `aiStopCovers`, which the run itself asks);
 * - `aiStopped`: that emergency stop covers an unattended run of the person it runs as (`aiStopCovers(…, 'unattended-run')`,
 *   the claim's own judgement, services/ai-runs.ts `unattendedRunStopped`): the company's stop or one of that person;
 * - `chainStopped`: the stopped watch chain's words as this viewer may read them, null when none (or hidden from them).
 */
export interface AutomationReadinessFacts {
  viewerIsAdmin: boolean
  viewerIsResponsible: boolean
  viewerMayResume: boolean
  pausedByViewer: boolean
  pauserName: string | null
  responsibleName: string | null
  noResponsible: boolean
  stepRuns: boolean | null
  paused: boolean
  pausedReason: JobPauseReason | null
  allJobsStopped: boolean
  aiStopped: boolean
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
  const isStep = f.stepRuns !== null
  return {
    'no-responsible': admin
      ? { who: 'admin', canAct: true, words: '動かす人がまだ決まっていません。業務の画面の「手順」で動かす人を選ぶと、その人が受け取ったあと動きます。' }
      : { who: 'admin', canAct: false, words: '動かす人がまだ決まっていません。管理者が選ぶと動きます。' },
    'step-unavailable': admin
      ? { who: 'admin', canAct: true, words: 'この業務の手順は、いまは動かせません（業務が止まっているか、手順が変わったか、置き換えられています）。業務の画面で確かめてください。' }
      : { who: 'admin', canAct: false, words: 'この業務の手順は、いまは動かせません。管理者に確かめてもらってください。' },
    'server-stopped': admin
      ? { who: 'admin', canAct: true, words: isStep ? `${pauseReason}。業務の画面の「手順」で動かす人を選び直すと動きます。` : `${pauseReason}。［直す］から責任者や内容を選び直せます。` }
      : { who: 'admin', canAct: false, words: `${pauseReason}。管理者が選び直すと動きます。` },
    // A pause by a person: resumed by an owner / admin, or by its responsible person (who may pause and resume their own).
    paused: f.pausedReason === 'BY_RESPONSIBLE'
      ? { who: f.pausedByViewer ? 'you' : admin ? 'admin' : 'person', canAct: f.viewerMayResume, words: f.pausedByViewer ? 'あなたが止めています。再開すると動きます。' : `${f.pauserName ? `${f.pauserName}さん` : '担当者'}が止めています。再開すると動きます。` }
      : { who: 'admin', canAct: f.viewerMayResume, words: admin ? '止めています。再開すると動きます。' : '管理者が止めています。再開すると動きます。' },
    'company-stopped': { who: 'admin', canAct: admin, words: admin ? 'この会社の自動の仕事をすべて止めています。動かせるようにすると動きます。' : '管理者がこの会社の自動の仕事をすべて止めています。' },
    // Never the reason or whose stop it is to anyone but an admin (agent-stop.ts `AI_STOPPED_WORDS`, owner decisions 10/31, 12/18).
    'ai-stopped': admin
      ? { who: 'admin', canAct: true, words: 'AI の動きを止めています（「AI を止める」）。再開すると動きます。' }
      : { who: 'admin', canAct: false, words: '管理者が AI の動きを止めています。再開されるまで動きません。' },
    'not-approved': { who: 'admin', canAct: admin, words: !admin ? '管理者の承認を待っています。' : isStep ? '業務の画面の「手順」で動かす人を選ぶと動きます。' : '内容を確かめて承認すると動きます。' },
    'not-accepted': f.viewerIsResponsible
      ? { who: 'you', canAct: true, words: '内容を確かめて受け取ると動きます。' }
      : { who: 'person', canAct: false, words: `${someone(f.responsibleName)}が受け取ると動きます。` },
    // Choosing the next watched やること is the responsible person's own press (jobs.ts `rewatchChecks`: no admin exception).
    'chain-stopped': { who: responsibleWho, canAct: f.viewerIsResponsible, words: `${f.chainStopped ?? '止まりました'}。次に見張るやることを選び直すと動きます。` },
  }
}

/** The answer: the first condition still missing (in `AUTOMATION_READINESS_CONDITIONS`' order), or ready. */
export function automationReadiness(f: AutomationReadinessFacts, checkedAt: string): Readiness<AutomationReadinessCondition> {
  const missing = (c: AutomationReadinessCondition): boolean => {
    switch (c) {
      case 'no-responsible': return f.noResponsible
      case 'step-unavailable': return f.stepRuns === false
      case 'server-stopped': return f.paused && f.pausedReason !== null && JOB_SYSTEM_PAUSE_REASONS.includes(f.pausedReason)
      case 'paused': return f.paused
      case 'company-stopped': return f.allJobsStopped
      case 'ai-stopped': return f.aiStopped
      case 'not-approved': return !f.noResponsible && !f.approved
      case 'not-accepted': return !f.noResponsible && !f.accepted
      case 'chain-stopped': return f.chainStopped !== null
    }
  }
  return readinessOf(AUTOMATION_READINESS_CONDITIONS, missing, wordsFor(f), checkedAt)
}
