import { useCallback, useRef, useState } from 'react'
import type { MeetingFindingsPressKind, MeetingFindingsView } from '../../../../shared/minutes-app'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { getMeetingFindings, onMeetingsMayHaveChanged, pressMeetingFindings } from '../api'

const NOT_READ = '会議で分かったことを読み込めませんでした。'

/**
 * 「会議で分かったこと」 of one meeting. Hiding changes neither the meeting nor its version, so the list is read again when
 * records may have changed, when the member comes back to the window, and on `reload` (the part was opened): what someone
 * hid does not stay readable on a card left open. Only the latest answer counts, and none is asked while a press runs.
 * A read again that fails keeps what was shown; one that answers nothing takes it off the screen.
 */
export function useMeetingFindings(companyId: string, meetingId: string) {
  const [view, setView] = useState<MeetingFindingsView | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const pressing = useRef(false)

  const read = useCallback(async () => {
    const call = ++latest.current
    const r = await getMeetingFindings(companyId, meetingId).catch(() => ({ success: false as const, error: NOT_READ }))
    if (call !== latest.current) return
    setFailed(r.success ? null : r.error)
    if (r.success) setView(r.findings)
  }, [companyId, meetingId])
  const reload = useCallback(() => { if (!pressing.current) void read() }, [read])

  const subscribe = useCallback((listener: (payload: undefined) => void) => {
    const again = () => listener(undefined)
    again()
    const stop = onMeetingsMayHaveChanged(companyId, again)
    window.addEventListener('focus', again)
    return () => { stop(); window.removeEventListener('focus', again); latest.current++ }
  }, [companyId])
  useIpcEvent(subscribe, reload)

  /** A press on the list of `version`. Refused, the list is read again before anything else can be pressed; answers why. */
  const press = async (kind: MeetingFindingsPressKind, finding: string, version: string): Promise<string | null> => {
    pressing.current = true
    setBusy(true)
    latest.current++
    try {
      const r = await pressMeetingFindings(companyId, meetingId, kind, version, finding).catch(() => ({ success: false as const, error: 'できませんでした。もう一度お試しください。' }))
      if (r.success) {
        setView(r.findings)
        return null
      }
      await read()
      return 'changed' in r && r.changed ? '内容が変わったので、新しくしました。' : r.error
    } finally {
      pressing.current = false
      setBusy(false)
    }
  }
  return { view, failed: view === null ? failed : null, busy, reload, press }
}
