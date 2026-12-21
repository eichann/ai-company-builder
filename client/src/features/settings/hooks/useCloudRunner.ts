// 「クラウドで動かす」: whether the member's own subscription is connected to their cloud runner, and the wait after
// ［クラウドに自分の契約をつなぐ］ (the browser does the rest; we ask again every 3 s for 15 min, the page's own life).
import { useCallback, useRef, useState } from 'react'
import { CLOUD_RUNNER_OPENED_TEXT, type MyCloudRunner } from '../../../../shared/cloud-runner'
import { useInterval } from '../../../shared/hooks/useInterval'
import { connectCloudRunner, getCloudRunnerStatus } from '../api'

const POLL_MS = 3000
const WAIT_MS = 15 * 60 * 1000

const connectedOf = (d: MyCloudRunner | null) => !!d && d.setUp && d.connected

export function useCloudRunner(companyId: string) {
  const [data, setData] = useState<MyCloudRunner | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** While waiting for the browser (not connected before): when to give up. */
  const [waiting, setWaiting] = useState<{ until: number } | null>(null)

  // Reads may overlap (the wait's polls, ［読み直す］): only the newest one's answer is shown.
  const asked = useRef(0)
  const reload = useCallback(async () => {
    const mine = ++asked.current
    const r = await getCloudRunnerStatus(companyId)
    if (mine !== asked.current) return { success: false as const, offline: false, error: '' }
    if (r.success) { setData(r.data); setError(null) } else setError(r.error)
    return r
  }, [companyId])

  // The first load starts when the section's element mounts (a callback ref, committed like an effect).
  const loadedFor = useRef<string | null>(null)
  const loadRef = useCallback((el: HTMLElement | null) => {
    if (!el || loadedFor.current === companyId) return
    loadedFor.current = companyId
    void reload()
  }, [companyId, reload])

  useInterval(() => {
    if (!waiting) return
    if (Date.now() > waiting.until) { setWaiting(null); setMessage(null); return }
    void reload().then(r => {
      // Connected now: the wait is over.
      if (r.success && connectedOf(r.data)) { setWaiting(null); setMessage(null) }
    })
  }, waiting ? POLL_MS : null)

  const connect = useCallback(async () => {
    setBusy(true)
    try {
      const r = await connectCloudRunner(companyId)
      if (!r.success) { setMessage(r.error); return }
      setMessage(CLOUD_RUNNER_OPENED_TEXT)
      // Waited for only when not connected yet: つなぎ直す may change nothing the status shows (a subscription with no
      // expiry), so the member reads it again with ［読み直す］ instead of a wait that would never end.
      if (!connectedOf(data)) setWaiting({ until: Date.now() + WAIT_MS })
    } finally {
      setBusy(false)
    }
  }, [companyId, data])

  return { loadRef, data, error, message, busy, waiting: waiting !== null, connect, reload }
}
