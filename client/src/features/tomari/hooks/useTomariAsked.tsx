import { useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  TOMARI_ASKED_WORDS, tomariAskedRows, tomariAskedSummary, tomariNextYourTurnSession, tomariSinceLines, tomariSinceShown,
  type TomariAnswerResult, type TomariAskedRow, type TomariAskedView, type TomariLiveStatus,
} from '../../../../shared/tomari-asked'
import { useInterval } from '../../../shared/hooks/useInterval'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import {
  answerTomariAsked, askTomariSummary, clearTomariAsked, getTomariMade, openTomariMade, getTomariHandedCards, subscribeConsultationSaves, pressTomariFinish, getHandedConsultations, getTomariAsked, observeTomariHandoff, readAskedRecordTitles, subscribeTomari, tomariCardAnswered, type TomariAskedReads, type TomariAskedWrites,
} from '../api'
import { TomariAskedPanel, TomariSinceLines } from '../components/TomariAskedPanel'
import { LazyTomariFinishLine as TomariFinishLine, LazyTomariLineAbout as TomariLineAbout, LazyTomariMadeList as TomariMadeList, LazyTomariReportLine as TomariReportLine } from '../components/LazyTomariResults'
import { tomariReportOf, type TomariReport } from '../../../../shared/tomari-report'
import { runCommand } from '../../../shared/commands/commands'
import { TOMARI_HANDED_CARDS_WORDS, type TomariHandedCards } from '../../../../shared/tomari-handed-cards'
import { appCardKindOf } from '../../../../shared/app-card-kinds'
import { TOMARI_MADE_WORDS, type TomariMadeShown } from '../../../../shared/tomari-made'
import { tomariFinishLineRef, tomariLineRef, tomariSummaryText } from '../../../../shared/tomari-handoff'
import { TOMARI_FINISH_PRESS_WORDS } from '../../../../shared/tomari-asked'

interface Input {
  companyId: string | undefined
  /** account × company: what is held is for this key only. */
  scope: string | undefined
  /** とまり's conversation, offered by T10's gate: nothing of 「頼んだこと」 without it. */
  shown: boolean
  /** Today's status of each open consultation, by its id (the chat's, composed by the app). */
  live?: TomariLivePort
  /** Opens a consultation in the chat (the app's); `messageId`: とまり's conversation shown at that message (a card's reply). */
  openConsultation?: (sessionId: string, messageId?: string) => void
  ports?: { reads?: TomariAskedReads; writes?: TomariAskedWrites }
  /** The tag on a consultation とまり started (⑥). */
  tag: ReactNode
  /**
   * Draws one of the app's cards from a reply's part exactly as the chat does (AppShell hands the chat's `appCardElement`;
   * stage 2c). Absent: no card is drawn here.
   */
  drawCard?: (part: { type: string; data?: unknown }, key: string) => ReactNode
  /** The company folder on screen (「作ったもの」 are checked against it in main); absent: none shown. */
  companyRoot?: string
  /** Opens a company file in the app's own viewer (AppShell's tab), by its absolute path main checked. */
  openFile?: (absPath: string) => void
  /** A preview's fixed clock; absent = now. */
  now?: () => number
}

export interface TomariAsked {
  /** 「頼んだこと」 for the top of the inbox (under the box to talk to とまり); null while とまり is not shown. */
  panel: ReactNode
  /** ④ 「昨日から」, for under the inbox box and the head of とまり's conversation (null: nothing to say). */
  since: ReactNode
  /**
   * ⑥ The consultations とまり started, and their tag in 「AIへの相談」; `report`: how one ended, as a compact badge
   * (owner decision 2026-12-17 B; null while it is not over).
   */
  started: { ids: ReadonlySet<string>; tag: ReactNode; report?: (sessionId: string) => ReactNode } | null
  /** ② ⌘K 「次のあなたの番へ」: opens the longest waiting one (null: none waits). */
  nextYourTurn: (() => void) | null
  /** The pinned row's line: what waits, by state and count (null: nothing waits). */
  summary: string | null
  /** A settle card in とまり's conversation was answered (its 「まだ押していないカード」 goes). */
  onCardAnswered: (cardId: string) => void
  /** Under an app line of とまり's conversation: what it is about, read now (`KeptConversation.appLineExtra`); null: nothing. */
  lineExtra: (messageId: string) => ReactNode
  /** ［まとめを聞く］ pressed and allowed by main: the app's message for とまり's conversation to send (null: none waiting). */
  summaryRequest: TomariSummaryRequest | null
  takeSummaryRequest: () => void
}

