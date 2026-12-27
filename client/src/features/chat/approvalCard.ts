// The approval card's words and decisions that need no React (approvals.md "The app", owner decision 2026-11-28 12番 案A):
// what the folded rows say, why the approve button cannot be pressed yet, and when a press finished the request.
import { STATE_UNNAMED, type ApprovalFieldView, type ApprovalJoin, type ApprovalState, type ApprovalView } from '../../../../shared/types/approvals'
import { GLANCE_ORDER, isStateChange } from '../../../../shared/core/approval-glance'
import { stateWord } from '../../../shared/thing-words'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import { meetingLinkSentence } from '../../../shared/minutes-app'
import { companyDateText } from '../../../../shared/core/company-day'

/** The day of a moment on the card, as the company counts it (the app is not told the company's zone yet: Japan, as the server). */
export const dayText = (at: string) => companyDateText(at, DEFAULT_COMPANY_TIME_ZONE)

export type ApprovalPress = 'approve' | 'send-back' | 'withdraw' | 'same-as'

/** The state a press leaves the request in when it did what it meant (an approve can also answer `failed` or `stale`). */
const DONE_STATE: Record<ApprovalPress, ApprovalState> = { approve: 'approved', 'send-back': 'sent_back', withdraw: 'withdrawn', 'same-as': 'withdrawn' }

/** Whether the server's answer to a press finished the request (where the card is worked through a list: go on to the next one). */
export const pressFinished = (kind: ApprovalPress, state: ApprovalState): boolean => DONE_STATE[kind] === state

/** How many characters of the quote the folded row shows. */
export const QUOTE_PEEK_MAX = 24

/** The quote's first line for the folded row (「受講者を 40 名から…」): cut where it is long, and marked when more follows. */
export function quotePeek(quote: string, max = QUOTE_PEEK_MAX): string {
  const lines = quote.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '')
  const first = Array.from(lines[0] ?? '')
  if (first.length > max) return `${first.slice(0, max).join('')}…`
  return lines.length > 1 ? `${first.join('')}…` : first.join('')
}

/** The folded basis row: the quote's first words when there is one, else how many materials; null = nothing to unfold. `corrected`: the viewer's own correction asked for it, so the quote is never said to be what it rests on. */
export function basisSummary(view: Pick<ApprovalView, 'basis' | 'materials'>, corrected = false): string | null {
  const quote = view.basis.quote?.trim() ? view.basis.quote : null
  const materials = view.materials.length
  if (corrected) return `根拠：あなたの直し${quote ? '（直す前の議事録の言葉もあります）' : materials > 0 ? `（材料 ${materials}）` : ''}`
  if (quote) return `根拠：『${quotePeek(quote)}』${materials > 0 ? `（材料 ${materials}）` : ''}`
  return materials > 0 ? `根拠：材料 ${materials}` : null
}

/**
 * Why a card shows no content (`contentHidden`), and what its viewer can still do on it; null when the content is there.
 * Only what this card offers is named: 差し戻し to who decides, 取り下げ to who asked.
 */
export function hiddenText(view: Pick<ApprovalView, 'contentHidden' | 'recordGone' | 'state' | 'viewerMayApprove' | 'viewerIsRequester'>): string | null {
  if (!view.contentHidden) return null
  const why = view.recordGone ? '対象の記録が消されたため、中身を出していません。' : '対象の記録を今は読めないため、中身を出していません。'
  const pending = view.state === 'pending'
  if (view.viewerIsRequester) return (pending && !view.viewerMayApprove) || view.state === 'sent_back' ? `${why}取り下げはできます。` : why
  return pending && view.viewerMayApprove ? `${why}差し戻しはできます。` : why
}

/** What becomes of the meeting a new record was prepared from: before the press what it will do, after it how it stands. */
export function joinText(join: Pick<ApprovalJoin, 'meeting' | 'typeLabel' | 'viewers'>, pending: boolean): string {
  if (join.meeting === 'linked') return `会議も、作った${join.typeLabel}につながっています。`
  if (join.meeting === 'taken') return '会議はもうつなぎ先が決まっているので、そのままにします。'
  if (join.meeting === 'not-yours') return pending ? '会議はつなぎません。あとで会議の担当の人が選びます。' : '会議はまだつながっていません。会議の担当の人が選びます。'
  return pending ? `承認すると、会議もつなぎます。${meetingLinkSentence(join.typeLabel, join.viewers)}` : `会議はまだ、作った${join.typeLabel}につながっていません。`
}

/** The line beside the buttons: what the approver still has to do before 「承認する」; null when it can be pressed. */
export function answerHint(o: { mustChoose: boolean; reasonEmpty: boolean; rulesChanged?: boolean }): string | null {
  if (o.rulesChanged) return '決まりが書き換わったので、承認できません（差し戻せます）'
  if (o.mustChoose) return '先に「同じかどうか」を選ぶと承認できます'
  if (o.reasonEmpty) return '理由を書くと押せます'
  return null
}

