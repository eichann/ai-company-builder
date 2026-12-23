import { useCallback, useId, useRef, useState, type ReactNode } from 'react'
import { MAIL_WORDS, sendTarget } from '../../../../shared/outbound-mail'
import type { OutboundMailView } from '../../../../../shared/types/outbound-mail'
import { useInView } from '../../../shared/hooks/useInView'
import { PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'

/** How long a mail stays on screen before a press on it sends: longer than a second click, shorter than reading it. */
const SETTLE_MS = 1000
const LOOK_MS = 250

/**
 * The person has the whole element before them: in the window in front, its top and its bottom on screen, and nothing of
 * this page (a dialog, a menu, the edge of a scrolling pane) over them.
 */
function inPlainSight(el: HTMLElement | null): boolean {
  if (!el || !document.hasFocus()) return false
  const r = el.getBoundingClientRect()
  return [r.top + 2, r.bottom - 2].every(y => el.contains(document.elementFromPoint(r.left + r.width / 2, y)))
}

/**
 * A mail's send button, with the line just above it saying whom it goes to: a chat scrolls to its bottom by itself, so in a
 * low window the card's own top may never have been seen. One press sends, and nothing takes it back, so only a press meant
 * for this very text counts: that line and the button have been in plain sight together for `SETTLE_MS`, and are so at
 * the press. Key it by the draft's id and hash — a text that replaced another, the next mail
 * of a list and a card a plugin just opened are each a new button, however soon it lies under the pointer. The rest of a
 * double click and a key held down never count. A press too early is answered (`onEarly`), not swallowed; the look stays the
 * same (no countdown), and assistive tools hear that it is not ready.
 */
export function MailSendButton({ draft, disabled, quiet = false, lead, onSend, onEarly, children }: {
  /** The draft the press sends: where it goes is said above the button. */
  draft: OutboundMailView
  disabled: boolean
  /** Not the row's main button. */
  quiet?: boolean
  /** The row's main button, when this is not it: before this one, under the line. */
  lead?: ReactNode
  onSend: () => void; onEarly: () => void; children: ReactNode
}) {
  const [settled, setSettled] = useState(false)
  const lineId = useId()
  const line = useRef<HTMLParagraphElement>(null)
  const button = useRef<HTMLButtonElement | null>(null)
  const timer = useRef<number>()
  const seen = () => inPlainSight(line.current) && inPlainSight(button.current)
  // The observer only says when to look (not while the card is scrolled away); what counts is `seen`.
  const watch = useInView<HTMLButtonElement>(inView => {
    window.clearInterval(timer.current)
    if (!inView) { setSettled(false); return }
    // Looked at again and again, not once at the end: a second spent behind a dialog or another window is not a second read.
    let ms = 0
    timer.current = window.setInterval(() => {
      ms = seen() ? ms + LOOK_MS : 0
      if (ms < SETTLE_MS) return
      window.clearInterval(timer.current)
      setSettled(true)
    }, LOOK_MS)
  })
  const buttonRef = useCallback((el: HTMLButtonElement | null) => { button.current = el; watch(el) }, [watch])
  const to = sendTarget(draft)
  return (
    <>
      <p ref={line} id={lineId} data-mail-to className="w-full break-words text-small text-text">
        <span className="text-text-muted">{MAIL_WORDS.sendTo}：</span>
        {to === null ? MAIL_WORDS.sendToThread : <>
          {to.shown.map((r, i) => <span key={r.ref}>{i > 0 && '、'}{r.name ? `${r.name} <${r.email}>` : r.email}{r.firstTime && <span className="font-medium text-warning-text">（{MAIL_WORDS.sendToFirst}）</span>}</span>)}
          {to.more > 0 && <span>{MAIL_WORDS.sendToMore(to.more)}{to.moreFirst > 0 && <span className="font-medium text-warning-text">（{MAIL_WORDS.sendToMoreFirst(to.moreFirst)}）</span>}</span>}
        </>}
        {to !== null && to.files > 0 && <span className="ml-2 inline-block text-text-muted">{MAIL_WORDS.sendToFiles(to.files)}</span>}
      </p>
      {lead}
      <button ref={buttonRef} type="button" data-mail-send aria-describedby={lineId} disabled={disabled} aria-disabled={!settled || undefined}
        className={quiet ? 'rounded-control border border-border-control px-3 py-1.5 text-small text-text hover:bg-surface-sunken disabled:opacity-disabled' : `rounded-control px-3 py-1.5 text-small font-medium ${PRIMARY_ACTION}`}
        onKeyDown={e => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault() }}
        onClick={e => {
          if (e.detail > 1) return
          if (settled && seen()) onSend()
          else onEarly()
        }}>{children}</button>
    </>
  )
}
