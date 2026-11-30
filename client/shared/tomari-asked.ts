/**
 * 「頼んだこと」 above the inbox (とまり design 2026-11-30 §2-3, §2-5, §3-3, §4-5, piece T12) and 「昨日から」 (④): what
 * main hands the screen (`tomari:asked`, built from とまり's file by `tomariAskedItems`) and the rows' fixed words. Pure:
 * main, the renderer and tests use it.
 *
 * Invariants:
 * - The state is the file's (T1's `tomariRefreshed`, decided from facts only); nothing here decides or changes one.
 * - Fixed words only: a row is a state word, a name and a fixed detail. The only quoted text is ①'s question — the line
 *   today's consultation status already shows in 「AIへの相談」 for a question or a 「確認をお願いします」 — cut short.
 * - Records are named only by a title read now with the member's permission (`titles`); a record the member cannot
 *   read now gives no title, and in 「昨日から」 a request that links one is neither counted nor named (§4-5, §6-1 #21).
 * - ［答える］ (①) is offered only when the handed consultation asks a question or for a check — never while it waits for
 *   a permission: what is answered goes as words to its next turn (the relay mouth) and can grant nothing.
 */
import type { ChatWindowStatus } from './chat-windows'
import type { TomariState } from './tomari-file'
import {
  TOMARI_REQUEST_STATE_WORDS, tomariRequestListed, tomariRequestOrder, tomariStillFor, tomariStillWords, tomariWaitedWords,
  type TomariHandoffStatus, type TomariLinkedRecordStatus, type TomariRelayDelivery, type TomariRequestState,
} from './tomari-requests'

/** One 「頼んだこと」 as main hands it to the screen (ids only; the handed consultation's title is the member's own, this PC's). */
export interface TomariAskedItem {
  id: string
  state: TomariRequestState
  since: number
  askedAt: number
  /** The consultation it was handed to; `sessionId` null while none exists yet (waiting, or never started). */
  handoff: { sessionId: string | null; status: TomariHandoffStatus; lastMoveAt: number | null } | null
  recordIds: string[]
  recordStates: TomariLinkedRecordStatus[]
  /** Words passed on for it (the relay mouth's states). */
  relays: TomariRelayDelivery[]
  unpressedCards: number
  /** The handed consultation's title in 「AIへの相談」 on this PC (null: none, or gone). */
  consultationTitle: string | null
}

/** `tomari:asked`: the member's 「頼んだこと」 in this company (null from main: とまり is not shown, or its file did not read). */
export interface TomariAskedView {
  /** とまり's conversation (where ①'s press is marked as the member's own words). */
  conversationId: string
  items: TomariAskedItem[]
  /** When the app was last closed (④); null: not known. */
  lastClosedAt: number | null
}

/** `tomari:answer` (①): handed on (it goes as the consultation's next turn), or why not. */
export type TomariAnswerResult = { ok: true; waiting: boolean } | { ok: false; reason: 'not-shown' | 'not-your-turn' | 'not-pressed' | 'refused' | 'failed' }

/** The consultation a handoff really started (a waiting or never-started one holds only a placeholder id). */
export function tomariHandedSession(handoff: { sessionId: string; status: TomariHandoffStatus } | null): string | null {
  return handoff && handoff.status !== 'queued' && handoff.status !== 'notStarted' ? handoff.sessionId : null
}

/** Main's answer from とまり's file: every request with its facts by id, and the handed consultation's own title. */
export function tomariAskedItems(state: Pick<TomariState, 'requests' | 'relays'>, consultationTitle: (sessionId: string) => string | null): TomariAskedItem[] {
  return state.requests.map(r => {
    const sessionId = tomariHandedSession(r.handoff)
    let title: string | null = null
    try { title = sessionId ? consultationTitle(sessionId) : null } catch { title = null }
    return {
      id: r.id, state: r.state, since: r.since, askedAt: r.askedAt,
      handoff: r.handoff ? { sessionId, status: r.handoff.status, lastMoveAt: r.handoff.lastMoveAt } : null,
      recordIds: [...r.recordIds], recordStates: [...r.recordStates],
      relays: state.relays.filter(x => x.requestId === r.id).map(x => x.delivery),
      unpressedCards: r.unpressedCards,
      consultationTitle: title,
    }
  })
}

