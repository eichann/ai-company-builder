import { useState } from 'react'
import { MoreSection } from '../../../shared/ui/InfoCard'
import { WarningCircle } from '@phosphor-icons/react'
import { BROWSER_READING_WORDS as W, type SiteReading } from '../../../../shared/browser-reading'

/** A longer text than this reads as a sentence: not drawn large. */
const LARGE_MAX = 40

/**
 * What an AI understood of the site's page, apart from the values the app read itself: said in one line, then the page's own
 * lines and its picture, for the member to see for themselves whether it is so. All of it is outside text: React text only.
 */
export function SiteReadingPart({ reading }: { reading: SiteReading }) {
  const [large, setLarge] = useState(false)
  const unsure = reading.asked && reading.answer === null
  const { screen } = reading
  // Not certain, the card says little: a longer text is cut here and whole behind ［くわしく］ (`SiteReadingRest`).
  const cut = unsure ? 'line-clamp-2' : 'whitespace-pre-wrap'
  return (
    <div role="group" aria-label={W.what} data-site-reading={unsure ? 'unsure' : 'read'} className="mt-3">
      <p className="text-small text-text-muted">{W.what}</p>
      {unsure && (
        <p className="mt-1 flex items-center gap-1 text-body font-medium text-warning-text">
          <WarningCircle size={15} weight="fill" aria-hidden className="shrink-0 text-warning-icon" />{W.unsure}
        </p>
      )}
      <p data-says className={`mt-1 ${cut} break-words text-text ${!unsure && reading.says.length <= LARGE_MAX ? 'text-title' : 'text-body'}`}>{reading.says}</p>
      <div className={large ? 'mt-3 space-y-3' : 'mt-3 flex flex-wrap items-start gap-4'}>
        {reading.grounds.length > 0 && (
          <div className="min-w-0 flex-1">
            <p className="text-small text-text-muted">{W.grounds}</p>
            <ul className="mt-1 space-y-1 border-l-2 border-border pl-3 text-body text-text">
              {reading.grounds.map((g, i) => <li key={i} data-ground className="whitespace-pre-wrap break-words">{g}</li>)}
            </ul>
          </div>
        )}
        {screen && (
          <button type="button" onClick={() => setLarge(v => !v)} aria-expanded={large} aria-label={large ? W.smaller : W.larger} title={large ? W.smaller : W.larger} className={large ? 'block w-full cursor-zoom-out' : 'block w-40 shrink-0 cursor-zoom-in'}>
            <img src={`data:${screen.mediaType};base64,${screen.base64}`} alt={W.screen} className="w-full rounded-control border border-border" />
          </button>
        )}
      </div>
      {reading.answer !== null && <p data-told className="mt-2 text-small text-text-muted">{W.told(reading.answer)}</p>}
      {reading.answer === null && reading.soFar && (
        <div data-so-far className="mt-3">
          <p className="text-small text-text-muted">{unsure ? W.soFar : W.all}</p>
          <p className={`mt-1 ${cut} break-words text-body text-text`}>{reading.soFar}</p>
        </div>
      )}
      {reading.partOnly && !unsure && <p className="mt-2 text-small text-text-muted">{W.partOnly}</p>}
    </div>
  )
}

/** What a reading that is not certain leaves out of sight, behind ［くわしく］. */
export function SiteReadingRest({ reading }: { reading: SiteReading }) {
  return (
    <>
      <MoreSection title={W.why}>{reading.says}</MoreSection>
      {reading.partOnly && <p>{W.partOnly}</p>}
    </>
  )
}
