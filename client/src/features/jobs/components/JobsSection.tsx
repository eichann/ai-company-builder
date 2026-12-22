// Settings → 「自動の仕事」 (jobs.md "The screens"): the jobs the member is the responsible person of — what
// one waiting for their 「受け取る」 will do, on whose rights, where — and their own pause / resume. The
// sentences are the ones the admin approved (shared/core/job-words.ts); the server decides everything.
import { Suspense, lazy, useState } from 'react'
import { SpinnerGap } from '@phosphor-icons/react'
import { Button, Callout, Card, SectionHeader, SubHeading } from '../../../shared/ui/primitives'
import { CloudHandOver } from './CloudHandOver'
import { JobOccurrences } from './JobOccurrences'
import { AUTOMATION_NAMES } from '../../../../shared/thing-words'
import { JobProposals } from './JobProposals'
import { RewatchPicker } from './RewatchPicker'
import { SetWatchAdd } from './SetWatchAdd'
import { JOB_CHAIN_STOPPED_ASK, JOB_GOOGLE_ADDRESS_NOTE, jobPausedText, jobRunsText, jobSlotText, jobTriggerText } from '../../../../../shared/core/job-words'
import { isSetTrigger } from '../../../../../shared/core/jobs'
import { useMyJobs } from '../hooks/useMyJobs'
import { hasSetWatch, placeLine } from '../model'
import { JobWordsList } from './JobWordsList'

// Loaded only when this section opens (the startup bundle stays as it was).
const OutsideWorks = lazy(() => import('./OutsideWorks'))