/** At most this many rows show; the rest fold into 「ほかに N 件」 (design §2-3). */
export const TOMARI_ASKED_SHOWN = 3
/** ①'s question is quoted up to this many characters (design §2-5 「長いときは頭だけ」). */
export const TOMARI_QUESTION_CHARS = 60

export const TOMARI_ASKED_WORDS = Object.freeze({
  heading: '頼んだこと',
  lead: 'あなたが頼み、まだ終わっていないもの',
  empty: 'いま頼んでいることはありません',
  more: (n: number) => `ほかに ${n} 件`,
  fold: 'たたむ',
  unnamed: '頼んだこと',
  answer: '答える',
  question: (name: string) => `「${name}」の質問：`,
  answerPlaceholder: '答えを書く（書いたまま伝えます）',
  answerSend: '伝える',
  answerNote: '書いた言葉のまま、相談の次の番に届きます。許可や送るカードは、相談を開いて押します。',
  answered: '伝えました（あなたの言葉のまま）。',
  answerWaits: '作業が終わったら伝えます。',
  answerFailed: '伝えられませんでした。相談を開いて答えてください。',
  details: {
    closed: 'パソコンが閉じていたため',
    notStarted: '始められませんでした',
    relayFailed: '伝えられませんでした',
    card: 'カードを確かめて押す',
    queued: 'ほかの相談が終わってから始めます',
    relayWaits: '作業が終わったら伝えます',
    answerHeld: '答えを預かっています。質問が終わったら届きます',
    othersTurn: '相手の番',
    check: '確かめてください',
  },
} as const)

/**
 * The Mac notification when 「頼んだこと」 became 「あなたの番です」 (T15, design D11; main `features/tomari/desktop.ts`).
 * Fixed words only — the lock screen shows them: how many and where to look, never a title, a name, a consultation or an id.
 */
export function tomariTurnNotice(count: number): { title: string; body: string } {
  return { title: count > 1 ? `頼んだことの ${count} 件が、あなたの番になりました` : '頼んだことが、あなたの番になりました', body: TOMARI_TURN_NOTICE_BODY }
}

/** The notification's second line (a click opens 受け箱, with 「頼んだこと」 at its top). */
export const TOMARI_TURN_NOTICE_BODY = '受け箱の上の「頼んだこと」で確かめられます'

/** What the screen knows now of a handed consultation: today's status of its tab or window (`ConsultationStatus`). */
export type TomariLiveStatus = Pick<ChatWindowStatus, 'state' | 'kind' | 'line'>

/** Titles of linked records as the member reads them now: a title, null (cannot read it now), absent (not read yet). */
export type TomariRecordTitles = Readonly<Record<string, string | null>> | undefined

export interface TomariAskedRow {
  id: string
  state: TomariRequestState
  stateWords: string
  /** The handed consultation's title, else a linked record's title readable now, else null. */
  name: string | null
  detail: string | null
  /** ② 「2時間待ち」 on 「あなたの番です」. */
  waited: string | null
  /** ⑤ 「30分 動きがありません」 on 「進めています」 (a note, never another state). */
  still: string | null
  /** ① What the consultation asks, quoted from its status (a question card, or 「確認をお願いします」). */
  question: string | null
  /** ① ［答える］ on the row (`tomariAnswerOffered`); otherwise the question shows with ［開く］. */
  answerable: boolean
  /** The consultation ［開く］／［見る］ opens (null: none to open). */
  open: string | null
  openWord: '開く' | '見る'
}

/** The handed consultation asks the member something on its row's terms: a question card, or a check after its turn. */
function asksOnRow(item: Pick<TomariAskedItem, 'state' | 'handoff'>, live: TomariLiveStatus | undefined): boolean {
  return item.state === 'yourTurn' && !!item.handoff?.sessionId && item.handoff.status === 'needsYou'
    && live?.state === 'needs-you' && (live.kind === 'question' || live.kind === 'review')
}

/**
 * Whether ［答える］ goes on the row: only once the consultation's turn has ended and it asks for a check
 * (「確認をお願いします」), so the answer goes at once as its next turn. Never for a permission; nor for a question card in
 * the middle of a turn — the words would wait behind the card (a relay never answers one) and arrive after it, out of
 * place: that row quotes the question and opens the consultation.
 */
