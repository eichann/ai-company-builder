import { NotePencil } from '@phosphor-icons/react'
import { CARRIED_WORDS, carriedTime } from '../../../../shared/browser-carried'
import type { CarriedRecordedCard } from '../../../../shared/carried-recorded-card'

/** What the app put into the record of a value it read on a site, a line each (client/shared/carried-recorded-card.ts). */
export function CarriedRecordedCardView({ card }: { card: CarriedRecordedCard }) {
  return (
    <ul data-carried-recorded className="my-2 space-y-1 text-small text-text-muted">
      {card.items.map((i, n) => (
        <li key={n} className="flex items-start gap-1.5">
          <NotePencil size={14} aria-hidden className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{CARRIED_WORDS.recorded(i.label, i.value, i.site, carriedTime(i.at))}</span>
        </li>
      ))}
    </ul>
  )
}