/**
 * What the card puts on top (shared/core/approval-glance.ts) and what folds below: the marked changes in the core's order
 * (otherwise as the server listed them), then the others. Nothing folds when nothing is marked (a request with no rule,
 * money, state or link, or an older server): then every change is on top as before.
 */
export function glanceSplit(changes: readonly ApprovalFieldView[], fold: boolean): { top: ApprovalFieldView[]; rest: ApprovalFieldView[] } {
  const rank = (c: ApprovalFieldView) => (c.mark ? GLANCE_ORDER.indexOf(c.mark) : GLANCE_ORDER.length)
  const sorted = changes.map((c, i) => ({ c, i })).sort((x, y) => rank(x.c) - rank(y.c) || x.i - y.i).map(x => x.c)
  const top = sorted.filter(c => c.mark)
  return !fold || top.length === 0 ? { top: sorted, rest: [] } : { top, rest: sorted.filter(c => !c.mark) }
}

/**
 * The one change drawn large: money when there is any (`diffShown` tells it where a rule's mark took money's place), else
 * the state, else the only change there is; null when none stands out. By the kind of value, never by whose request it is.
 */
export function mainChange(changes: readonly ApprovalFieldView[]): ApprovalFieldView | null {
  return changes.find(c => c.mark === 'money' || !!c.diffShown) ?? changes.find(c => c.mark === 'state' || isStateChange(c.field)) ?? (changes.length === 1 ? changes[0] : null)
}

/**
 * Whether the card folds the unmarked changes: only for an OK asked for an action on a record of ACB (it has `glance`).
 * A write to an outside system (a connector's operation) keeps every change in sight: money goes first, nothing folds.
 */
export const foldsRest = (view: Pick<ApprovalView, 'glance'>): boolean => !!view.glance && view.glance.fold !== false

const LONG_LINES = 3
const LONG_CHARS = 120
/**
 * The first lines of a long text something added to a record carries (a meeting's note), for the card's face; null: it
 * stands whole there. The rest is behind ［くわしく］, and the cut text says so.
 */
export function longTextStart(text: string): string | null {
  const lines = text.split(/\r?\n/).filter(l => l.trim() !== '')
  const start = Array.from(lines.slice(0, LONG_LINES).join('\n')).slice(0, LONG_CHARS).join('')
  return start.length < lines.join('\n').length ? `${start}…` : null
}

/** The values of something added to a record that the card's face cuts (`longTextStart`), whole. */
export const longTexts = (view: Pick<ApprovalView, 'create' | 'recordId'>): Array<{ label: string; shown: string }> =>
  view.recordId === null ? [] : (view.create?.fields ?? []).filter(f => longTextStart(f.shown) !== null)

/** Whether ［くわしく］ has anything to open to. */
export const hasDetails = (view: ApprovalView): boolean => glanceSplit(view.changes, foldsRest(view)).rest.length > 0 || longTexts(view).length > 0
  || basisSummary(view) !== null || view.precedents.total > 0 || (view.similarRequests?.length ?? 0) > 0

/** The approve button: not while a rule the OK was asked under has been written otherwise since (the server refuses it). */
export const approvable = (view: Pick<ApprovalView, 'glance' | 'state'>): boolean => !(view.state === 'pending' && view.glance?.rulesChanged)

/** The note on a request whose rule changed since: what the one reading it can do next. */
export const rulesChangedText = (viewerIsRequester: boolean): string => viewerIsRequester
  ? 'お願いの後で決まりが書き換わりました。このお願いはもう承認されません。取り下げて、もう一度お願いしてください。'
  : 'お願いの後で決まりが書き換わりました。このお願いはもう承認できません。お願いした人に、もう一度お願いしてもらってください。'

/** A change's two values as shown: a state the type names nowhere gets the app's own word for it (never its machine name). */
export function changeShown(c: ApprovalFieldView): { before: string; after: string } {
  const word = (shown: string, raw: unknown) => (shown === STATE_UNNAMED && typeof raw === 'string' ? stateWord(raw) ?? STATE_UNNAMED : shown)
  return { before: word(c.beforeShown, c.before), after: word(c.afterShown, c.after) }
}

/** The press did not end as meant, and the member looks into it: the state is said on top, not in the muted line. */
export const endedAstray = (state: ApprovalState): boolean => state === 'failed' || state === 'stale'

/**
 * What the card says on top, before the change itself: why it shows no content, the rules' own words for why the OK is
 * needed (while it still is), a rule written otherwise since, and requests like this one still waiting.
 */
export function changeAlerts(view: ApprovalView): string[] {
  const hidden = hiddenText(view)
  const pending = view.state === 'pending'
  const waiting = view.similarRequests?.length ?? 0
  return [
    ...(hidden ? [hidden] : []),
    ...(pending ? view.glance?.reasons ?? [] : []),
    ...(pending && view.glance?.rulesChanged ? [rulesChangedText(view.viewerIsRequester)] : []),
    ...(pending && waiting > 0 ? [`似ているお願いが、ほかに ${waiting} 件承認を待っています`] : []),
  ]
}
