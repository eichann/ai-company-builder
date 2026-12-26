import type { ReactNode } from 'react'
import { Facts, KeyValues, MoreSection } from '../../shared/ui/InfoCard'
import { BROWSER_ACCESS_WORDS as W } from '../../../shared/browser-access'
import type { BrowserAccessLevel } from '../../../../shared/types/browser-access-requests'

/** The sites asked for, the same on both people's cards: the exact address and what the AI may do there, large; then why. */
export function Sites({ sites, purpose }: { sites: ReadonlyArray<{ host: string; level: BrowserAccessLevel; purpose: string }>; purpose?: (i: number) => ReactNode }) {
  return (
    <ul aria-label={W.site} className="space-y-4">
      {sites.map((s, i) => (
        <li key={s.host} data-access-site={s.host}>
          <KeyValues values={[{ label: W.site, value: <span className="break-all">{s.host}</span> }, { label: W.level, value: W.levels[s.level] }]} />
          {purpose ? purpose(i) : <Facts values={[{ label: W.purposeOfAsker, value: s.purpose, long: true }]} />}
        </li>
      ))}
    </ul>
  )
}

/** ［くわしく］: what is ordinary about every such request. `asks`: to a member who cannot decide it. */
export const More = ({ asks = false, children }: { asks?: boolean; children?: ReactNode }) => (
  <>
    <MoreSection title={W.moreOthers}>{W.moreOthersText}</MoreSection>
    <MoreSection title={W.moreLater}>{asks ? W.moreLaterAsker : W.moreLaterText}</MoreSection>
    {children}
  </>
)
