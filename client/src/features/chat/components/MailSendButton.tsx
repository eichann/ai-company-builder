import { useRef, useState, type ReactNode } from 'react'
import { useInView } from '../../../shared/hooks/useInView'
import { PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'

/** How long a mail stays on screen before a press on it sends: longer than a second click, shorter than reading it. */
const SETTLE_MS = 1000

/**
 * A mail's send button. One press sends, and nothing takes it back, so only a press meant for this very text counts: the
 * button has been in view for `SETTLE_MS`. Key it by the draft's id and hash — a text that replaced another, the next mail
 * of a list and a card a plugin just opened are each a new button, however soon it lies under the pointer. The rest of a
 * double click and a key held down never count. A press too early is answered (`onEarly`), not swallowed; the look stays the
 * same (no countdown), and assistive tools hear that it is not ready.
 */
export function MailSendButton({ disabled, quiet = false, onSend, onEarly, children }: { disabled: boolean; /** Not the row's main button. */ quiet?: boolean; onSend: () => void; onEarly: () => void; children: ReactNode }) {
  const [settled, setSettled] = useState(false)
  const timer = useRef<number>()
  const inView = useInView<HTMLButtonElement>(shown => {
    window.clearTimeout(timer.current)
    if (shown) timer.current = window.setTimeout(() => setSettled(true), SETTLE_MS)
    else setSettled(false)
  })
  return (
    <button ref={inView} type="button" data-mail-send disabled={disabled} aria-disabled={!settled || undefined}
      className={quiet ? 'rounded-control border border-border-control px-3 py-1.5 text-small text-text hover:bg-surface-sunken disabled:opacity-disabled' : `rounded-control px-3 py-1.5 text-small font-medium ${PRIMARY_ACTION}`}
      onKeyDown={e => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault() }}
      onClick={e => {
        if (e.detail > 1) return
        if (settled) onSend()
        else onEarly()
      }}>{children}</button>
  )
}