export function tomariAnswerOffered(item: Pick<TomariAskedItem, 'state' | 'handoff'>, live: TomariLiveStatus | undefined): boolean {
  return asksOnRow(item, live) && live?.kind === 'review'
}

const quoted = (line: string) => {
  const one = line.replace(/\s+/gu, ' ').trim()
  return [...one].length > TOMARI_QUESTION_CHARS ? `${[...one].slice(0, TOMARI_QUESTION_CHARS).join('')}…` : one
}

/** The name a row may show: the member's own consultation, else a record they can read now; never an unreadable one. */
export function tomariAskedName(item: Pick<TomariAskedItem, 'consultationTitle' | 'recordIds'>, titles: TomariRecordTitles): string | null {
  if (item.consultationTitle) return item.consultationTitle
  for (const id of item.recordIds) {
    const t = titles?.[id]
    if (typeof t === 'string' && t.trim()) return t
  }
  return null
}

function detailOf(item: TomariAskedItem, still: string | null): string | null {
  const w = TOMARI_ASKED_WORDS.details
  const h = item.handoff
  switch (item.state) {
    case 'stopped':
      return h?.status === 'interrupted' ? w.closed : h?.status === 'notStarted' ? w.notStarted : item.relays.includes('failed') ? w.relayFailed : null
    case 'yourTurn':
      if (item.relays.includes('pending') || item.relays.includes('sending')) return w.answerHeld
      return !h && item.unpressedCards > 0 ? w.card : null
    case 'working': return still
    case 'waiting':
      return h?.status === 'queued' ? w.queued : item.relays.includes('pending') || item.relays.includes('sending') ? w.relayWaits
        : item.recordStates.includes('othersTurn') ? w.othersTurn : null
    case 'unknown': return w.check
    default: return null
  }
}

/**
 * The rows (design §2-3, §3-3): listed ones only (済みました leaves after a day), in T1's order — by state, 「あなたの番です」
 * the longest waiting first (②) —, three shown and the rest folded.
 */
export function tomariAskedRows(items: readonly TomariAskedItem[], input: { now: number; live: (sessionId: string) => TomariLiveStatus | undefined; titles: TomariRecordTitles; home: string | null }): { shown: TomariAskedRow[]; more: TomariAskedRow[] } {
  const rows = tomariRequestOrder(items.filter(i => tomariRequestListed(i, input.now))).map((item): TomariAskedRow => {
    const sessionId = item.handoff?.sessionId ?? null
    const live = sessionId ? input.live(sessionId) : undefined
    const stillMs = tomariStillFor(item.state, item.handoff?.lastMoveAt ?? null, input.now)
    const still = stillMs === null ? null : tomariStillWords(stillMs)
    return {
      id: item.id, state: item.state, stateWords: TOMARI_REQUEST_STATE_WORDS[item.state],
      name: tomariAskedName(item, input.titles),
      detail: detailOf(item, still),
      waited: item.state === 'yourTurn' && input.now >= item.since ? tomariWaitedWords(input.now - item.since) : null,
      still,
      question: asksOnRow(item, live) && live?.line ? quoted(live.line) : null,
      answerable: tomariAnswerOffered(item, live),
      open: tomariAskedOpens(item, input.home), openWord: item.state === 'result' ? '見る' : '開く',
    }
  })
  return { shown: rows.slice(0, TOMARI_ASKED_SHOWN), more: rows.slice(TOMARI_ASKED_SHOWN) }
}

/**
 * Where a row's ［開く］ goes: the consultation it was handed to, else とまり's own conversation (`home`) — a card there to
 * press, a request not handed yet.
 */
export function tomariAskedOpens(item: Pick<TomariAskedItem, 'handoff'>, home: string | null): string | null {
  return item.handoff?.sessionId ?? home
}

/** At most this many states make the pinned row's line (the most pressing first): it fits without being cut. */
export const TOMARI_SUMMARY_STATES = 2

/**
 * The pinned とまり row's line in 「AIへの相談」: what is not over yet, by state and count in T1's order and words
 * (「あなたの番 1件・進めています 2件」), the rest counted as 「ほか N 件」; null when nothing waits (済みました and requests no
 * longer listed are not counted).
 */
