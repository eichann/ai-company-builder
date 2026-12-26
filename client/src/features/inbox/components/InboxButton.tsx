import { Tray } from '@phosphor-icons/react'
import { NewDot } from '../../../shared/ui/primitives'
import { countText, decideButtonName, inboxButtonName } from '../model'
import { keyHints } from '../../../shared/lib/keyHints'

interface Counts {
  /** 新着: notices not looked at yet (`InboxView.counts.news`). */
  news: number
  /** あなた待ち, counted as the list counts it (`InboxView.counts.waiting`). */
  waiting: number
}

/**
 * The two counts (owner decision 2026-11-26, look 「2」): a soft blue 新着 and a soft red あなた待ち, a count of 0 not shown.
 * The title bar's ［受け箱］ and the destination frame's 受け箱 show these same two (UX stage 5, decision 3).
 */
export function InboxCounts({ news, waiting }: Counts) {
  return <>
    {news > 0 && <span data-inbox-news className="rounded-full bg-selected-bg px-1.5 text-caption font-strong tabular-nums text-selected-text">{countText(news)}</span>}
    {waiting > 0 && <span data-inbox-waiting className="rounded-full bg-danger-bg px-1.5 text-caption font-strong tabular-nums text-danger-text">{countText(waiting)}</span>}
  </>
}

/**
 * The new 受け箱's 「お知らせ」 tab (owner decision 2026-12-02, memo 60): no number, a small dot while something there is new
 * (新着) or still waits (a stop 決めること does not show) — the one count of 受け箱 is 決めること's.
 */
export function NoticesDot({ news, waiting }: Counts) {
  return news + waiting > 0 ? <NewDot label="新しいお知らせがあります" testId="notices-dot" /> : null
}

interface Props extends Counts {
  open: boolean
  onToggle: () => void
  /**
   * The new 受け箱 is on (memo 60): its one count, 決めること's — the same number as the strip's 受け箱 and the 決めること tab —
   * instead of 新着 and あなた待ち. Absent: today's two counts.
   */
  decide?: number
}

/**
 * The title bar's ［受け箱］: the tray icon and the two counts — no word, no solid pill. Pressing it chooses the 受け箱 place
 * (⌘J).
 */
export function InboxButton({ news, waiting, open, onToggle, decide }: Props) {
  const name = keyHints(decide === undefined ? inboxButtonName(news, waiting) : decideButtonName(decide))
  return (
    <button type="button" onClick={onToggle} aria-pressed={open} aria-label={name} title={name} data-inbox-button
      className="relative flex h-8 items-center gap-1 rounded-control px-1.5 text-text-muted transition-colors duration-fast hover:bg-surface-sunken hover:text-text aria-pressed:text-selected-text">
      <Tray size={18} weight={open ? 'fill' : 'regular'} aria-hidden />
      {decide === undefined
        ? <InboxCounts news={news} waiting={waiting} />
        : decide > 0 && <span data-inbox-decide className="rounded-full bg-selected-bg px-1.5 text-caption font-strong tabular-nums text-selected-text">{countText(decide)}</span>}
    </button>
  )
}
