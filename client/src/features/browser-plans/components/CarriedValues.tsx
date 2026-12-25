import type { ReactNode } from 'react'
import { Facts, type InfoValue } from '../../../shared/ui/InfoCard'
import { CARRIED_WORDS as W, type CarriedFrom, type WorkValue } from '../../../../shared/browser-carried'

/** Where a value came from, its spaces and line breaks as they are (a 業務の関数 may tell them apart). */
export const CarriedSource = ({ from, readAt }: { from: CarriedFrom; readAt: (iso: string) => string }) =>
  <span className="block whitespace-pre-wrap">{W.cardFrom(from, readAt(from.at))}</span>

/** The values the app carried here, each with where it came from: what a site said and what a 業務の関数 answered are checked against different things, so each stands under its own line. */
export function CarriedValues({ values, readAt, after = false, draw = v => v }: {
  values: readonly WorkValue[]; readAt: (iso: string) => string
  /** The run ended: nothing is left to check before sending. */
  after?: boolean
  draw?: (value: string) => ReactNode
}) {
  const rows = (calc: boolean) => values.flatMap((v): InfoValue[] => (v.from && 'calc' in v.from === calc ? [{ label: v.label, value: draw(v.value), from: <CarriedSource from={v.from} readAt={readAt} /> }] : []))
  return <>{([[after ? W.cardHeadingAfter : W.cardHeading, rows(false)], [after ? W.cardCalcHeadingAfter : W.cardCalcHeading, rows(true)]] as const)
    .map(([heading, list]) => list.length > 0 && <div key={heading} data-carried-values className="mt-3">
      <p className="text-small text-text-muted">{heading}</p><Facts label={heading} values={list} />
    </div>)}</>
}
