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
 * - A row always has a name: the handed consultation's title, a readable record's, else the card kind's fixed name
 *   (「まとめて片づける案」), else a fixed word for what it is (`TOMARI_ASKED_WORDS.unnamed`) — never the heading's word.
 * - ［開く］ always does something: the consultation, or とまり's conversation at the card's message; a handed
 *   consultation no longer on this PC says so (`gone`) instead of opening an empty one.
 * - 済みました is never among what is not over: it waits folded under 「済んだもの」 and leaves after a day, or once the member
 *   put it away (［確認した］ or opening it: the file's `clearedAt`). A 止まりました (or 分かりません) the member is done with goes by
 *   ［片づける］ — the same mark, which counts only until the request moves again.
 * - ［答える］ (①) is offered only when the handed consultation asks a question or for a check — never while it waits for
 *   a permission: what is answered goes as words to its next turn (the relay mouth) and can grant nothing.
 */
import type { ChatWindowStatus } from './chat-windows'
import type { TomariState } from './tomari-file'
import { TOMARI_GROUP_MIN } from './tomari-handoff'
import {
  TOMARI_REQUEST_STATE_WORDS, tomariPutAwayAllowed, tomariRequestListed, tomariRequestOrder, tomariStillFor, tomariStillWords, tomariWaitedWords,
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
  /** The handed consultation is in this PC's history (false: gone — deleted, or another PC's). True when there is none. */
  consultationFound: boolean
  /** The message in とまり's conversation it came from (a card's reply; a hand-off: the member's words of that turn), if known. */
  messageId: string | null
  /** A hand-off's group: the member's message of the turn that handed it (one turn's hand-offs are one group); null: none. */
  groupId: string | null
  /** A card's kind as the app names it (「まとめて片づける案」): fixed words, never the card's contents. */
  cardName: string | null
  /** The member put this row away (`tomariPutAwayAllowed`); it shows again once the request moves. */
  cleared: boolean
}

/** `tomari:asked`: the member's 「頼んだこと」 in this company (null from main: とまり is not shown, or its file did not read). */
export interface TomariAskedView {
  /** とまり's conversation (where ①'s press is marked as the member's own words). */
  conversationId: string
  items: TomariAskedItem[]
  /** When the app was last closed (④); null: not known. */
  lastClosedAt: number | null
  /** The groups whose ［まとめを聞く］ is offered now, with how many hand-offs each (`tomariSummariesOffered`). */
  summaries?: Record<string, number>
  /**
   * The groups' finishings not decided yet (stage 2a): its status, the member's own words it rests on, and — once its
   * group closed — the members finished now (a press is bound to them, D-N2). Absent from an older main: none.
   */
  finishes?: Record<string, TomariFinishView>
}

/** One group's finishing as the screen shows it (stage 2a). */
export interface TomariFinishView {
  status: 'awaiting' | 'confirm' | 'partial' | 'resume' | 'expired'
  /** The member's own words asking for it (theirs, this turn's: shown as they wrote them). */
  words: string
  count: number
  finished: string[]
}

/** `tomari:finish` (stage 2a): the press did it, or why not (fixed words on the screen). */
export type TomariFinishPressResult = { ok: true } | { ok: false; reason: 'not-shown' | 'not-pressed' | 'not-offered' | 'changed' | 'nothing' | 'refused' }

/** The text a finishing press is marked for (the app's, never shown or sent): the group and what was pressed. */
export const tomariFinishPressText = (groupId: string, action: 'start' | 'cancel') => `tomari-finish:${action}:${groupId}`

export const TOMARI_FINISH_PRESS_WORDS = Object.freeze({
  start: '仕上げる',
  startWithSome: 'ある分で仕上げる',
  cancel: 'やめる',
  cancelAwaiting: '仕上げをやめる',
  awaiting: (words: string) => `全部終わったら仕上げます：「${words}」`,
  asked: (words: string) => `仕上げの頼み：「${words}」`,
  refused: {
    'not-shown': 'いまは押せませんでした。',
    'not-pressed': 'いまは押せませんでした。もう一度押してください。',
    'not-offered': 'この仕上げは、もう決まっています。',
    changed: '結果が変わりました。表示を確かめて、もう一度押してください。',
    nothing: '終わった結果がないため、仕上げられません。',
    refused: 'とまりの記録に書けませんでした。',
  } as Record<Exclude<TomariFinishPressResult, { ok: true }>['reason'], string>,
})

/** `tomari:askSummary` (stage 1b): the app's message to send as とまり's next turn (its id names the group), or why not. */
export type TomariSummaryAsk = { ok: true; messageId: string; text: string } | { ok: false; reason: 'not-shown' | 'not-offered' | 'not-pressed' }

/** `tomari:answer` (①): handed on (it goes as the consultation's next turn), or why not. */
export type TomariAnswerResult = { ok: true; waiting: boolean } | { ok: false; reason: 'not-shown' | 'not-your-turn' | 'not-pressed' | 'refused' | 'failed' }

/** The consultation a handoff really started (a waiting or never-started one holds only a placeholder id). */
export function tomariHandedSession(handoff: { sessionId: string; status: TomariHandoffStatus } | null): string | null {
  return handoff && handoff.status !== 'queued' && handoff.status !== 'notStarted' ? handoff.sessionId : null
}

/**
 * Main's answer from とまり's file: every request with its facts by id, the handed consultation's own title (null from
 * `consultationTitle`: not in this PC's history) and a card's kind name (`cardName`, by the request's message).
 */
export function tomariAskedItems(
  state: Pick<TomariState, 'requests' | 'relays'>,
  consultationTitle: (sessionId: string) => string | null,
  cardName: (request: { id: string; messageId: string | null }) => string | null = () => null,
): TomariAskedItem[] {
  return state.requests.map(r => {
    const sessionId = tomariHandedSession(r.handoff)
    let title: string | null = null
    // A read that failed is not "gone": only a clear answer that it is not there says so.
    let found = true
    try {
      title = sessionId ? consultationTitle(sessionId) : null
      found = !sessionId || title !== null
    } catch { title = null }
    let card: string | null = null
    try { card = cardName({ id: r.id, messageId: r.messageId }) } catch { card = null }
    return {
      id: r.id, state: r.state, since: r.since, askedAt: r.askedAt,
      handoff: r.handoff ? { sessionId, status: r.handoff.status, lastMoveAt: r.handoff.lastMoveAt } : null,
      recordIds: [...r.recordIds], recordStates: [...r.recordStates],
      relays: state.relays.filter(x => x.requestId === r.id).map(x => x.delivery),
      unpressedCards: r.unpressedCards,
      consultationTitle: title,
      consultationFound: found,
      messageId: r.messageId,
      groupId: r.handoff ? r.messageId : null,
      cardName: card,
      cleared: tomariPutAwayAllowed(r.state) && r.clearedAt !== undefined && r.clearedAt >= r.since,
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
  /** The fold of what is over (済みました of the last day): never counted among what is not. */
  over: (n: number) => `済んだもの（${n}）`,
  /** A row whose real name cannot be known: what it is, never the heading's 「頼んだこと」. */
  unnamed: { handed: 'とまりが渡した相談', asked: 'とまりの会話で頼んだこと' },
  clear: '確認した',
  clearLabel: (name: string) => `「${name}」を確認しました（一覧から外す）`,
  putAway: '片づける',
  putAwayLabel: (name: string) => `「${name}」を片づける（一覧から外す）`,
  gone: 'この相談はもう見つかりません（消されたか、このパソコンにありません）。',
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

/** What a row's ［開く］／［見る］ does: show a consultation (とまり's at the card's message), or say it is gone. */
export type TomariAskedOpen = { kind: 'consultation'; sessionId: string; messageId: string | null } | { kind: 'gone' }

export interface TomariAskedRow {
  id: string
  state: TomariRequestState
  stateWords: string
  /** The handed consultation's title, else a linked record's readable now, else the card's kind, else a fixed word. */
  name: string
  detail: string | null
  /** ② 「2時間待ち」 on 「あなたの番です」. */
  waited: string | null
  /** ⑤ 「30分 動きがありません」 on 「進めています」 (a note, never another state). */
  still: string | null
  /** ① What the consultation asks, quoted from its status (a question card, or 「確認をお願いします」). */
  question: string | null
  /**
   * What the consultation waits on the member for, from its status (owner 2026-12-17 B's report): an approval, a question
   * card, or 「確認をお願いします」 (`check`); null when it waits for nothing the app can name.
   */
  asks?: TomariAsks | null
  /** ① ［答える］ on the row (`tomariAnswerOffered`); otherwise the question shows with ［開く］. */
  answerable: boolean
  /** What ［開く］／［見る］ does (null: nothing to open). */
  open: TomariAskedOpen | null
  openWord: '開く' | '見る'
  /** The row can be put away: ［確認した］ on 済みました, ［片づける］ on one that stopped or cannot be told. */
  clearable: boolean
  /**
   * One turn's hand-offs shown as one row (orchestrator design stage 1, D-O5): the group's id and its members' own rows
   * (opened under it). Absent on an ordinary row.
   */
  group?: { id: string; members: TomariAskedRow[] }
}

/** How a group's members stand, in T1's order and count: 「2件済み・1件進めています・1件待っています」. */
const GROUP_STATE_WORDS: Readonly<Record<TomariRequestState, string>> = Object.freeze({
  stopped: '止まりました', yourTurn: 'あなたの番', working: '進めています', waiting: '待っています', result: '結果が届いています', done: '済み', unknown: '分かりません',
})

export function tomariGroupCounts(states: readonly TomariRequestState[]): string {
  const order = tomariRequestOrder(states.map(state => ({ state, since: 0 }))).map(x => x.state)
  return [...new Set(order)].map(s => `${states.filter(x => x === s).length}件${GROUP_STATE_WORDS[s]}`).join('・')
}

export type TomariAsks = 'approval' | 'question' | 'check'

/** What a handed consultation on the member's turn waits for, by its status's kind (null: nothing named). */
export function tomariRowAsks(item: Pick<TomariAskedItem, 'state' | 'handoff'>, live: TomariLiveStatus | undefined): TomariAsks | null {
  if (item.state !== 'yourTurn' || !item.handoff?.sessionId || item.handoff.status !== 'needsYou' || live?.state !== 'needs-you') return null
  return live.kind === 'approve' ? 'approval' : live.kind === 'question' ? 'question' : live.kind === 'review' ? 'check' : null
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

/**
 * The name a row may show: the member's own consultation, else a record they can read now (never an unreadable one),
 * else the card kind's fixed name; null when none is known.
 */
export function tomariAskedName(item: Pick<TomariAskedItem, 'consultationTitle' | 'recordIds'> & Partial<Pick<TomariAskedItem, 'cardName'>>, titles: TomariRecordTitles): string | null {
  if (item.consultationTitle) return item.consultationTitle
  for (const id of item.recordIds) {
    const t = titles?.[id]
    if (typeof t === 'string' && t.trim()) return t
  }
  return item.cardName || null
}

/** A row's name: `tomariAskedName`, else a fixed word for what it is (a handed consultation, or something asked of とまり). */
export function tomariAskedRowName(item: Pick<TomariAskedItem, 'consultationTitle' | 'recordIds' | 'cardName' | 'handoff'>, titles: TomariRecordTitles): string {
  return tomariAskedName(item, titles) ?? (item.handoff ? TOMARI_ASKED_WORDS.unnamed.handed : TOMARI_ASKED_WORDS.unnamed.asked)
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
 * The rows (design §2-3, §3-3): listed ones only (済みました leaves after a day, or once put away), in T1's order — by state, 「あなたの番です」
 * the longest waiting first (②) —, three of what is not over shown and the rest of it folded (`more`); what is over
 * apart (`over`; owner 2026-12-10: 22 済みました of the day buried the list). A group is over once all its listed members are.
 */
export function tomariAskedRows(items: readonly TomariAskedItem[], input: { now: number; live: (sessionId: string) => TomariLiveStatus | undefined; titles: TomariRecordTitles; home: string | null }): { shown: TomariAskedRow[]; more: TomariAskedRow[]; over: TomariAskedRow[] } {
  const rows = tomariGrouped(items, tomariAskedOwnRows(items, input), input.titles)
  const open = rows.filter(r => r.state !== 'done')
  return { shown: open.slice(0, TOMARI_ASKED_SHOWN), more: open.slice(TOMARI_ASKED_SHOWN), over: rows.filter(r => r.state === 'done') }
}

/**
 * One turn's hand-offs (a group of `TOMARI_GROUP_MIN` or more, counted over every request still in the file) become one
 * row where the first of them stands: its state the most pressing of its listed members', its name 「<the first>ほか N件」,
 * its detail how all of them stand (`tomariGroupCounts`). A group with no listed member shows nothing.
 */
function tomariGrouped(items: readonly TomariAskedItem[], rows: readonly TomariAskedRow[], titles: TomariRecordTitles): TomariAskedRow[] {
  const groupOf = new Map(items.map(i => [i.id, i.groupId]))
  const members = new Map<string, TomariAskedItem[]>()
  for (const i of items) if (i.groupId) members.set(i.groupId, [...(members.get(i.groupId) ?? []), i])
  const out: TomariAskedRow[] = []
  const placed = new Set<string>()
  for (const row of rows) {
    const groupId = groupOf.get(row.id)
    const all = groupId ? members.get(groupId) ?? [] : []
    if (!groupId || all.length < TOMARI_GROUP_MIN) { out.push(row); continue }
    if (placed.has(groupId)) continue
    placed.add(groupId)
    const listed = rows.filter(r => groupOf.get(r.id) === groupId)
    const first = [...all].sort((a, b) => a.askedAt - b.askedAt)[0]
    out.push({
      id: `group-${groupId}`, state: listed[0].state, stateWords: TOMARI_REQUEST_STATE_WORDS[listed[0].state],
      name: `${tomariAskedRowName(first, titles)}ほか${all.length - 1}件`,
      detail: tomariGroupCounts(all.map(i => i.state)),
      waited: null, still: null, question: null, answerable: false, open: null, openWord: '開く', clearable: false,
      group: { id: groupId, members: listed },
    })
  }
  return out
}

/** Each listed request's own row, in T1's order (a group's members too). */
function tomariAskedOwnRows(items: readonly TomariAskedItem[], input: { now: number; live: (sessionId: string) => TomariLiveStatus | undefined; titles: TomariRecordTitles; home: string | null }): TomariAskedRow[] {
  return tomariRequestOrder(items.filter(i => tomariRequestListed(i, input.now) && !i.cleared)).map((item): TomariAskedRow => {
    const sessionId = item.handoff?.sessionId ?? null
    const live = sessionId ? input.live(sessionId) : undefined
    const stillMs = tomariStillFor(item.state, item.handoff?.lastMoveAt ?? null, input.now)
    const still = stillMs === null ? null : tomariStillWords(stillMs)
    return {
      id: item.id, state: item.state, stateWords: TOMARI_REQUEST_STATE_WORDS[item.state],
      name: tomariAskedRowName(item, input.titles),
      detail: detailOf(item, still),
      waited: item.state === 'yourTurn' && input.now >= item.since ? tomariWaitedWords(input.now - item.since) : null,
      still,
      question: asksOnRow(item, live) && live?.line ? quoted(live.line) : null,
      asks: tomariRowAsks(item, live),
      answerable: tomariAnswerOffered(item, live),
      open: tomariAskedOpen(item, input.home), openWord: item.state === 'result' ? '見る' : '開く',
      clearable: tomariPutAwayAllowed(item.state),
    }
  })
}

/**
 * Where a row's ［開く］ goes: the consultation it was handed to, else とまり's own conversation (`home`) — a card there to
 * press, a request not handed yet; null for a handed consultation no longer on this PC (`tomariAskedOpen` says so).
 */
export function tomariAskedOpens(item: Pick<TomariAskedItem, 'handoff' | 'consultationFound'>, home: string | null): string | null {
  if (item.handoff?.sessionId) return item.consultationFound ? item.handoff.sessionId : null
  return home
}

/** What a row's ［開く］ does: the consultation, とまり's at the request's message (its card), or 「もう見つかりません」. */
export function tomariAskedOpen(item: Pick<TomariAskedItem, 'handoff' | 'consultationFound' | 'messageId'>, home: string | null): TomariAskedOpen | null {
  if (item.handoff?.sessionId && !item.consultationFound) return { kind: 'gone' }
  const sessionId = tomariAskedOpens(item, home)
  if (!sessionId) return null
  return { kind: 'consultation', sessionId, messageId: item.handoff?.sessionId ? null : item.messageId }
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
  for (const i of items) if (i.state !== 'done' && !i.cleared && tomariRequestListed(i, now)) counts.set(i.state, (counts.get(i.state) ?? 0) + 1)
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
    if (!(SINCE_ORDER as readonly string[]).includes(item.state) || item.cleared || item.since < lastClosedAt) continue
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
