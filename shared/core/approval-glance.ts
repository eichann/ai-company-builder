/**
 * What an approval card puts on top (承認疲れを減らす, owner 2026-12-23): of everything a request changes, the few the
 * approver must look at — what the rules asking for the OK speak of, money, the state (受注・失注) and the links — while
 * the other changes fold below. The rules' reasons are their own words (`say`), never a comparison put into other
 * words: a rule's `when` is when an OK is needed, not a limit, so 「15 まで」 would say something the company did not.
 *
 * Pure: the caller hands the changes the viewer may see and the rules it may tell; what is on top is only ever one of
 * those changes, so the card never shows on top what the request does not change.
 */

/** Why a change is on top. */
export type GlanceMark = 'rule' | 'money' | 'state' | 'link'

/** The order the marked changes are shown in: what the OK is asked for first. */
export const GLANCE_ORDER: readonly GlanceMark[] = ['rule', 'money', 'state', 'link']

export interface GlanceRule {
  /** The rule's own words (its `say`). */
  say: string
  /** Every field the rule speaks of (its `when` and `need`). */
  fields: readonly string[]
}

export interface GlanceInput {
  /** The fields the request changes, as the viewer may see them (`state`, `links.<name>` included), in the request's order. */
  changed: readonly string[]
  /** The rules whose OK is asked, as written when it was asked; a rule written otherwise since is left out by the caller. */
  rules: readonly GlanceRule[]
  money: (field: string) => boolean
}

export interface Glance {
  /** For each change on top, why; the others are not in it. */
  marks: ReadonlyMap<string, GlanceMark>
  /** The changes on top, in the order to show them, then the others. */
  order: string[]
  /** The rules' words, each once, in the rules' order. */
  reasons: string[]
  /** Fields a rule speaks of that the request does not change: shown with their value, so a rule is never told by half. */
  steady: string[]
}

export const isStateChange = (field: string) => field === 'state'
export const isLinkChange = (field: string) => field.startsWith('links.')

export function approvalGlance(input: GlanceInput): Glance {
  const changed = new Set(input.changed)
  const ruled = new Set(input.rules.flatMap(r => r.fields))
  const marks = new Map<string, GlanceMark>()
  for (const field of input.changed) {
    const mark: GlanceMark | null = ruled.has(field) ? 'rule' : input.money(field) ? 'money' : isStateChange(field) ? 'state' : isLinkChange(field) ? 'link' : null
    if (mark) marks.set(field, mark)
  }
  const rank = (field: string) => { const m = marks.get(field); return m ? GLANCE_ORDER.indexOf(m) : GLANCE_ORDER.length }
  // A stable sort: within one mark (and among the others) the request's own order.
  const order = input.changed.map((field, i) => ({ field, i })).sort((x, y) => rank(x.field) - rank(y.field) || x.i - y.i).map(x => x.field)
  return {
    marks, order,
    reasons: [...new Set(input.rules.map(r => r.say.trim()).filter(s => s !== ''))],
    steady: [...new Set(input.rules.flatMap(r => r.fields))].filter(f => !changed.has(f)),
  }
}
