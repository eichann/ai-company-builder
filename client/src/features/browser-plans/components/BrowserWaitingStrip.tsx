import { Globe } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { BROWSER_WAITING_WORDS as W, browserWaitingText, pressableAnywhere, type BrowserWaitingCard } from '../../../../shared/browser-waiting-cards'

/**
 * Above a business plugin's screen (automation redesign 12-23 §3-2): the member's 「ブラウザ操作」 cards that wait for them
 * now, one line each, so a card made in a consultation behind the screen is not left until its time runs out. A line only
 * opens the card (受け箱's card tab); only the card's own buttons act. Nothing when none waits.
 */
export function BrowserWaitingStrip({ cards: waiting, onOpen }: { cards: readonly BrowserWaitingCard[]; onOpen: (cardId: string) => void }) {
  const cards = pressableAnywhere(waiting)
  if (cards.length === 0) return null
  return (
    <section aria-label={W.stripHeading} data-browser-waiting className="flex-shrink-0 border-b border-warning-border bg-warning-bg px-3 py-2">
      <p className="text-small font-strong text-warning-text">{W.stripHeading}</p>
      <ul className="mt-1 space-y-1">
        {cards.map(c => {
          const t = browserWaitingText(c)
          return (
            <li key={c.cardId} className="flex flex-wrap items-center gap-2">
              <Globe size={14} aria-hidden className="shrink-0 text-text-muted" />
              <span className="min-w-0 flex-1">
                <span className="block text-body text-text">{t.title}</span>
                <span className="block text-small text-text-muted">{t.line}</span>
              </span>
              <Button size="sm" variant="primary" onClick={() => onOpen(c.cardId)}>{W.open}</Button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
