/**
 * The app's cards in a reply (approval, 「まとめて片づける案」, 「伝える」, mail draft, …): one shape for all of them, so the
 * chat server, the turn's tools, the stored history and the chat panel never name a kind (chat-and-agents.md "The app's
 * cards"). A kind is declared once, in its own module (`appCardKind`), and listed once (`app-card-kinds.ts`); the
 * renderer draws it from one list too (`src/features/chat/appCardViews.tsx`).
 *
 * What this shape does not do: decide anything a card's press does. Each card keeps its own guards (the press
 * authorizes exactly that card's payload, by the person's real press, through its own IPC and the server) — this
 * module only carries a card from the tool that made it to the screen and the history.
 *
 * Pure: main, the renderer and tests use it.
 */

/** What every card holds: its own id (one per card) and the company it belongs to. */
export interface AppCard {
  id: string
  companyId: string
}

/** One kind of card: how it travels in a reply (a data part) and where the history keeps it (a field of the message). */
export interface AppCardKind<Card extends AppCard = AppCard, Field extends string = string> {
  /** The reply's data part (`data-…`): a stored conversation and released apps read it. Never changed once released. */
  partType: `data-${string}`
  /** The part's id is `<idPrefix>-<card id>` (the stored `cardOrder` names cards by it). Never changed once released. */
  idPrefix: string
  /** The message field the history keeps this kind's cards in. Never changed once released. */
  field: Field
  /** A streamed or stored card, validated (undefined: not one; it is then neither drawn nor kept). */
  read(data: unknown): Card | undefined
  /** The card is sent again with each new item under the same id: the latest copy wins (else the first one is kept). */
  latestWins?: true
  /**
   * The card waits for the person's answer (a press, or 「やめる」), and says so through `CardAnsweredContext` when
   * given one. A conversation that keeps count of cards not answered yet (とまり's 「頼んだこと」) counts these.
   */
  awaitsAnswer?: true
  /**
   * What a card of this kind is called where it is counted as one 「頼んだこと」 (とまり's list above the inbox): the app's
   * fixed words for the kind (「頼む案」), never anything the card carries. Only with `awaitsAnswer`.
   */
  askedName?: string
  /**
   * The card belongs under the reply's words even when its tool had to run before they were written: the panel draws
   * it after the reply's ordinary parts. Use only for a card whose press starts something; never to reorder a card the
   * member must answer before reading on.
   */
  afterReply?: true
  /**
   * A card of this kind may also be drawn and pressed outside the consultation it came in — とまり's 「頼んだこと」, under the
   * request whose handed consultation made it (orchestrator design 2026-12-04 stage 2c, D-N4, I19–I21). Declared only for a
   * kind whose press is decided once by the server whichever screen it comes from (a compare-and-set on its version, the
   * same content), drawn by the same component with the same press, and tested for presses from two places, a stale
   * version, an answer that did not come, and a press racing its withdrawal. Code only: never stored, never sent.
   */
  mirrorable?: true
}

/** Declares a kind (keeps the field's literal name, so the history's type is made from the list). */
export function appCardKind<Card extends AppCard, const Field extends string>(kind: AppCardKind<Card, Field>): AppCardKind<Card, Field> {
  return kind
}

declare const APP_CARD_PART: unique symbol

/** A card as a part of the reply. Made only by `appCardPart`, so its type and id always agree with its kind. */
export interface AppCardPart {
  readonly type: `data-${string}`
  readonly id: string
  readonly data: AppCard
  readonly [APP_CARD_PART]: true
}

/** Hands a card to the reply (`onAppCard`): the turn's tools never build the part by hand. */
export type AppCardSink = (part: AppCardPart) => void

export function appCardPart<Card extends AppCard>(kind: AppCardKind<Card>, card: Card): AppCardPart {
  return { type: kind.partType, id: appCardPartId(kind, card.id), data: card } as unknown as AppCardPart
}

export function appCardPartId(kind: Pick<AppCardKind, 'idPrefix'>, cardId: string): string {
  return `${kind.idPrefix}-${cardId}`
}

