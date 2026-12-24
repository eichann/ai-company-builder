'use client'

// 「自動の仕事」 (jobs.md "The screens", PR 4; design memo 12-23 §3-1 PR 10; owners and admins): on top 「今あなたがすること」 —
// only what the reader can move, each with its one press (`adminJobToDo`) — then the members' proposals, then every job —
// when it runs, what happens next, its last run — with 作る・直す・止める, and the company-wide stop at the bottom. The server
// decides every rule; the words come from shared/core/job-words.ts.
import { useState } from 'react'
import { toast } from 'sonner'
import { CheckCircle, ClockCounterClockwise, Plus } from '@phosphor-icons/react'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { Badge, type BadgeVariant } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { companiesApi, jobsApi, type JobView, type Member } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { useCompany } from '@/lib/company-context'
import { describeJobError } from '@/lib/errors'
import { APP_MY_JOBS, JOB_ROW_NOT_SHOWN, JOB_VERSION_HIDDEN, adminJobToDo, setWatchTriggerText, type AdminJobToDo } from '@/lib/jobs'
import { useQuery } from '@/lib/use-query'
import { JOB_CHAIN_STOPPED_ASK, jobOccurrenceText, jobPauseReasonText, jobRunsText, jobSlotText, jobTriggerText } from '../../../../shared/core/job-words'
import { JOB_SYSTEM_PAUSE_REASONS, isKnownJobTrigger, isRecordTrigger, isSetTrigger } from '../../../../shared/core/jobs'
import { STOP_LOOK } from '../../../../shared/design-tokens/stop-meaning'
import { JobAcceptDialog, JobApproveDialog, JobFormDialog } from './job-dialogs'
import { JobOccurrences } from './job-occurrences'
import { JobProposals } from './job-proposals'
import { proposalDecidedElsewhere, proposalStateText } from '@/lib/job-proposals'

export const JOBS_INTRO =
  '決まった時刻や、見張っているやることが終わったときに、自動で動く仕事です。オーナーか管理者が承認し、責任者が内容を確かめて受け取ると動き始めます。'

/** The words of one 「今あなたがすること」 row (its button is the page's). */
export function toDoWords(item: AdminJobToDo): string {
  switch (item.kind) {
    case 'company-stopped': return 'いま、この会社の自動の仕事をすべて止めています。止めていた間の仕事は、動かせるようにしても動きません。'
    case 'server-stopped': return `「${item.job.name}」：${jobPauseReasonText(item.job.pausedReason as JobView['pausedReason'])}。［直す］で責任者や内容を選び直し、［再開する］で戻せます。`
    case 'chain-stopped': return `「${item.job.name}」：${item.why}。${JOB_CHAIN_STOPPED_ASK}（責任者がアプリで選ぶか、［直す］で選びます）。`
    case 'approve': return item.job.proposal?.state === 'submitted'
      ? `社員からの案「${item.job.name}」を確かめて承認してください（差し戻すときは下の「届いた案」から）。`
      : item.job.approvedVersion === null
      ? `「${item.job.name}」を確かめて承認してください。`
      : `「${item.job.name}」の新しい内容を確かめて承認してください。承認するまでは、いまの内容のとおりに動きます。`
    case 'accept': return `「${item.job.name}」はあなたが責任者です。内容を確かめて受け取ると動きます。`
    case 'accept-in-app': return item.job.deliverTo
      ? `「${item.job.name}」はあなたが責任者です。あなたのアプリの${APP_MY_JOBS}で置き先を選んで受け取ると動きます。`
      : !item.job.proposal ? `「${item.job.name}」はあなたが責任者です。あなたのアプリの${APP_MY_JOBS}で内容を確かめて受け取ると動きます。`
      : `「${item.job.name}」はあなたが出した案です。あなたのアプリの${APP_MY_JOBS}で受け取ると動きます。`
  }
}

const toDoKey = (item: AdminJobToDo) => ('job' in item ? `${item.kind}:${item.job.id}` : item.kind)

const personName = (m: { name: string | null; email: string | null } | undefined) => (m ? m.name || m.email || '名前未設定' : 'もういない人')

/**
 * The badge: the one word for where the job stands. 「止まっている」 by meaning (`STOP_LOOK`, owner decision
 * 2026-11-21, design-system.md P2b): paused by a person (an admin, the responsible person, the company's stop) → grey
 * 「止めています」; paused by the server because the responsible person left or lost rights → red
 * 「止まりました」 (it needs a new responsible person); waiting for approval or acceptance → amber.
 */