export function JobsSection({ companyId }: { companyId: string }) {
  const { loadRef, jobs, error, message, busy, accept, pause, resume, rewatch, reload } = useMyJobs(companyId)
  const waiting = jobs?.filter(j => j.toAccept) ?? []
  const others = jobs?.filter(j => !j.toAccept) ?? []
  // 「出した案」 reads its list again after a set watch is sent from here (a new key mounts it afresh).
  const [proposalsRead, setProposalsRead] = useState(0)

  return (
    <div ref={loadRef} className="space-y-5 px-8 pb-8 pt-7">
      <SectionHeader
        title={AUTOMATION_NAMES.mine}
        description="あなたが責任者の、決まった時間に動く仕事です。あなたの権限で動くので、内容を確かめて「受け取る」を押すまでは動きません。"
      />
      <Suspense fallback={null}><OutsideWorks companyId={companyId} /></Suspense>
      {!jobs && !error ? (
        <div className="flex items-center gap-2 py-10 text-body text-zinc-500"><SpinnerGap size={16} className="animate-spin" />読み込み中…</div>
      ) : !jobs ? (
        <Callout tone="danger" role="alert">{error}</Callout>
      ) : jobs.length === 0 ? (
        <p className="text-body text-zinc-600 dark:text-zinc-300">あなたが責任者の自動の仕事はありません。</p>
      ) : (
        <>
          {waiting.map(job => (
            <Card key={job.id} className="space-y-3 p-5">
              <SubHeading>{job.toAccept?.why === 'place' ? 'できたものを置く先を選び直してください' : '受け取りを待っています'}：{job.name}</SubHeading>
              {placeLine(job) && <p className="text-body text-zinc-700 dark:text-zinc-200">{placeLine(job)}</p>}
              {job.toAccept?.definition ? (
                <>
                  <JobWordsList definition={job.toAccept.definition} label={`「${job.name}」の内容`} />
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="primary" disabled={busy || !job.toAccept.fingerprint} onClick={() => void accept(job)}>
                      {job.toAccept.why === 'place' ? '置き先を選び直す' : job.deliverTo ? '置き先を選んで受け取る' : '受け取る'}
                    </Button>
                    <span className="text-small text-zinc-500">
                      {job.deliverTo ? '押すと、置き先を選ぶ画面が開きます。選んだ1か所だけに、あなたの名前で置きます。' : '受け取ると、この内容のとおりにあなたの名前で動きます。違うときは管理者に知らせてください。'}
                    </span>
                  </div>
                </>
              ) : (
                <p className="text-body text-zinc-600 dark:text-zinc-300">この仕事には、あなたが今は見られない場所が含まれているため、内容を表示できません。管理者に確かめてください。</p>
              )}
            </Card>
          ))}
          {others.length > 0 && (
            <Card className="space-y-2 p-5">
              <SubHeading>あなたの自動の仕事</SubHeading>
              <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
                {others.map(job => (
                  <li key={job.id} aria-label={job.name} className="flex flex-wrap items-center gap-2 py-2 text-body">
                    <span className="font-medium">{job.name}</span>
                    {job.trigger && <span className="text-zinc-600 dark:text-zinc-300">{jobTriggerText(job.trigger)}</span>}
                    <span className="text-zinc-600 dark:text-zinc-300">{jobRunsText(job.waiting, job.pausedReason, job.placement)}</span>
                    {job.nextSlot && job.waiting === null && job.placement !== 'a' && job.placement !== 'cloud' && job.placement !== 'auto' && <span className="text-zinc-500">次は {jobSlotText(job.nextSlot)}</span>}
                    {/* A set watch has no slot: it runs when a matching record comes (its occurrences are seen only by attendees). */}
                    {isSetTrigger(job.trigger) && job.waiting === null && <span className="text-text-muted">次は、条件に合う会議が来たとき</span>}
                    {placeLine(job) && <span className="w-full text-small text-zinc-500">{placeLine(job)}</span>}
                    {/* クラウド実行 Level 2: a 「自動」 job whose run this PC holds now can be handed to the member's cloud runner. */}
                    {job.placement === 'auto' && job.waiting === null && <CloudHandOver companyId={companyId} jobId={job.id} />}
                    {/* Said before resuming too: what came while paused never runs afterwards (jobs.md "Paused / stopped"). */}
                    {job.state === 'paused' && <span data-paused-note className="w-full text-small text-text-muted">{jobPausedText(job.trigger)}</span>}
                    {job.chainStopped && (
                      <span role="status" className="w-full text-small text-red-600 dark:text-red-400">{job.chainStopped.why}。{JOB_CHAIN_STOPPED_ASK}</span>
                    )}
                    {job.chainStopped && job.controls && job.approvedVersion !== null && (
                      <RewatchPicker companyId={companyId} busy={busy} onPick={recordId => void rewatch(job, recordId)} />
                    )}
                    {job.controls && job.state === 'active' && (
                      <Button size="sm" variant="ghost" className="ml-auto" disabled={busy} onClick={() => void pause(job)}>止める</Button>
                    )}
                    {job.controls && job.state === 'paused' && job.pausedReason === 'BY_RESPONSIBLE' && (
                      <Button size="sm" variant="ghost" className="ml-auto" disabled={busy} onClick={() => void resume(job)}>再開する</Button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {message && <p role="status" className="text-small text-zinc-600 dark:text-zinc-300">{message}</p>}
          {/* Always the same words, never about one meeting (owner memo 「4b-4 挟む部分」 S11 #4: no per-meeting notice of it). */}
          <p data-google-address-note className="text-small text-text-muted">{JOB_GOOGLE_ADDRESS_NOTE}</p>
        </>
      )}
      {/* 4b-4 PR6b: a set watch proposed from here (one per person: not offered once they have one). */}
      {jobs && !hasSetWatch(jobs) && <SetWatchAdd companyId={companyId} onSubmitted={() => setProposalsRead(n => n + 1)} />}
      {/* Member proposals: what became of the proposals sent from the AI chat or from here (also once their job is retired). */}
      <JobProposals key={proposalsRead} companyId={companyId} jobs={jobs} onChanged={() => { void reload() }} />
      {/* Stage 4b-2: also after a hand-over (the job is no longer listed above, its occurrences they ran still are). */}
      <JobOccurrences companyId={companyId} />
    </div>
  )
}