export function tomariAskedSummary(items: readonly TomariAskedItem[], now: number): string | null {
  const counts = new Map<TomariRequestState, number>()
  for (const i of items) if (i.state !== 'done' && tomariRequestListed(i, now)) counts.set(i.state, (counts.get(i.state) ?? 0) + 1)
  const states = tomariRequestOrder([...counts.keys()].map(state => ({ state, since: 0 }))).map(x => x.state)
  if (!states.length) return null
  const shown = states.slice(0, TOMARI_SUMMARY_STATES).map(s => `${TOMARI_REQUEST_STATE_WORDS[s].replace(/です$/u, '')} ${counts.get(s)}件`)
  const rest = states.slice(TOMARI_SUMMARY_STATES).reduce((n, s) => n + (counts.get(s) ?? 0), 0)
  return `${shown.join('・')}${rest > 0 ? `・ほか ${rest}件` : ''}`
}

/** ⌘K 「次のあなたの番へ」: where the 「あなたの番です」 that has waited longest opens (T1's order), or null. */
export function tomariNextYourTurnSession(items: readonly TomariAskedItem[], home: string | null): string | null {
  const next = tomariRequestOrder(items).find(i => i.state === 'yourTurn' && tomariAskedOpens(i, home))
  return next ? tomariAskedOpens(next, home) : null
}

/** ④ shows when the app was closed at least this long, or on another day (design §4-5). */
export const TOMARI_SINCE_GAP_MS = 3 * 60 * 60_000

const dayOf = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }

/** Whether 「昨日から」 shows now: the app was last closed three hours ago or more, or on another day. */
export function tomariSinceShown(lastClosedAt: number | null, now: number): boolean {
  if (lastClosedAt === null || now <= lastClosedAt) return false
  return now - lastClosedAt >= TOMARI_SINCE_GAP_MS || dayOf(lastClosedAt) !== dayOf(now)
}

export type TomariSinceKind = 'result' | 'yourTurn' | 'stopped'
export interface TomariSinceLine { kind: TomariSinceKind; count: number; names: string[] }

const SINCE_ORDER: readonly TomariSinceKind[] = ['result', 'yourTurn', 'stopped']
/** Names shown per line (the count says the rest). */
export const TOMARI_SINCE_NAMES = 3

export const TOMARI_SINCE_WORDS = Object.freeze({
  heading: (closedAt: number) => {
    const d = new Date(closedAt)
    return `昨日から（${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} に閉じてから）`
  },
  kinds: { result: '結果が届いたもの', yourTurn: 'あなたの番', stopped: '閉じていた間に止まったもの' } as Readonly<Record<TomariSinceKind, string>>,
  close: '閉じる',
  line: (line: TomariSinceLine) => {
    const head = `${TOMARI_SINCE_WORDS.kinds[line.kind]} ${line.count}`
    if (!line.names.length) return head
    const rest = line.count - line.names.length
    return `${head}：${line.names.join('、')}${rest > 0 ? ` ほか ${rest} 件` : ''}`
  },
})

/**
 * ④ 「昨日から」 (design §4-5): from とまり's file and the records as the member reads them now, in one fixed template — no
 * AI writes any of it. What entered 結果が届いています, あなたの番です or 止まりました since the app was last closed. A
 * request linking a record the member cannot read now (or whose reading has not come back yet) is neither counted nor
 * named; a name is only the member's own consultation or a title read now.
 */
export function tomariSinceLines(items: readonly TomariAskedItem[], lastClosedAt: number, titles: TomariRecordTitles): TomariSinceLine[] {
  const lines = new Map<TomariSinceKind, TomariSinceLine>()
  for (const item of items) {
    if (!(SINCE_ORDER as readonly string[]).includes(item.state) || item.since < lastClosedAt) continue
    const readable = item.recordStates.every(s => s !== 'unreadable') && item.recordIds.every(id => typeof titles?.[id] === 'string')
    if (!readable) continue
    const kind = item.state as TomariSinceKind
    const line = lines.get(kind) ?? { kind, count: 0, names: [] }
    line.count++
    const name = tomariAskedName(item, titles)
    if (name && line.names.length < TOMARI_SINCE_NAMES) line.names.push(name)
    lines.set(kind, line)
  }
  return SINCE_ORDER.flatMap(k => lines.get(k) ?? [])
}
