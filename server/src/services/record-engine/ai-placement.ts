// これを外すと起きる事故：来た連絡から AI が作ったやることが、部署や会社のほかの人にも見える（#1270）
/**
 * Where a record the member's AI makes from a message that came in goes (#1270 F02; owner decisions #712 2026-11-20 and
 * 2026-12-13): the member's own (本人だけ), and nowhere else. Received mail is its recipients' alone; only the member widens
 * it afterwards (「部署に出す」, their own press).
 *
 * `placeFromMessageForAi` is the one function that decides it, and the only place an `AiPlacementFromMessage` is made
 * (a cast into it anywhere else is an ESLint error: `shared/guardrails/gates.mjs`). The type has one kind, `own`: there
 * is no value of it that names a department, a list or the whole company, so the create (`create.ts`) cannot be handed
 * one. What the AI asked for that would be wider — a folder, a list, `place: 'company'`, or a type that may never be
 * someone's own (a business plugin's) — is refused (`null`), never quietly narrowed or widened.
 *
 * Before F02 the rule was "the AI said nothing about a place, so it is the member's own" — a guess from which fields the
 * AI filled in, and a prompt telling it to leave them empty.
 */
import type { Member } from '../access'

declare const ownMark: unique symbol
/** The place of what the AI made from a received message: always the member's own. */
export interface AiPlacementFromMessage {
  readonly [ownMark]: true
  readonly kind: 'own'
  readonly owner: string
  readonly companyId: string
}

/** What the AI's create asked for, as far as where it goes. */
export interface AskedPlace {
  /** A business plugin's type: never someone's own. */
  pluginType: boolean
  members: readonly string[] | null
  folder: string | null
  companySaid: boolean
}

/** The one decision: the member's own, or null (refused: something wider was asked). */
export function placeFromMessageForAi(member: Member, asked: AskedPlace): AiPlacementFromMessage | null {
  if (asked.pluginType || asked.members !== null || asked.folder !== null || asked.companySaid) return null
  return Object.freeze({ kind: 'own', owner: member.userId, companyId: member.companyId }) as AiPlacementFromMessage
}

/** The place to write, for the member it was decided for (anyone else: a programming error, it throws). */
export function writtenPlaceOf(p: AiPlacementFromMessage, member: Member): { folder: null; personalOwner: string; members: null } {
  if (p.owner !== member.userId || p.companyId !== member.companyId) throw new Error('AI placement: decided for another member')
  return { folder: null, personalOwner: p.owner, members: null }
}
