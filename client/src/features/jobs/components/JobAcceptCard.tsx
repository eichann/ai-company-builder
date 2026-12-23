// 「自動の仕事の受け取り」 beside the 受け箱's list (UX check 12-23 ★4): the member's jobs waiting for their 「受け取る」, each
// with its lines and one button — accepted here, never by going to the settings screen. Read afresh each time it opens
// (its key is the opening); it stays open after a press (several may wait) and says when nothing waits any more.
import { SpinnerGap } from '@phosphor-icons/react'
import { Button, Callout } from '../../../shared/ui/primitives'
import { useMyJobs } from '../hooks/useMyJobs'
import { JobAcceptance } from './JobAcceptance'

export default function JobAcceptCard({ companyId }: { companyId: string }) {
  const { loadRef, jobs, error, message, busy, accept, autoRunOff, turnOnAutoRun } = useMyJobs(companyId)
  const waiting = jobs?.filter(j => j.toAccept) ?? []
  return (
    <div ref={loadRef} className="space-y-4 p-4">
      {error && <Callout tone="danger" role="alert">{error}</Callout>}
      {!jobs && !error ? (
        <div className="flex items-center gap-2 text-body text-text-muted"><SpinnerGap size={16} className="animate-spin" />読み込み中…</div>
      ) : jobs && waiting.length === 0 ? (
        <p className="text-body text-text-muted">引き受けを待っている自動の仕事はありません。</p>
      ) : (
        waiting.map(job => (
          <div key={job.id} data-job-accept={job.id} className="rounded-control border border-border p-4">
            <JobAcceptance job={job} busy={busy} onAccept={j => void accept(j)} />
          </div>
        ))
      )}
      {message && <p role="status" className="text-small text-text-muted">{message}</p>}
      {autoRunOff && <Button size="sm" variant="primary" disabled={busy} onClick={() => void turnOnAutoRun()}>自動で進めるを入れる</Button>}
    </div>
  )
}
