'use client'

// A job's occurrences (回の記録, jobs.md "The screens") and 「もう一度」 (B PR 5b): only on an occurrence the server says
// may run again (`retry`), after a confirmation; otherwise why not, in plain words. An outside operation whose result
// is unknown is settled first (作られていた／作られていなかった), as the responsible person found it. The server decides.
// An event occurrence (stage 4a / 4b-3) is listed only for a viewer who reads its record (the server leaves the others out),
// with exactly the fields the server's D11 rights give this viewer; it is pressed on the occurrence routes only.
import { useState } from 'react'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { ListSkeleton } from '@/components/app/states'
import { Button } from '@/components/ui/button'
import { jobsApi, type JobOccurrenceView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeJobError } from '@/lib/errors'
import { useQuery } from '@/lib/use-query'
import { CLOUD_NIGHT } from '../../../../shared/core/cloud-run-limits'
import { SET_WATCH_SEEN_NOTE, jobMadeBeforeText, jobOccurrenceText, jobOperationKindText, jobRetryBlockText, jobSlotText } from '../../../../shared/core/job-words'

type Asking =
  | { kind: 'retry'; occ: JobOccurrenceView }
  | { kind: 'reconcile'; occ: JobOccurrenceView; key: string; what: string; done: boolean; seen?: string }