/** ［まとめを聞く］'s message, for とまり's pinned conversation to send as its next turn (the chat's `appSend`). */
export interface TomariSummaryRequest {
  kind: 'appSend'
  text: string
  messageId: string
  answer: (reply: unknown) => void
}

/** Today's status of the open consultations (the chat's store): read when it changes, outside React's props. */
export interface TomariLivePort {
  subscribe: (listener: () => void) => () => void
  get: (sessionId: string) => TomariLiveStatus | undefined
}

const noSubscription = () => () => {}
/** ［まとめを聞く］ and what is said when main did not allow it (already asked, not over, or the press not seen). */
const TOMARI_SUMMARY_PRESS = 'まとめを聞く'
const TOMARI_SUMMARY_REFUSED = 'いまはまとめを頼めませんでした（とまりが作業中か、送れませんでした）。少し待ってもう一度押してください。'
const MINUTE = 60_000
const noOpen = () => {}
/** The record views read at most this many titles a call (`recordViews:topics`). */
const TITLE_BATCH = 200

function outcomeWords(r: TomariAnswerResult): { text: string; ok: boolean } {
  return r.ok ? { text: r.waiting ? `${TOMARI_ASKED_WORDS.answered}${TOMARI_ASKED_WORDS.answerWaits}` : TOMARI_ASKED_WORDS.answered, ok: true }
    : { text: TOMARI_ASKED_WORDS.answerFailed, ok: false }
}

/**
 * 「頼んだこと」 (piece T12): read from main where とまり is shown — when the company comes on screen and whenever main says
 * とまり changed — with the linked records' titles read again with the member's permission. Fixed words only (the rules
 * are client/shared/tomari-asked.ts); a minute's clock keeps 「2時間待ち」 and 「動きがありません」 current.
 */
