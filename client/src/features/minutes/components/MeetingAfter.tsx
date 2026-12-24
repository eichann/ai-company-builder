// Under a read meeting's 〇〇: it did not move on to where the AI prepares from the meeting (the reaction to the link failed
// on the way; other preparations may have begun, so only this is said). Said only when the server says so — an older one, or a reading that failed, says nothing — with
// the one press that begins it; the server begins it once, however often it is pressed.
import { useCallback, useRef, useState } from 'react'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { SMALL_BUTTON } from '../../../shared/ui/RecordPage'
import { afterMeeting, onMeetingsMayHaveChanged } from '../api'

export function MeetingAfter({ companyId, meetingId }: { companyId: string; meetingId: string }) {
  const [notStarted, setNotStarted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const latest = useRef(0)
  const subscribe = useCallback((listener: (payload: undefined) => void) => {
    listener(undefined)
    return onMeetingsMayHaveChanged(companyId, () => listener(undefined))
  }, [companyId])
  useIpcEvent(subscribe, () => {
    const call = ++latest.current
    void afterMeeting(companyId, meetingId, false).then(r => { if (call === latest.current && r.success) setNotStarted(r.notStarted) }, () => {})
  })
  const start = async () => {
    setBusy(true)
    setNote(null)
    const call = ++latest.current
    const r = await afterMeeting(companyId, meetingId, true).catch(() => null)
    setBusy(false)
    if (!r?.success) { setNote(r?.error ?? 'できませんでした。少し待ってからもう一度お試しください。'); return }
    if (call === latest.current) setNotStarted(r.notStarted)
    setNote(r.started ? '次の段階に進めました。続きを AI に頼みました。'
      : r.notStarted ? 'まだ進められませんでした。少し待ってからもう一度お試しください。' : 'もう一度する必要はありませんでした。')
  }
  if (!notStarted) return note ? <p role="status" className="text-small text-success-text">{note}</p> : null
  return (
    <div role="alert" data-after-not-started className="flex flex-wrap items-center gap-2 rounded-control border border-warning-border bg-warning-bg px-3 py-2 text-small text-warning-text">
      <span className="min-w-0 flex-1">この会議をつないだ先が、まだ次の段階に進んでいません。{note}</span>
      <button type="button" disabled={busy} onClick={() => void start()} className={SMALL_BUTTON}>もう一度</button>
    </div>
  )
}
