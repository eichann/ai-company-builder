import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { RecordViewSummary } from '../../shared/record-views'
import { getRecordCard } from '../features/records/api'
import { useIpcEvent } from '../shared/hooks/useIpcEvent'
import { preparedFor } from './preparedNext'

/** What the shell hands the meeting's card. */
export interface NextToConfirmSource {
  /** The ids of the member's あなた待ち now. */
  waiting: ReadonlySet<string>
  /** The card each kind already has (the mail's, the approval's). */
  renderPrepared: (record: RecordViewSummary) => ReactNode
  /** Set by ［はい］ on a row: the meeting to bring its card into view for, once. */
  reveal?: { recordId: string; done: boolean } | null
}

/** Into view, and kept there while the card reads itself in — until the person does anything, or two seconds passed. */
function bringIntoView(element: HTMLElement): void {
  const observer = new ResizeObserver(() => element.scrollIntoView({ block: 'nearest' }))
  const theirs = new AbortController()
  const stop = () => { observer.disconnect(); theirs.abort() }
  for (const act of ['wheel', 'pointerdown', 'keydown'] as const) window.addEventListener(act, stop, { signal: theirs.signal, passive: true })
  setTimeout(stop, 2000)
  observer.observe(element)
}

/**
 * Under a meeting's まとまり: what was prepared for the meeting and is the member's own to confirm, in the card it always
 * has. Drawn once the question above is answered (`open`); nothing while there is none, and nothing is said to be on its
 * way. It is below what is being read, so one that becomes ready later moves nothing above it; only the press that
 * answered brings it into view. One shown stays while the card is open (「送りました」 is seen).
 */
export function NextToConfirm({ companyId, recordId, open, answers, sentAbove, waiting, renderPrepared, reveal }: NextToConfirmSource & {
  companyId: string
  recordId: string
  open: boolean
  /** How often the question was answered on this card: each brings what is ready into view. */
  answers: number
  /** The mail just sent by the button above, which says so itself. */
  sentAbove?: string | null
}) {
  // `readFor`: the answer the last finished read was for (0: none yet).
  const [{ items: all, readFor }, setFound] = useState<{ items: RecordViewSummary[]; readFor: number }>({ items: [], readFor: 0 })
  const section = useRef<HTMLElement>(null)
  // Read when the card opens, when the question is answered and each time the notices were read again (`waiting` is made
  // anew then): a mail to send is not in あなた待ち, so its ids alone would not tell that one became ready.
  const read = useCallback((listener: (at: { waiting: ReadonlySet<string>; answers: number }) => void) => {
    listener({ waiting, answers })
  }, [waiting, answers])
  useIpcEvent(read, at => {
    const found = (now: RecordViewSummary[]) => setFound(was => {
      const more = now.filter(n => !was.items.some(s => s.id === n.id))
      return more.length > 0 || at.answers > was.readFor ? { items: [...was.items, ...more], readFor: Math.max(was.readFor, at.answers) } : was
    })
    void getRecordCard(companyId, recordId).then(r => found(preparedFor(r, at.waiting)), () => found([]))
  })
  const items = all.filter(i => i.id !== sentAbove)
  const drawn = open && items.length > 0
  const show = useCallback((listener: (at: { drawn: boolean; readFor: number }) => void) => { listener({ drawn, readFor }) }, [drawn, readFor])
  const shownFor = useRef(0)
  useIpcEvent(show, at => {
    const fromRow = !!reveal && reveal.recordId === recordId && !reveal.done
    // Once per answer, by the read it started: what becomes ready after that read never scrolls.
    const fromHere = at.readFor !== shownFor.current
    shownFor.current = at.readFor
    if (!at.drawn || (!fromRow && !fromHere)) return
    if (reveal && fromRow) reveal.done = true
    if (section.current) bringIntoView(section.current)
  })
  if (!drawn) return null
  return (
    <section ref={section} aria-label="次に確かめるもの" className="mt-3 space-y-2">
      <h3 className="text-small font-medium text-text">次に確かめるもの</h3>
      {items.map(r => <div key={r.id}>{renderPrepared(r)}</div>)}
    </section>
  )
}