/** An ISO instant as 「11月12日 10:05」 (this computer's time). */
function whenText(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * What the confirmation says will happen after 「もう一度」 (and, first, what earlier runs already made). An event occurrence
 * on the PC (`event`, stage 4b-3) runs only while its watched やること still asks for it — the server checks before the AI
 * starts and at every call, and stops it otherwise.
 */
export function retryConfirmText(placement: 'e' | 'a' | 'cloud' | 'auto' | null | undefined, made: ReadonlyArray<{ kind: string; count: number }> = [], event = false): string {
  const before = jobMadeBeforeText(made)
  return (before ? `${before}もう一度すると、また作られることがあります。` : '') + (placement === 'a' && event
    ? 'この回を、もう一度動かします。責任者のアプリが開いていて「自動で進める」が入っているときに、責任者の PC の AI が始めます。きっかけのやることが今もその状態で、担当が責任者のままのときだけ動きます（途中で変わったら止めます）。期限は今から数え直します。やることが作られるのは、この回で1つだけです。'
    : placement === 'a'
    ? 'この回を、もう一度動かします。責任者のアプリが開いていて「自動で進める」が入っているときに、責任者の PC の AI が始めます。期限は今から数え直します。やることが作られるのは、この回で1つだけです。'
    : placement === 'auto'
    ? 'この回を、もう一度動かします。責任者のアプリが開いていて「自動で進める」が入っているときに、責任者の PC の AI が始めます。PC が途中で使えなくなったら、責任者のクラウドの実行係が続きを進めます。期限は今から数え直します。やることが作られるのは、この回で1つだけです。'
    : placement === 'cloud'
    ? `この回を、もう一度動かします。夜（${CLOUD_NIGHT.from}〜翌 ${CLOUD_NIGHT.until}）のうちに、責任者のクラウドの実行係が責任者自身の契約で始めます。期限は今から数え直し、それまでに夜が来ないときは動きません。やることが作られるのは、この回で1つだけです。`
    : placement === 'e'
    ? 'この回を、もう一度動かします。数分のうちに、やることを作り直します（この回で1つだけです）。期限は今から数え直します。'
    // Where it runs is not shown to this viewer (a hidden version): neither the server's nor the PC's words.
    : 'この回を、もう一度動かします。期限は今から数え直します。やることが作られるのは、この回で1つだけです。')
}

/** A job's occurrences (newest first): when, what became of it and why, in plain words — and 「もう一度」 where it works. */
export function JobOccurrences({ jobId, placement, setWatch = false, nameOf }: {
  jobId: string
  placement?: 'e' | 'a' | 'cloud' | 'auto' | null
  /**
   * A set watch (schema 5, 4b-4 PR7): the server lists its occurrences only to someone who attended the meeting (memo §2-5),
   * so an owner / admin who did not sees none — said, so an empty list is not read as 「動いていない」.
   */
  setWatch?: boolean
  nameOf: (userId: string) => string
}) {
  const { companyId } = useCompany()
  const list = useQuery(`job-occurrences:${companyId}:${jobId}`, () => jobsApi.occurrences(companyId, jobId))
  const [asking, setAsking] = useState<Asking | null>(null)

  const confirm = async () => {
    if (!asking) return
    try {
      if (asking.kind === 'retry') {
        await jobsApi.retryOccurrence(companyId, jobId, asking.occ.id)
        toast.success('この回をもう一度動かします')
      } else {
        await jobsApi.reconcileOccurrence(companyId, jobId, asking.occ.id, asking.key, asking.done, asking.seen)
        toast.success('確かめた結果を残しました')
      }
      list.reload()
    } catch (err) {
      toast.error('できませんでした', { description: describeJobError(err) })
      list.reload()
      throw err
    }
  }

  if (list.error && !list.data) return <p role="alert" className="text-sm text-destructive">{describeJobError(list.error)}</p>
  if (!list.data) return <ListSkeleton rows={2} />
  const seen = setWatch && <p className="text-small text-muted-foreground" role="note">{SET_WATCH_SEEN_NOTE}</p>
  if (list.data.occurrences.length === 0) return <>{seen}<p className="text-sm text-muted-foreground">{setWatch ? 'あなたに見える回はありません。' : 'まだ回がありません。'}</p></>
  return (
    <>
      {seen}
      <ul aria-label="回の記録" className="space-y-1 rounded-md border bg-muted/30 px-3 py-2 text-sm">
        {list.data.occurrences.map((o) => {
          const words = jobOccurrenceText(o.state, o.outcomeCode)
          const slot = jobSlotText(o.dueSlot)
          return (
            <li key={o.id} className="space-y-1" aria-label={`${slot}の回`}>
              <div className="flex flex-wrap gap-x-3">
                <span className="tabular-nums">{slot}</span>
                {/* An event occurrence: its slot is the event's time (never its delivery number, never the record). */}
                {o.kind === 'event' && <span className="text-small text-muted-foreground">出来事</span>}
                <span className="font-medium">{words.label}</span>
                {words.why && <span className="text-muted-foreground">{words.why}</span>}
                <span className="text-xs text-muted-foreground">第{o.jobVersion}版</span>
              </div>
              {o.retriedBy && o.retriedAt && (
                <p className="text-xs text-muted-foreground">
                  {nameOf(o.retriedBy)}さんが「もう一度」を押しました（{whenText(o.retriedAt)}{(o.retries ?? 0) > 1 ? `、${o.retries}回目` : ''}）
                </p>
              )}
              {jobMadeBeforeText(o.madeBefore ?? []) && (
                <p className="text-xs text-muted-foreground">{jobMadeBeforeText(o.madeBefore ?? [])}</p>
              )}
              {(o.unknownOperations ?? []).map((op) => {
                const what = jobOperationKindText(op.kind)
                return (
                  <div key={op.key} className="flex flex-wrap items-center gap-2 text-xs">
                    <span>{what}が作られたか分かりません。責任者に確かめてもらってから選んでください。</span>
                    <Button size="sm" variant="outline" onClick={() => setAsking({ kind: 'reconcile', occ: o, key: op.key, what, done: true, seen: op.updatedAt })}>作られていた</Button>
                    <Button size="sm" variant="outline" onClick={() => setAsking({ kind: 'reconcile', occ: o, key: op.key, what, done: false, seen: op.updatedAt })}>作られていなかった</Button>
                  </div>
                )
              })}
              {o.retry && (o.retry.allowed ? (
                <Button size="sm" variant="outline" onClick={() => setAsking({ kind: 'retry', occ: o })}>もう一度</Button>
              ) : (
                <p className="text-xs text-muted-foreground">「もう一度」はできません：{jobRetryBlockText(o.retry.why)}</p>
              ))}
            </li>
          )
        })}
      </ul>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => { if (!open) setAsking(null) }}
        destructive={false}
        title={asking?.kind === 'reconcile' ? `${asking.what}は${asking.done ? '作られていた' : '作られていなかった'}、で合っていますか？` : `${asking ? jobSlotText(asking.occ.dueSlot) : ''}の回をもう一度動かしますか？`}
        description={asking?.kind === 'reconcile'
          ? (asking.done
            ? '作られていたことにします。もう一度動かしたとき、AI がまた作ることがあります。'
            : '作られていなかったことにします。もう一度動かすと、AI がもう一度作ります。')
          : retryConfirmText(placement, asking?.occ.madeBefore ?? [], asking?.occ.kind === 'event')}
        confirmLabel={asking?.kind === 'reconcile' ? 'はい' : 'もう一度'}
        onConfirm={confirm}
      />
    </>
  )
}
