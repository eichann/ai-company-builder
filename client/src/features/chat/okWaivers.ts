/**
 * 「OK を省く」's words and range edits on the card after an OK and in the list (design 「承認から自動へ」 12/23; the
 * server decides: shared/core/ok-waivers.ts `rangeWithin` is asked again when saved and at every write).
 */
import { rangeWithin, rangeWords, type OkRange } from '../../../../shared/core/ok-waivers'
import type { OkRangeField, OkWaiverAskView } from '../../../../shared/types/ok-waivers'

const DAY_MS = 86_400_000

/** 「3週間」「10日」: how long the OKs counted go back (from the first to now). */
export function spanWords(firstAt: string, nowMs: number): string {
  const days = Math.max(1, Math.round((nowMs - Date.parse(firstAt)) / DAY_MS))
  return days >= 14 ? `${Math.round(days / 7)}週間` : `${days}日`
}

/** The card's heading (§8): 「この3週間、この決まりの OK は 9 件、全部そのまま OK でした」. */
export const askHeading = (ask: Pick<OkWaiverAskView, 'firstAt' | 'count'>, nowMs: number) =>
  `この${spanWords(ask.firstAt, nowMs)}、この決まりの OK は ${ask.count} 件、全部そのまま OK でした`

/** A range in people's words (「割引 18 まで」). */
export const rangeText = (range: OkRange, fields: readonly OkRangeField[]) => rangeWords(range, fields)

/** The range with one number bound set to `value` (others kept); a bound not on a number field is kept as is. */
export function withBound(range: OkRange, field: string, value: number): OkRange {
  return range.map(b => (b.field === field && typeof b.value === 'number' ? { ...b, value } : b))
}

/** Whether a range may be saved: inside `upTo` (the declaration, or the waiver being narrowed) and a whole day's limit. */
export const rangeFits = (range: OkRange, upTo: OkRange, perDay: number, perDayMax: number) =>
  rangeWithin(range, { skippable: { upTo, perDay: perDayMax } }) && Number.isInteger(perDay) && perDay >= 1 && perDay <= perDayMax

/** The widest a number field may go, in people's words, for the hint (「25 までにしてください」). */
export function limitHint(upTo: OkRange, fields: readonly OkRangeField[]): string {
  return `${rangeWords(upTo, fields)}の中で決めてください`
}
