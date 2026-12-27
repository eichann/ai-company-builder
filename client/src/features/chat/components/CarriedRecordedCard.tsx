import { NotePencil } from '@phosphor-icons/react'
import { askedLines, CARRIED_WORDS, carriedTime } from '../../../../shared/browser-carried'
import type { CarriedRecordedCard } from '../../../../shared/carried-recorded-card'

/** What the app put into the record of a value it read on a site, and the server of a computation's answer, a line each (client/shared/carried-recorded-card.ts). */
export function CarriedRecordedCardView({ card }: { card: CarriedRecordedCard }) {
  const lines = [...card.items.map(i => CARRIED_WORDS.recorded(i.label, i.value, i.site, carriedTime(i.at)) + (i.aiLine ? CARRIED_WORDS.recordedByAi(i.aiPart ? 'part' : 'whole', i.aiLine) : '')), ...askedLines(card.items), ...(card.computed ?? []).map(i => CARRIED_WORDS.recordedCalc(i.label, i.value, i.calc))]
  return (
    <ul data-carried-recorded className="my-2 space-y-1 text-small text-text-muted">
      {lines.map((line, n) => (
        <li key={n} className="flex items-start gap-1.5">
          <NotePencil size={14} aria-hidden className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{line}</span>
        </li>
      ))}
    </ul>
  )
}
