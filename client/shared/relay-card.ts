/**
 * The 「伝える」 card in the conversation the words come from (today とまり's; design 2026-11-30 §2-4 場面7, §5-5
 * 「本人に見えるもの」, D6b; chat-and-agents.md "Passing words to another consultation"). Pure and general: it names who
 * passed the words only as data (`RelaySource`), like `relay.ts`.
 *
 * Invariants:
 * - The card is the app's, drawn from a data part (`data-relay-card`, stored with the reply as `relayCards`), never from
 *   the AI's text. It holds the relay's id, the target **by id** (its title is read again when shown) and the words.
 * - What the card shows of the relay comes from main (`RelayCardStatus`), never from the stored card: the stored card
 *   says only how the AI's call went at first.
 * - A press approves nothing by itself: main sends only the words and the target it holds for that relay, and only
 *   with a mark issued at the person's real press for exactly those words (`own-words.ts`); the card's own copy of the
 *   words is what the person sees and asks the mark for — a copy that differs is refused, never sent.
 */
import { appCardKind } from './app-card'
import { RELAY_ID_RE, RELAY_MAX_CHARS, RELAY_QUOTE_MAX_CHARS, RELAY_SOURCES, type RelayDelivery, type RelaySource } from './relay'

export const RELAY_CARD_PART_TYPE = 'data-relay-card'

export interface RelayCardRef {
  /** The relay's id: one card per relay. */
  id: string
  companyId: string
  /** The conversation the words come from (the card is shown there). */
  sourceSessionId: string
  /** The consultation they are passed to, by id. */
  targetSessionId: string
  from: RelaySource
  /** The words passed on, as the person sees them (without the frame the target's AI reads). */
  words: string
  /** The AI's call became a proposal (not the person's own words, or not to the one consultation they named). */
  proposal: boolean
  at: string
  /**
   * Sent as the source's own wording (orchestrator design D-O8): the person's words of that turn it rests on, verbatim.
   * Absent: the person's own words (or a proposal). An older app reads the card without it.
   */
  basis?: string
  /** Text quoted from other consultations, sent along as data. */
  quote?: string
}

const isId = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A streamed or stored card with exactly the known fields, or undefined. */
export function readRelayCardRef(data: unknown): RelayCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (typeof d.id !== 'string' || !RELAY_ID_RE.test(d.id) || !isId(d.companyId) || !isId(d.sourceSessionId) || !isId(d.targetSessionId)) return undefined
  if (!(RELAY_SOURCES as readonly unknown[]).includes(d.from) || typeof d.words !== 'string' || d.words.trim() === '' || d.words.length > RELAY_MAX_CHARS) return undefined
  if (typeof d.proposal !== 'boolean' || !isId(d.at, 40)) return undefined
  const basis = typeof d.basis === 'string' && d.basis.trim() !== '' && d.basis.length <= RELAY_MAX_CHARS && !d.proposal ? d.basis : undefined
  const quote = typeof d.quote === 'string' && d.quote.trim() !== '' && d.quote.length <= RELAY_QUOTE_MAX_CHARS ? d.quote : undefined
  return {
    id: d.id, companyId: d.companyId, sourceSessionId: d.sourceSessionId, targetSessionId: d.targetSessionId,
    from: d.from as RelaySource, words: d.words, proposal: d.proposal, at: d.at,
    ...(basis ? { basis } : {}), ...(quote ? { quote } : {}),
  }
}

/**
 * What main knows of a card's relay now: `proposal` (waiting for ［伝える］, nothing recorded or sent), `dropped` (the
 * person pressed ［やめる］ on it), the relay's recorded delivery, or `unknown` (main holds nothing of it: a proposal made
 * before the app was opened again, or another person's).
 */
export type RelayCardState = 'proposal' | 'dropped' | RelayDelivery | 'unknown'

export interface RelayCardStatus {
  state: RelayCardState
  /** The target's title on this PC now (null: it is not there any more). */
  targetTitle: string | null
  /** ［伝える］ can go now: main still holds the words (a proposal, or 「伝えられなかった」 / 「届いたか分からない」 of this app run). */
  canSend: boolean
}

/** Why a press changed nothing (the card says it in its own words). */
export type RelayCardRefusal = 'not-shown' | 'not-held' | 'not-pressed' | 'refused'

/** A press's answer: the card's status after it, or why nothing was sent or taken back. */
export type RelayCardAnswer = { ok: true; status: RelayCardStatus } | { ok: false; reason: RelayCardRefusal }

/** The card's words (the app's, never the AI's). */
export const RELAY_CARD_WORDS = {
  title: (target: string, proposal: boolean, wording = false) => `「${target}」の相談に${proposal ? '伝える案' : wording ? 'とまりの言葉で伝えます' : '伝えます'}`,
  targetGone: '（見つからない相談）',
  ownNote: 'あなたがとまりに書いた言葉そのままなので、確かめずに伝えます。相手の作業の途中には割り込みません。',
  proposalNote: 'とまりが言い換えた・思いついた文なので、あなたの［伝える］が要ります。押すまで、相手には届きません。',
  /** Sent as とまり's own wording to a consultation とまり started, resting on the member's words (D-O8). */
  wordingNote: 'とまりが言い換えた文です。とまりが渡した相談あてで、あなたの言葉を元にしているので、確かめずに伝えます。相手には「とまりの言葉」として届きます。',
  basis: '元になったあなたの言葉：',
  quote: 'ほかの相談から引いた文（参考として添えます）：',
  send: '伝える',
  sending: '伝えています…',
  drop: 'やめる',
  cancel: '取り消す',
  state: {
    proposal: '',
    pending: '相手の作業が終わったら伝えます。',
    sending: '伝えています。',
    delivered: '伝えました。',
    failed: '伝えられませんでした。',
    unsure: '届いたか分かりません。もう一度押すと、相手の相談に届いているかを確かめてから伝えます。',
    cancelled: '取り消しました。何も届いていません。',
    dropped: 'やめました。何も届いていません。',
    unknown: 'この案は、アプリを開き直したため使えません。とまりにもう一度頼んでください。',
  } satisfies Record<RelayCardState, string>,
  reading: '読み込み中…',
  refused: {
    'not-shown': 'いまは伝えられません。',
    'not-held': 'この案は使えなくなりました。とまりにもう一度頼んでください。',
    'not-pressed': '押したことを確かめられませんでした。もう一度押してください。',
    refused: '伝えられませんでした。とまりにもう一度頼んでください。',
  } satisfies Record<RelayCardRefusal, string>,
} as const

/**
 * Which presses the card offers in a state (［伝える］ only while main holds the words). 「届いたか分からない」 has no
 * ［やめる］: it may have arrived, so it is never put down as 「何も届いていません」 (Codex review).
 */
export function relayCardActions(status: Pick<RelayCardStatus, 'state' | 'canSend'>): { send: boolean; drop: boolean; cancel: boolean } {
  const again = status.state === 'proposal' || status.state === 'failed' || status.state === 'unsure'
  return { send: again && status.canSend, drop: status.state === 'proposal' || status.state === 'failed', cancel: status.state === 'pending' }
}

/** 「伝える」's card. The app's card kind (app-card.ts). */
export const RELAY_CARD = appCardKind({ partType: RELAY_CARD_PART_TYPE, idPrefix: 'relay-card', field: 'relayCards', read: readRelayCardRef })