export function useTomariAsked({ companyId, scope, shown, live, openConsultation, ports, tag, now: clock, drawCard, companyRoot, openFile }: Input): TomariAsked {
  const reads = ports?.reads
  const writes = ports?.writes
  const [held, setHeld] = useState<{ scope: string; view: TomariAskedView | null; titles: Record<string, string | null> | undefined; titleKey: string } | null>(null)
  const [handed, setHanded] = useState<{ scope: string; ids: ReadonlySet<string> } | null>(null)
  const [closedSince, setClosedSince] = useState<number | null>(null)
  const [now, setNow] = useState(() => (clock ?? Date.now)())
  const onScreen = useLatestRef(scope)
  const handedRef = useLatestRef(handed)
  useInterval(() => setNow((clock ?? Date.now)()), shown ? MINUTE : null)

  // A handed consultation open in any tab (opened from the list, after the app opened again): its status goes to main,
  // which translates it as for the tab とまり started (`tomariHandoffAfter`, one place). State and kind only, on a change.
  const told = useRef<{ scope: string | undefined; sent: Map<string, string> }>({ scope: undefined, sent: new Map() })
  const tellHanded = useCallback((c: string, k: string, ids: Iterable<string>) => {
    if (!live) return
    if (told.current.scope !== k) told.current = { scope: k, sent: new Map() }
    const sent = told.current.sent
    for (const id of ids) {
      const status = live.get(id)
      if (!status) { sent.delete(id); continue }
      const key = `${status.state}:${status.kind ?? ''}`
      if (sent.get(id) === key) continue
      sent.set(id, key)
      void observeTomariHandoff(c, id, { state: status.state, ...(status.kind ? { kind: status.kind } : {}) }, writes)
    }
  }, [live, writes])
  const liveChanges = useCallback((listener: (payload: undefined) => void) => live?.subscribe(() => listener(undefined)), [live])
  useIpcEvent(liveChanges, () => {
    const k = onScreen.current
    if (companyId && k && handedRef.current?.scope === k) tellHanded(companyId, k, handedRef.current.ids)
  }, !!companyId && shown && !!live)

  const [cards, setCards] = useState<{ scope: string; cards: Record<string, TomariHandedCards> } | null>(null)
  const [made, setMade] = useState<{ scope: string; root: string; made: Record<string, TomariMadeShown>; titles: Record<string, string | null> } | null>(null)
  const madeSeq = useRef(0)
  const titlesSeq = useRef(0)
  // Made records' titles, read with the member's permission at this very reading (access may have been taken away since),
  // in the record views' batches; until they come back, or for one not readable now, a record is counted only.
  const readMadeTitles = useCallback(async (c: string, k: string, shownMade: Record<string, TomariMadeShown>) => {
    const seq = ++titlesSeq.current
    setMade(m => (m && m.scope === k && m.made === shownMade ? { ...m, titles: {} } : m))
    const ids = [...new Set(Object.values(shownMade).flatMap(m => m.items.flatMap(i => (i.kind === 'record' ? [i.recordId] : []))))]
    if (!ids.length) return
    const titles: Record<string, string | null> = {}
    for (let i = 0; i < ids.length; i += TITLE_BATCH) Object.assign(titles, await readAskedRecordTitles(c, ids.slice(i, i + TITLE_BATCH), reads) ?? {})
    if (onScreen.current === k && titlesSeq.current === seq) setMade(m => (m && m.scope === k && m.made === shownMade ? { ...m, titles } : m))
  }, [reads, onScreen])
  // The hand-off list is read even while とまり itself is not on screen: consultations handed on earlier stay handed.
  const subscribeHanded = useCallback((listener: (payload: undefined) => void) => {
    if (!companyId) return undefined
    listener(undefined)
    return subscribeTomari(companyId, () => listener(undefined), reads)
  }, [companyId, reads])
  useIpcEvent(subscribeHanded, () => {
    if (!companyId || !scope) return
    const c = companyId
    const k = scope
    void getHandedConsultations(c, reads).then(ids => {
      if (onScreen.current !== k) return
      setHanded({ scope: k, ids: new Set(ids) })
      tellHanded(c, k, ids)
    })
  }, !!companyId)

  const subscribe = useCallback((listener: (payload: undefined) => void) => {
    if (!companyId || !shown) return undefined
    listener(undefined)
    return subscribeTomari(companyId, () => listener(undefined), reads)
  }, [companyId, shown, reads])
  useIpcEvent(subscribe, () => {
    if (!companyId || !scope) return
    const c = companyId
    const k = scope
    // The cards handed consultations show (stage 2c): read again from their history with each change of とまり.
    if (drawCard) void getTomariHandedCards(c, reads).then(found => { if (onScreen.current === k) setCards({ scope: k, cards: found }) })
    // 「作ったもの」 (stage 2b): checked by main for the folder on screen, read again with each change of とまり.
    if (companyRoot) {
      const root = companyRoot
      // Only the latest reading lands (an older one coming back late never puts back what it read).
      const seq = ++madeSeq.current
      void getTomariMade(c, root, reads).then(made => {
        if (onScreen.current !== k || madeSeq.current !== seq) return
        setMade({ scope: k, root, made, titles: {} })
        void readMadeTitles(c, k, made)
      })
    }
    void getTomariAsked(c, reads).then(view => {
      if (onScreen.current !== k) return
      setNow((clock ?? Date.now)())
      const ids = [...new Set((view?.items ?? []).flatMap(i => i.recordIds))]
      const titleKey = ids.join(',')
      // Titles are read again with every answer; new records name and count nothing until their reading comes back.
      setHeld(h => (h && h.scope === k && h.titleKey === titleKey ? { ...h, view } : { scope: k, view, titles: ids.length ? undefined : {}, titleKey }))
      if (!ids.length) return
      void readAskedRecordTitles(c, ids, reads).then(titles => {
        if (onScreen.current === k && titles) setHeld(h => (h && h.scope === k && h.titleKey === titleKey ? { ...h, titles } : h))
      })
    })
  }, !!companyId && shown)

  const current = held && held.scope === scope && shown ? held : null
  const view = current?.view ?? null
  const titles = current?.titles
  const items = useMemo(() => view?.items ?? [], [view])
  const home = view?.conversationId ?? null
  // Only the handed consultations' own statuses re-render the rows (a streaming reply elsewhere does not).
  const sessions = useMemo(() => [...new Set(items.flatMap(i => (i.handoff?.sessionId ? [i.handoff.sessionId] : [])))], [items])
  const liveKey = useSyncExternalStore(live?.subscribe ?? noSubscription, () => (live ? JSON.stringify(sessions.map(id => live.get(id) ?? null)) : ''))
  const rows = useMemo(() => {
    const now_ = JSON.parse(liveKey || '[]') as Array<TomariLiveStatus | null>
    const byId = new Map(sessions.map((id, i) => [id, now_[i] ?? undefined]))
    return tomariAskedRows(items, { now, live: id => byId.get(id), titles, home })
  }, [items, now, sessions, liveKey, titles, home])

  // The rows by request id (a group's members too) and by group: an app line names what it is about from these.
  const byId = useMemo(() => {
    const map = new Map<string, TomariAskedRow>()
    for (const r of [...rows.shown, ...rows.more, ...rows.over]) {
      if (r.group) { map.set(r.id, r); for (const m of r.group.members) map.set(m.id, m) } else map.set(r.id, r)
    }
    return map
  }, [rows])

  const onAnswer = useCallback(async (requestId: string, words: string) => {
    if (!companyId || !view) return outcomeWords({ ok: false, reason: 'failed' })
    return outcomeWords(await answerTomariAsked(companyId, view.conversationId, requestId, words, writes))
  }, [companyId, view, writes])

  const onClear = useCallback((requestId: string) => { if (companyId) void clearTomariAsked(companyId, requestId, writes) }, [companyId, writes])
  // Opening a 済みました is looking at it: it is put away too (design: 済みました is told once, then leaves).
  const onOpen = useCallback((row: TomariAskedRow) => {
    if (row.open?.kind !== 'consultation') return
    ;(openConsultation ?? noOpen)(row.open.sessionId, row.open.messageId ?? undefined)
    if (row.state === 'done' && row.clearable) onClear(row.id)
  }, [openConsultation, onClear])

  // A handed consultation saved (a card came, or went with a deletion): its cards are read again, once per burst of saves.
  const handedNow = handed && handed.scope === scope ? handed.ids : null
  const cardTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const savesOf = useCallback((listener: (sessionId: string) => void) => (companyId ? subscribeConsultationSaves(companyId, listener, reads) : undefined), [companyId, reads])
  useIpcEvent(savesOf, (sessionId: string) => {
    if (!companyId || !scope || !handedNow?.has(sessionId)) return
    const c = companyId
    const k = scope
    clearTimeout(cardTimer.current)
    cardTimer.current = setTimeout(() => {
      void getTomariHandedCards(c, reads).then(found => { if (onScreen.current === k) setCards({ scope: k, cards: found }) })
    }, 400)
  }, !!drawCard && !!companyId && shown)
  const cardsNow = cards && cards.scope === scope ? cards.cards : null
  const cardsExtra = useCallback((requestId: string): ReactNode => {
    const found = cardsNow?.[requestId]
    if (!found || !drawCard) return null
    return (
      <div data-tomari-cards={requestId} className="mb-1.5 ml-2 mr-1 flex flex-col gap-1.5">
        {/* Main hands only mirrorable kinds; checked here too, so nothing else is ever drawn outside its consultation. */}
        {found.parts.filter(part => appCardKindOf(part.type)?.mirrorable).map(part => drawCard(part, part.id))}
        {found.others > 0 && (
          <p data-tomari-cards-others className="flex items-center gap-2 text-caption font-normal text-text-muted">
            {TOMARI_HANDED_CARDS_WORDS.others(found.others)}
            <button type="button" onClick={() => (openConsultation ?? noOpen)(found.sessionId, found.messageId)}
              className="shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised">［{TOMARI_HANDED_CARDS_WORDS.open}］</button>
          </p>
        )}
      </div>
    )
  }, [cardsNow, drawCard, openConsultation])
  const madeNow = made && made.scope === scope && made.root === companyRoot ? made.made : null
  const madeTitlesNow = made && made.scope === scope && made.root === companyRoot ? made.titles : null
  // Unfolding 「作ったもの」 reads the titles again (nothing else may have told the app that access changed).
  const onExpandMade = useCallback(() => {
    if (companyId && made && made.scope === scope && made.root === companyRoot) void readMadeTitles(companyId, made.scope, made.made)
  }, [companyId, made, scope, companyRoot, readMadeTitles])
  const recordTitle = useCallback((recordId: string) => madeTitlesNow?.[recordId], [madeTitlesNow])
  const onOpenRecord = useCallback((recordId: string) => { void runCommand('record.open', { recordId }).catch(() => {}) }, [])
  const onOpenMade = useCallback(async (requestId: string, itemId: string): Promise<string | null> => {
    if (!companyId || !view || !companyRoot) return TOMARI_MADE_WORDS.refused['not-shown']
    const result = await openTomariMade(companyId, view.conversationId, companyRoot, requestId, itemId, writes)
    if (!result.ok) return TOMARI_MADE_WORDS.refused[result.reason]
    if (result.opened === 'app') openFile?.(result.path)
    return null
  }, [companyId, view, companyRoot, writes, openFile])
  const madeExtra = useCallback((requestId: string) => {
    const m = madeNow?.[requestId]
    return m ? <TomariMadeList requestId={requestId} made={m} onOpen={onOpenMade} recordTitle={recordTitle} onOpenRecord={onOpenRecord} onExpand={onExpandMade} /> : null
  }, [madeNow, onOpenMade, recordTitle, onOpenRecord, onExpandMade])
  // A group's finishing (stage 2a): one press at a time per group; what it did comes back as main's next view.
  const finishes = view?.finishes
  const [finishPressing, setFinishPressing] = useState<ReadonlySet<string>>(new Set())
  const [finishSaid, setFinishSaid] = useState<{ groupId: string; text: string } | null>(null)
  // Held in a ref too: a second click before the button re-rendered disabled is not a second press.
  const finishInFlight = useRef(new Set<string>())
  const onFinish = useCallback(async (groupId: string, action: 'start' | 'cancel') => {
    if (!companyId || !view || !scope || finishInFlight.current.has(groupId)) return
    const k = scope
    finishInFlight.current.add(groupId)
    setFinishPressing(p => new Set(p).add(groupId))
    setFinishSaid(null)
    const result = await pressTomariFinish(companyId, view.conversationId, groupId, action, [...(view.finishes?.[groupId]?.finished ?? [])], writes)
    finishInFlight.current.delete(groupId)
    if (onScreen.current !== k) return
    setFinishPressing(p => { const next = new Set(p); next.delete(groupId); return next })
    if (!result.ok) setFinishSaid({ groupId, text: TOMARI_FINISH_PRESS_WORDS.refused[result.reason] })
  }, [companyId, view, scope, writes, onScreen])
  const finishLine = useCallback((groupId: string, kind: Parameters<typeof TomariFinishLine>[0]['kind']) => (
    <TomariFinishLine groupId={groupId} kind={kind} finish={finishes?.[groupId]} pressing={finishPressing.has(groupId)}
      said={finishSaid?.groupId === groupId ? finishSaid.text : null} onPress={(g, a) => void onFinish(g, a)} />
  ), [finishes, finishPressing, finishSaid, onFinish])

  // How each handed consultation ended (owner decision 2026-12-17 B): the app's facts only — the row's state and what its
  // status asks, the cards still waiting, what the app recorded it made —, never a reply's words.
  const reportFor = useCallback((requestId: string): TomariReport | null => {
    const row = byId.get(requestId)
    // Only a consultation とまり handed on (never a card in とまり's own conversation); one no longer in this computer's
    // history (`gone`, only ever a handed one) still says how it ended, without a link.
    if (!row || row.group || !(row.open?.kind === 'gone' || (row.open?.kind === 'consultation' && handedNow?.has(row.open.sessionId)))) return null
    const m = madeNow?.[requestId]
    const found = cardsNow?.[requestId]
    return tomariReportOf({
      state: row.state,
      asks: row.asks ?? null,
      cards: found ? { waiting: found.others } : null,
      made: m ? { shown: m.items.length, hidden: m.hidden, more: m.more } : null,
    })
  }, [byId, madeNow, cardsNow, handedNow])
  const reportLine = useCallback((requestId: string): ReactNode => {
    const report = reportFor(requestId)
    const row = byId.get(requestId)
    if (!report || !row) return null
    return <TomariReportLine report={report} onOpen={row.open?.kind === 'consultation' ? () => onOpen(row) : undefined} />
  }, [reportFor, byId, onOpen])

  const rowExtra = useCallback((requestId: string): ReactNode => {
    const report_ = reportLine(requestId)
    const made_ = madeExtra(requestId)
    const cards_ = cardsExtra(requestId)
    return report_ || made_ || cards_ ? <>{report_ && <div className="mb-1 ml-2">{report_}</div>}{made_}{cards_}</> : null
  }, [reportLine, madeExtra, cardsExtra])

  const panel = view ? <TomariAskedPanel shown={rows.shown} more={rows.more} over={rows.over} onOpen={onOpen} onClear={onClear} onAnswer={onAnswer} rowExtra={rowExtra}
    groupExtra={groupId => (finishes?.[groupId]?.status === 'awaiting' ? finishLine(groupId, 'awaiting') : null)} /> : null

  const lastClosedAt = view?.lastClosedAt ?? null
  const sinceLines = useMemo(() => (lastClosedAt !== null && tomariSinceShown(lastClosedAt, now) ? tomariSinceLines(items, lastClosedAt, titles) : []),
    [items, lastClosedAt, now, titles])
  const since = lastClosedAt !== null && closedSince !== lastClosedAt && sinceLines.length
    ? <TomariSinceLines closedAt={lastClosedAt} lines={sinceLines} onClose={() => setClosedSince(lastClosedAt)} />
    : null

  const startedIds = handed && handed.scope === scope ? handed.ids : null
  // The list's badge: the same report, by the consultation it was handed to.
  const reportBySession = useMemo(() => {
    const map = new Map<string, TomariReport>()
    for (const row of byId.values()) {
      if (row.group || row.open?.kind !== 'consultation') continue
      const report = reportFor(row.id)
      if (report) map.set(row.open.sessionId, report)
    }
    return map
  }, [byId, reportFor])
  // Present once the hand-off list is read — empty included: the chat treats not-read-yet differently from none.
  const started = useMemo(() => (startedIds ? {
    ids: startedIds, tag,
    report: (sessionId: string) => { const r = reportBySession.get(sessionId); return r ? <TomariReportLine report={r} compact /> : null },
  } : null), [startedIds, tag, reportBySession])
  const nextSession = tomariNextYourTurnSession(items, home)
  const nextYourTurn = useMemo(() => (nextSession && openConsultation ? () => openConsultation(nextSession) : null), [nextSession, openConsultation])

  const onCardAnswered = useCallback((cardId: string) => { if (companyId) void tomariCardAnswered(companyId, cardId, writes) }, [companyId, writes])

  const summary = useMemo(() => (view ? tomariAskedSummary(items, now) : null), [view, items, now])

  // ［まとめを聞く］ (stage 1b): offered by main per group (once); the press asks main with its mark, then とまり's
  // conversation sends the app's message main gave (a read-only turn: nothing is handed on or passed on there).
  const [summaryRequest, setSummaryRequest] = useState<{ scope: string; value: TomariSummaryRequest } | null>(null)
  const [summaryAsked, setSummaryAsked] = useState<ReadonlySet<string>>(new Set())
  const [summarySaid, setSummarySaid] = useState<{ groupId: string; text: string } | null>(null)
  const askSummary = useCallback(async (groupId: string, count: number) => {
    if (!companyId || !view || !scope) return
    const k = scope
    setSummaryAsked(a => new Set(a).add(groupId))
    const giveBack = () => {
      if (onScreen.current !== k) return
      setSummaryAsked(a => { const next = new Set(a); next.delete(groupId); return next })
      setSummarySaid({ groupId, text: TOMARI_SUMMARY_REFUSED })
    }
    const answer = await askTomariSummary(companyId, view.conversationId, groupId, tomariSummaryText(count, groupId), writes)
    if (onScreen.current !== k) return
    if (!answer.ok) { giveBack(); return }
    setSummarySaid(null)
    // Not sent (とまり busy, or the send failed): the button comes back; a reply that came is the answer.
    const reply = (r: unknown) => { if (!(r && typeof r === 'object' && (r as { ok?: unknown }).ok === true) && (r as { reason?: unknown } | null)?.reason !== 'stopped') giveBack() }
    setSummaryRequest({ scope: k, value: { kind: 'appSend', text: answer.text, messageId: answer.messageId, answer: reply } })
  }, [companyId, view, scope, writes, onScreen])
  const summaries = view?.summaries
  const lineExtra = useCallback((messageId: string): ReactNode => {
    const finishRef = tomariFinishLineRef(messageId)
    if (finishRef) return finishLine(finishRef.groupId, finishRef.kind)
    const ref = tomariLineRef(messageId)
    if (!ref) return null
    if (ref.kind === 'group') {
      const group = byId.get(`group-${ref.groupId}`)
      const count = summaries?.[ref.groupId]
      const offered = !!count && !summaryAsked.has(ref.groupId)
      const said = summarySaid?.groupId === ref.groupId ? summarySaid.text : null
      if (!group && !offered && !said) return null
      return (
        <div data-tomari-line-group={ref.groupId} className="flex min-w-0 flex-wrap items-center gap-2">
          {group && <span data-line-name className="min-w-0 truncate text-small text-text">{group.name}（{group.detail}）</span>}
          {offered && (
            <button type="button" data-line-summary onClick={() => void askSummary(ref.groupId, count)}
              className="shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised">［{TOMARI_SUMMARY_PRESS}］</button>
          )}
          {said && <span role="alert" className="text-caption font-normal text-danger-text">{said}</span>}
        </div>
      )
    }
    const row = byId.get(ref.requestId)
    if (!row) return null
    // The report and what it made, under the line too (owner 2026-12-17 B: とまり's conversation and the list).
    const report_ = reportLine(ref.requestId)
    const made_ = madeExtra(ref.requestId)
    return (
      <>
        <TomariLineAbout row={row} asks={ref.line === 'yourTurn'} onAnswer={onAnswer} onOpen={onOpen} />
        {report_}
        {made_}
      </>
    )
  }, [byId, onAnswer, onOpen, summaries, summaryAsked, summarySaid, askSummary, finishLine, reportLine, madeExtra])

  const takeSummaryRequest = useCallback(() => setSummaryRequest(null), [])
  const pendingSummary = summaryRequest && summaryRequest.scope === scope ? summaryRequest.value : null

  return { panel, since, started, nextYourTurn, onCardAnswered, summary, lineExtra, summaryRequest: pendingSummary, takeSummaryRequest }
}
