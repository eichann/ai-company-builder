'use client'

// 「自動の仕事」 of one business (design memo 「きっかけで動く手順」, whole check 3 item 大①): for each step the business
// starts at a time of day (`when:`), the one person whose PC runs it. Nobody chosen = it never runs; the chosen person
// accepts it on 「自動の仕事」 in their ACB before it runs (the view does not say whether they did, so this screen never
// says it runs). The server decides every rule (owner / admin only, a person who can see the business's records only).
import { useState } from 'react'
import { toast } from 'sonner'
import { Clock } from '@phosphor-icons/react'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { pluginsApi, type Member, type StepJobView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { APP_MY_JOBS } from '@/lib/jobs'
import { useQuery } from '@/lib/use-query'

export function StepJobsSection({ pluginId, members, nameOf }: {
  pluginId: string
  members: Member[]
  nameOf: (id: string) => string
}) {
  const { companyId } = useCompany()
  const jobs = useQuery(`plugin-step-jobs:${companyId}:${pluginId}`, () => pluginsApi.stepJobs(companyId, pluginId))
  // Only a list that loaded and is empty hides the section: a failure is said, never hidden.
  if (jobs.error && !jobs.data) {
    return (
      <section className="space-y-2" aria-label="自動の仕事">
        <Callout variant="danger" role="alert">
          自動の仕事を読み込めませんでした：{describeError(jobs.error)}
        </Callout>
        <Button size="sm" variant="outline" onClick={jobs.reload}>もう一度読み込む</Button>
      </section>
    )
  }
  const steps = jobs.data?.steps ?? []
  if (steps.length === 0) return null
  const replace = (next: StepJobView) => jobs.setData((prev) => ({ steps: (prev?.steps ?? []).map((s) => (s.step === next.step ? next : s)) }))
  return (
    <section className="space-y-3" aria-label="自動の仕事">
      <h3 className="flex items-center gap-2 text-body font-medium"><Clock size={14} />自動の仕事</h3>
      <p className="text-small text-muted-foreground">
        決まった時刻に、選んだ人の PC の AI が動かす手順です。手順ごとに1人選びます。選べるのは、この業務の記録を見られる人です。
        選ばれた人が自分の ACB の{APP_MY_JOBS}で受け取るまでは動きません。
      </p>
      {steps.map((s) => (
        <StepJob key={`${s.step}:${s.responsible ?? ''}`} pluginId={pluginId} job={s} members={members} nameOf={nameOf}
          onChanged={replace} />
      ))}
    </section>
  )
}

function StepJob({ pluginId, job, members, nameOf, onChanged }: {
  pluginId: string
  job: StepJobView
  members: Member[]
  nameOf: (id: string) => string
  onChanged: (next: StepJobView) => void
}) {
  const { companyId } = useCompany()
  // Only whom the server accepts (members who see the records); the one chosen now stays listed even if no longer one of them.
  const options = members.filter((m) => job.choosable.includes(m.userId) || m.userId === job.responsible)
  // Nobody chosen yet: the person the business names for this step comes first (its `runs_as`, a hint), else the only one
  // who can be chosen. Saved only on the press.
  const [userId, setUserId] = useState(job.responsible ?? job.suggested[0] ?? (job.choosable.length === 1 ? job.choosable[0] : ''))
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const changed = userId !== '' && userId !== job.responsible
  const save = async () => {
    setBusy(true)
    try {
      onChanged(await pluginsApi.chooseStepJob(companyId, pluginId, job.step, userId))
      toast.success(`「${job.label}」を動かす人を保存しました`)
    } catch (err) {
      toast.error('保存できませんでした', { description: describeError(err) })
    } finally {
      setBusy(false)
    }
  }
  const clear = async () => {
    setBusy(true)
    try {
      await pluginsApi.clearStepJob(companyId, pluginId, job.step)
      onChanged({ ...job, responsible: null, jobId: null, state: null })
      toast.success(`「${job.label}」を動かす人を外しました`)
    } catch (err) {
      toast.error('外せませんでした', { description: describeError(err) })
      throw err
    } finally {
      setBusy(false)
    }
  }
  const selectId = `step-job-${job.step}`
  return (
    <fieldset className="space-y-2 rounded-control border p-3" aria-label={job.label}>
      <legend className="px-1 text-body">{job.label}</legend>
      {job.responsible === null
        ? (
          <p role="status" className="text-small text-warning">
            {job.choosable.length === 0
              ? 'この業務の記録を見られる人がいないため、まだ選べません。先に「見られる人」を決めてください。'
              : job.suggested.length > 0
                ? `まだ誰も選ばれていません。この業務では${job.suggested.map((id) => `${nameOf(id)}さん`).join('・')}が動かす人とされています。よければ［この人にする］を押してください。`
                : 'まだ誰も選ばれていません。選ぶまで、この手順は動きません。'}
          </p>
        )
        : (
          <p className="text-small text-muted-foreground">
            いま動かす人：{nameOf(job.responsible)}。{nameOf(job.responsible)}さんに、ACB の{APP_MY_JOBS}で内容を確かめて引き受けてもらってください。
          </p>
        )}
      {job.state === 'paused' && (
        <Callout variant="paused" role="status">この手順の自動の仕事は止まっています。管理画面の「自動の仕事」で理由を確かめて、再開できます。</Callout>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={selectId} className="text-small text-muted-foreground">動かす人</label>
        <select id={selectId} className="h-9 rounded-control border bg-transparent px-2 text-body" value={userId} disabled={busy}
          onChange={(e) => setUserId(e.target.value)}>
          <option value="">（選んでください）</option>
          {options.map((m) => <option key={m.userId} value={m.userId}>{m.name || m.email || '（メンバー）'}</option>)}
        </select>
        <Button size="sm" disabled={busy || !changed} onClick={save}>この人にする</Button>
        {job.responsible !== null && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(true)}>動かす人を外す</Button>
        )}
      </div>
      <ConfirmDialog open={confirming} onOpenChange={setConfirming} title={`「${job.label}」を動かす人を外しますか？`}
        description="外すと、この手順の自動の仕事は使わなくなり、時刻になっても動きません。もう一度動かすには、人を選び直して引き受けてもらいます。"
        confirmLabel="外す" cancelLabel="やめる" onConfirm={clear} />
    </fieldset>
  )
}
