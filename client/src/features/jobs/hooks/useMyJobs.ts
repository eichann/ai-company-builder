// 「自動の仕事」: the jobs the member is responsible for, as the server sees them, and their own acts on them.
import { useCallback, useRef, useState } from 'react'
import type { JobActionResult, MyJob } from '../../../../shared/jobs'
import { acceptJob, getAutoRun, getMyJobs, pauseJob, resumeJob, rewatchJob, turnOnAutoRun as switchOnAutoRun } from '../api'
import { acceptedText, runsLine, startsOnThisPc } from '../model'
import { jobPausedText } from '../../../../../shared/core/job-words'

export function useMyJobs(companyId: string) {
  const [jobs, setJobs] = useState<MyJob[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Just accepted a job that starts on this PC while the member's 「AI が自動で進める」 is off (and the company allows it): one press turns it on.
  const [autoRunOff, setAutoRunOff] = useState(false)

  const reload = useCallback(async (): Promise<MyJob[] | null> => {
    const r = await getMyJobs(companyId)
    if (r.success) { setJobs(r.jobs); setError(null); return r.jobs }
    setError(r.error)
    return null
  }, [companyId])

  // The first load starts when the section's element mounts (a callback ref, committed like an
  // effect): the renderer's effect count is capped (renderer-structure.md "Effects").
  const loadedFor = useRef<string | null>(null)
  const loadRef = useCallback((el: HTMLElement | null) => {
    if (!el || loadedFor.current === companyId) return
    loadedFor.current = companyId
    void reload()
  }, [companyId, reload])

  /** `done`: the words from the job as the server answers after the act (it may still not run: paused, stopped, a PC job). */
  const run = useCallback(async (jobId: string, act: () => Promise<JobActionResult>, done: (after: MyJob | null) => string | Promise<string>) => {
    setBusy(true)
    setMessage(null)
    setAutoRunOff(false)
    try {
      const r = await act()
      const after = await reload()
      setMessage(r.success ? await done(after?.find(j => j.id === jobId) ?? null) : r.error)
    } finally {
      setBusy(false)
    }
  }, [reload])

  const accept = useCallback((job: MyJob) => {
    const v = job.toAccept
    if (!v?.fingerprint) return Promise.resolve()
    return run(job.id, () => acceptJob(companyId, job.id, v.version, v.fingerprint as string), async after => {
      // Read what the member's switch is now, only for a job it gates; not read (offline, an older app) → said, not judged.
      const autoRun = after && after.waiting === null && startsOnThisPc(after)
        ? await getAutoRun(companyId)
        : null
      setAutoRunOff(!!autoRun && !autoRun.on && autoRun.allowed)
      return acceptedText(after, autoRun)
    })
  }, [companyId, run])

  /** The member's own press: 「AI が自動で進める」 on (what 設定 › AI に任せること does), then what holds now is said. */
  const turnOnAutoRun = useCallback(async () => {
    setBusy(true)
    try {
      const r = await switchOnAutoRun(companyId)
      if (r?.success && r.switches.autoRun.on) { setAutoRunOff(false); setMessage('「AI が自動で進める」を入れました。次の回から動きます。') }
      else setMessage(r && !r.success ? r.error : 'うまくいきませんでした。少し待ってから、もう一度押してください。')
    } finally {
      setBusy(false)
    }
  }, [companyId])
  const pause = useCallback((job: MyJob) => run(job.id, () => pauseJob(companyId, job.id), () => `止めました。${jobPausedText(job.trigger)}`), [companyId, run])
  const resume = useCallback((job: MyJob) => run(job.id, () => resumeJob(companyId, job.id), after => `再開しました。${after ? runsLine(after) : ''}`), [companyId, run])

  /** Stage 4a ①: watch this やること next (the member's own press). */
  const rewatch = useCallback((job: MyJob, recordId: string) => {
    if (job.approvedVersion === null) return Promise.resolve()
    return run(job.id, () => rewatchJob(companyId, job.id, job.approvedVersion as number, recordId), () => '見張るやることを選び直しました。次はこのやることが終わったときに動きます。')
  }, [companyId, run])

  return { loadRef, jobs, error, message, busy, accept, pause, resume, rewatch, reload, autoRunOff, turnOnAutoRun }
}
