import { useId, useRef, type ReactNode } from 'react'
import { MAIL_WORDS, sendTarget } from '../../../../shared/outbound-mail'
import type { OutboundMailView } from '../../../../../shared/types/outbound-mail'
import { whomShown } from '../../../../../shared/core/outbound-words'
import { inPlainSight, useSettledPress } from '../../../shared/hooks/useSettledPress'
import { PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'

/**
 * A mail's send button, with the line just above it saying whom it goes to: a chat scrolls to its bottom by itself, so in a
 * low window the card's own top may never have been seen. One press sends, and nothing takes it back, so only a press meant
 * for this very text counts: that line and the button have been in plain sight together a moment, and are so at
 * the press (`useSettledPress`). Key it by the draft's id and hash — a text that replaced another, the next mail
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
  const lineId = useId()
  const line = useRef<HTMLParagraphElement>(null)
  const press = useSettledPress({ also: () => inPlainSight(line.current), onPress: onSend, onEarly })
  const to = sendTarget(draft)
  // Nobody to show for a message that must name them: never pressable, on any card.
  const unread = whomShown(draft) === null
  return (
    <>
      <p ref={line} id={lineId} data-mail-to className="w-full break-words text-small text-text">
        <span className="text-text-muted">{MAIL_WORDS.sendTo}：</span>
        {unread ? MAIL_WORDS.sendToUnread : to === null ? MAIL_WORDS.sendToThread : <>
          {to.shown.map((r, i) => <span key={r.ref}>{i > 0 && '、'}{r.name ? `${r.name} <${r.email}>` : r.email}{r.firstTime && <span className="font-medium text-warning-text">（{MAIL_WORDS.sendToFirst}）</span>}</span>)}
          {to.more > 0 && <span>{MAIL_WORDS.sendToMore(to.more)}{to.moreFirst > 0 && <span className="font-medium text-warning-text">（{MAIL_WORDS.sendToMoreFirst(to.moreFirst)}）</span>}</span>}
        </>}
        {to !== null && to.files > 0 && <span className="ml-2 inline-block text-text-muted">{MAIL_WORDS.sendToFiles(to.files)}</span>}
      </p>
      {lead}
      <button {...press} type="button" data-mail-send aria-describedby={lineId} disabled={disabled || unread}
        className={quiet ? 'rounded-control border border-border-control px-3 py-1.5 text-small text-text hover:bg-surface-sunken disabled:opacity-disabled' : `rounded-control px-3 py-1.5 text-small font-medium ${PRIMARY_ACTION}`}>{children}</button>
    </>
  )
}