export function jobBadge(job: JobView): { label: string; variant: BadgeVariant } {
  if (job.state === 'retired') return { label: '使っていません', variant: 'neutral' }
  if (job.state === 'paused') {
    const meaning = job.pausedReason !== null && JOB_SYSTEM_PAUSE_REASONS.includes(job.pausedReason) ? 'failed' : 'stoppedOnPurpose'
    return { label: STOP_LOOK[meaning].word, variant: STOP_LOOK[meaning].variant }
  }
  if (job.waiting === 'COMPANY_STOPPED') return { label: 'すべて止めています', variant: STOP_LOOK.stoppedOnPurpose.variant }
  if (job.waiting === 'NOT_APPROVED') return { label: STOP_LOOK.awaitingApproval.word, variant: STOP_LOOK.awaitingApproval.variant }
  if (job.waiting === 'NOT_ACCEPTED') return { label: '受け取りを待っています', variant: STOP_LOOK.awaitingApproval.variant }
  if (job.placement === 'a') return { label: 'PC で動きます', variant: 'success' }
  return { label: '動いています', variant: 'success' }
}

export function JobsPage() {
  const { companyId, isAdmin, role } = useCompany()
  const { user } = useAuth()
  const jobs = useQuery(isAdmin ? `jobs:${companyId}` : null, () => jobsApi.list(companyId))
  const members = useQuery(isAdmin ? `members:${companyId}` : null, () => companiesApi.getMembers(companyId))
  const [editing, setEditing] = useState<{ job: JobView | null } | null>(null)
  const [approving, setApproving] = useState<JobView | null>(null)
  const [accepting, setAccepting] = useState<JobView | null>(null)
  const [historyOf, setHistoryOf] = useState<string | null>(null)
  const [confirmStop, setConfirmStop] = useState(false)
  // 「届いた案」 reads its list again after an approval from anywhere, or a refusal saying it was decided meanwhile.
  const [proposalsStale, setProposalsStale] = useState(0)
  const proposalsMoved = () => setProposalsStale((n) => n + 1)

  if (role !== null && !isAdmin) {
    return (
      <div className="mx-auto w-full max-w-4xl">
        <PageHeader title="自動の仕事" />
        <p className="text-sm text-muted-foreground">このページはオーナーと管理者だけが使えます。</p>
      </div>
    )
  }

  const memberList = (members.data ?? []) as Member[]
  const byId = new Map(memberList.map((m) => [m.userId, m]))
  const replace = (next: JobView) =>
    jobs.setData((prev) => (prev ? { ...prev, jobs: prev.jobs.map((j) => (j.id === next.id ? { ...j, ...next } : j)) } : prev!))
  const act = async (what: string, run: () => Promise<JobView>) => {
    try {
      replace(await run())
      toast.success(what)
    } catch (err) {
      toast.error('できませんでした', { description: describeJobError(err) })
    }
  }
  const setStopped = async (stopped: boolean) => {
    try {
      await jobsApi.setStopped(companyId, stopped)
      jobs.reload()
      toast.success(stopped ? '自動の仕事をすべて止めました' : '自動の仕事を動かせるようにしました')
    } catch (err) {
      toast.error('できませんでした', { description: describeJobError(err) })
      throw err
    }
  }

  const list = jobs.data?.jobs ?? []
  const toDo = jobs.data ? adminJobToDo(list, jobs.data.stopped, JOB_SYSTEM_PAUSE_REASONS) : []
  const jobOf = (id: string) => list.find((j) => j.id === id) ?? null
  /** The one press of a 「今あなたがすること」 row: the same dialogs and calls the rows used, nothing new. */
  const toDoButton = (item: AdminJobToDo) => {
    switch (item.kind) {
      case 'company-stopped':
        return <Button size="sm" variant="outline" onClick={() => void setStopped(false).catch(() => {})}>動かせるようにする</Button>
      case 'server-stopped':
      case 'chain-stopped': {
        const job = jobOf(item.job.id)
        return job && <Button size="sm" variant="outline" onClick={() => setEditing({ job })} disabled={!members.data || job.needsUpdate === true}>直す</Button>
      }
      case 'approve': {
        const job = jobOf(item.job.id)
        return job && <Button size="sm" onClick={() => setApproving(job)}>承認する</Button>
      }
      case 'accept': {
        const job = jobOf(item.job.id)
        return job && <Button size="sm" onClick={() => setAccepting(job)}>責任者として受け取る</Button>
      }
      case 'accept-in-app':
        return null
    }
  }
  return (
    <div className="mx-auto w-full max-w-4xl">
      <PageHeader
        title="自動の仕事"
        description={JOBS_INTRO}
        actions={
          <Button variant="outline" onClick={() => setEditing({ job: null })} disabled={!members.data}>
            <Plus />
            自動の仕事を作る
          </Button>
        }
      />
      {jobs.data && (
        <Card className="mb-6 px-5 py-4" aria-label="今あなたがすること">
          <h2 className="mb-2 font-medium">今あなたがすること</h2>
          {toDo.length === 0 ? (
            <p className="flex items-center gap-2 text-body text-muted-foreground">
              <CheckCircle size={16} />
              いま対応が必要なことはありません。
            </p>
          ) : (
            <ul aria-label="今あなたがすることの一覧" className="divide-y">
              {toDo.map((item) => {
                const words = toDoWords(item)
                return (
                  <li key={toDoKey(item)} aria-label={words} className="flex flex-wrap items-center gap-3 py-3">
                    <p className="min-w-0 flex-1 text-body">{words}</p>
                    {toDoButton(item)}
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      )}
      {/* 「届いた案」 (jobs.md "Member proposals"): what members sent from the AI chat; approving opens the job's own approval. */}
      {jobs.data && members.data && (
        <JobProposals jobs={list} members={memberList} onApprove={(job) => setApproving(job)} onChanged={() => jobs.reload()} staleAfter={proposalsStale} />
      )}
      <h2 className="mb-2 font-medium">すべての自動の仕事</h2>
      {jobs.error && !jobs.data ? (
        <ErrorState error={jobs.error} onRetry={jobs.reload} />
      ) : jobs.loading || !jobs.data ? (
        <ListSkeleton rows={3} />
      ) : list.length === 0 ? (
        <EmptyState icon={ClockCounterClockwise} title="まだ自動の仕事がありません" description="［自動の仕事を作る］から、いつ・だれに・何をするかを決めてください。" />
      ) : (
        <Card className="p-0">
          <ul aria-label="自動の仕事" className="divide-y">
            {list.map((job) => {
              const badge = jobBadge(job)
              const newerDraft = job.approvedVersion !== null && job.latestVersion > job.approvedVersion
              // Who it runs as now: the approved version's responsible person (the newest draft's may differ).
              const runsAs = job.approved?.responsibleUserId ?? job.actingUserId
              const last = job.lastOccurrence ? jobOccurrenceText(job.lastOccurrence.state, job.lastOccurrence.outcomeCode) : null
              return (
                <li key={job.id} className="space-y-2 px-5 py-4" aria-label={job.name}>
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        {job.name}
                        <Badge variant={badge.variant}>{badge.label}</Badge>
                      </p>
                      <p className="text-sm text-muted-foreground">
                        責任者：{personName(byId.get(runsAs))}
                        {job.needsUpdate ? <>　{JOB_ROW_NOT_SHOWN}</> : isSetTrigger(job.trigger) ? <>　いつ：{setWatchTriggerText(job.trigger)}</> : isKnownJobTrigger(job.trigger) ? <>　いつ：{jobTriggerText(job.trigger)}</>
                          // No trigger and not a shape it cannot show: the version is hidden from this viewer (it names a
                          // やること or a place they cannot read) — said as such, never what it names.
                          : job.trigger === undefined && <>　{JOB_VERSION_HIDDEN}</>}
                      </p>
                      <p className="text-sm">{job.waiting === 'NOT_ACCEPTED' ? (job.you?.mustAccept === true ? 'あなたが受け取ると動きます' : `${personName(byId.get(runsAs))}さんが受け取ると動きます`) : jobRunsText(job.waiting, job.pausedReason, job.placement)}</p>
                      {/* A job from a member's proposal: the stored proposer (never the responsible person read as one) and its state. */}
                      {job.proposal && (
                        <p className="text-small text-muted-foreground" aria-label="案">
                          {personName(byId.get(job.proposal.proposerId))}さんからの案（{proposalStateText(job.proposal)}）
                        </p>
                      )}
                      {/* An event job's chain that stopped (owner decision ①): its cause as the server words it for this viewer. */}
                      {job.chainStopped && (
                        <p role="status" className="text-sm text-destructive">
                          {job.chainStopped.why}。{JOB_CHAIN_STOPPED_ASK}（責任者がアプリで選ぶか、「直す」で見張るやることを選びます）
                        </p>
                      )}
                      {newerDraft && (
                        <p className="text-xs text-muted-foreground">
                          新しい版（第{job.latestVersion}版）が承認待ちです。承認するまでは第{job.approvedVersion}版のとおりに動きます。
                          {job.actingUserId !== runsAs && <>次の版では責任者が{personName(byId.get(job.actingUserId))}さんになります（未承認）。</>}
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground">
                        次は {job.nextSlot ? `${jobSlotText(job.nextSlot)}${job.placement === 'cloud' ? '（クラウドの実行係は、そのあとの夜に動かします）' : ''}` : job.approvedVersion === null ? '承認すると決まります'
                          : isRecordTrigger(job.trigger) ? '見張っているやることが、きっかけの状態になったとき'
                          // A set watch (4b-4 PR7): every matching record from now on; its occurrences are shown to attendees only.
                          : isSetTrigger(job.trigger) ? '条件に合うものが来たとき（回は、その会議に出た人にだけ見えます）'
                          // A version hidden from this viewer (no trigger, not a shape it cannot show): nothing it names is said.
                          : job.trigger === undefined && !job.needsUpdate ? '表示できません' : 'ありません'}
                        {'　'}前回 {job.lastOccurrence && last ? `${jobSlotText(job.lastOccurrence.dueSlot)}　${last.label}`
                          // A set watch's occurrences are shown to the meeting's attendees only: none seen is not none made.
                          : isSetTrigger(job.trigger) ? 'あなたに見える回はまだありません' : 'まだありません'}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <Button variant="outline" size="sm" onClick={() => setEditing({ job })} disabled={!members.data || job.state === 'retired' || job.needsUpdate === true}>直す</Button>
                      {job.state === 'paused' ? (
                        <Button variant="outline" size="sm" onClick={() => void act('再開しました', () => jobsApi.resume(companyId, job.id))}>再開する</Button>
                      ) : job.state !== 'retired' ? (
                        <Button variant="outline" size="sm" onClick={() => void act('止めました', () => jobsApi.pause(companyId, job.id))}>止める</Button>
                      ) : null}
                      <Button variant="ghost" size="sm" aria-expanded={historyOf === job.id} onClick={() => setHistoryOf(historyOf === job.id ? null : job.id)}>
                        回の記録
                      </Button>
                    </div>
                  </div>
                  {historyOf === job.id && <JobOccurrences jobId={job.id} placement={job.placement} setWatch={isSetTrigger(job.trigger)} nameOf={(userId) => personName(byId.get(userId))} />}
                </li>
              )
            })}
          </ul>
        </Card>
      )}

      {jobs.data && !jobs.data.stopped && (
        <Card className="mt-6 flex flex-wrap items-center gap-3 px-5 py-4" aria-label="自動の仕事をすべて止める">
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">困ったときは、この会社の自動の仕事をまとめて止められます。止めている間の仕事は、あとで動かせるようにしても動きません。</p>
          <Button variant="destructive" onClick={() => setConfirmStop(true)}>すべて止める</Button>
        </Card>
      )}

      {editing && (
        <JobFormDialog
          job={editing.job}
          members={memberList}
          defaultActingUser={user?.id ?? memberList[0]?.userId ?? ''}
          onClose={() => setEditing(null)}
          onSaved={() => jobs.reload()}
        />
      )}
      {approving && (
        <JobApproveDialog
          job={approving}
          members={memberList}
          myUserId={user?.id ?? null}
          jobs={list}
          onClose={() => setApproving(null)}
          onApproved={(next) => { replace(next); proposalsMoved() }}
          onRefused={(err) => { if (proposalDecidedElsewhere(err)) { proposalsMoved(); jobs.reload() } }}
        />
      )}
      {accepting && (
        <JobAcceptDialog
          job={accepting}
          members={memberList}
          onClose={() => setAccepting(null)}
          onAccepted={(next) => replace(next)}
        />
      )}
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title="自動の仕事をすべて止めますか？"
        description="この会社のすべての自動の仕事が動かなくなります。止めている間の仕事は、あとで動かせるようにしても動きません。"
        confirmLabel="すべて止める"
        onConfirm={() => setStopped(true)}
      />
    </div>
  )
}
