import { useCallback, useRef, useState } from 'react'
import type { CalendarPicksView } from '../../../../../shared/types/calendar'
import { Button, Card } from '../../../shared/ui/primitives'
import { addCalendarOther, getCalendarOthers, removeCalendarOther } from '../api'

/**
 * 「ほかの人の予定」 (shared/core/calendar-others.ts): the member's own list of colleagues whose calendars the AI may read
 * for them — only what Google already shows the member (the server asks Google at every read). Addresses of the
 * company's domain only; ［外す］ takes one off at once.
 */
export function CalendarOthersCard({ companyId }: { companyId: string }) {
  const [view, setView] = useState<CalendarPicksView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const reload = useCallback(async () => {
    const r = await getCalendarOthers(companyId)
    if (r.success) { setView(r.data); setError(null) } else setError(r.error)
  }, [companyId])
  // Loaded when the element mounts (a callback ref: the renderer's effect count is capped).
  const loadedFor = useRef<string | null>(null)
  const loadRef = useCallback((el: HTMLElement | null) => {
    if (!el || loadedFor.current === companyId) return
    loadedFor.current = companyId
    void reload()
  }, [companyId, reload])
  const change = async (run: () => ReturnType<typeof getCalendarOthers>, after?: () => void) => {
    setBusy(true)
    try {
      const r = await run()
      if (r.success) { setView(r.data); setError(null); after?.() } else setError(r.error)
    } finally {
      setBusy(false)
    }
  }
  const full = view !== null && view.calendars.length >= view.max
  return (
    <Card className="space-y-2 p-5" data-testid="calendar-others">
      <div ref={loadRef} />
      <p className="text-body font-medium">ほかの人の予定</p>
      <p className="text-small text-text-muted">
        ここに入れた人の予定を、AI があなたの代わりに読めます（チームの稼働をまとめるときなど）。読めるのは、あなたが Google カレンダーで見られるものだけです。
        時間だけ見られる人は時間だけ、見られなくなった人は読みません。
      </p>
      {error && <p role="alert" className="text-small text-danger-text">{error}</p>}
      {view && (
        <>
          <ul className="space-y-1">
            {view.calendars.map(c => (
              <li key={c.calendar} className="flex items-center justify-between gap-2 text-small">
                <span className="min-w-0 truncate">{c.calendar}</span>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void change(() => removeCalendarOther(companyId, c.calendar))}>外す</Button>
              </li>
            ))}
          </ul>
          {view.domain === null ? (
            <p className="text-small text-text-muted">会社の Google が用意されていないため、いまは追加できません。</p>
          ) : (
          <form
            className="flex flex-wrap items-center gap-2 pt-1"
            onSubmit={e => { e.preventDefault(); if (address.trim()) void change(() => addCalendarOther(companyId, address.trim()), () => setAddress('')) }}
          >
            <input
              type="email" value={address} onChange={e => setAddress(e.target.value)} disabled={busy || full}
              placeholder={`name@${view.domain}`} aria-label="予定を見る人のメールアドレス"
              className="min-w-0 flex-1 rounded-control border border-border-control bg-transparent px-2 py-1 text-small"
            />
            <Button size="sm" type="submit" disabled={busy || full || !address.trim()}>追加する</Button>
          </form>
          )}
          {full && <p className="text-small text-text-muted">{view.max} 人まで入れられます。使わない人を外すと追加できます。</p>}
        </>
      )}
    </Card>
  )
}
