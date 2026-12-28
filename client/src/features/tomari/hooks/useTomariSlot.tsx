import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChatSession } from '../../../../shared/chat-history'
import type { ConsultationTopic } from '../../../../shared/consultation-topics'
import { TOMARI_OPEN_ASK_AGAIN_MS, tomariOpenMayAskAgain, type TomariScreenView } from '../../../../shared/tomari-screen'
import { WATCH_NAME } from '../../../../shared/thing-words'
import type { WatchState } from '../../../../shared/watch-character'
import type { Destination } from '../../../shared/frame/destinations'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import {
  continueTomari, flushTomariSession, forgetAllTomari, forgetTomariMemoLine, getTomariSession, getTomariView, openTomari, readMemoRecords,
  reportTomariOnScreen, saveTomariSession, setTomariMemoLine, subscribeTomari, type TomariKeyReads, type TomariReads, type TomariScreenPort, type TomariWrites,
} from '../api'
import { compactionLines, memoRecordIds, memoRows, TOMARI_TALK_LABEL, TOMARI_TALK_WORDS, TOMARI_EMPTY_HINT, TOMARI_MEMORY_TITLE, TOMARI_PLACEHOLDER, TOMARI_ROW_IDLE, TOMARI_STRIP_LINE } from '../model'
import { TOMARI_DESTINATION } from '../destinations'
import { TomariMemoryPanel } from '../components/TomariMemoryPanel'
import type { TalkEditor } from '../components/TomariTalkBox'
import { useTomariTalk, type TomariSendRequest } from './useTomariTalk'
import { TOMARI_FROM_TAG, TOMARI_NEXT_YOUR_TURN_ACTION } from '../model'
import { runCommand } from '../../../shared/commands/commands'
import { useTomariAsked, type TomariAsked, type TomariLivePort, type TomariSummaryRequest } from './useTomariAsked'

interface TomariSlotInput {
  companyId: string | undefined
  /** The signed-in member: とまり is one per account × company. */
  userId: string | undefined
  /** The member's own character (features/watch, composed by AppShell: no feature imports another). */
  character?: (state: WatchState, size: 16 | 24 | 32) => ReactNode
  /** A preview's ports; absent = the main process. */
  ports?: { reads?: TomariReads; writes?: TomariWrites; keys?: TomariKeyReads; screen?: TomariScreenPort; asked?: Parameters<typeof useTomariAsked>[0]['ports'] }
  /** The app's voice input for a box (the chat's microphone, composed by AppShell); absent = no microphone. */
  mic?: (editor: TalkEditor, place: 'inbox' | 'strip') => ReactNode
  /** Shows this conversation in the chat (AppShell: the chat pane shown, `chat.openConsultation` puts とまり in front). */
  onOpenConversation?: (conversationId: string) => void
  /** Changes when the call key may have changed (AppShell: the settings opened or closed). */
  keyEpoch?: unknown
  /** Today's status of each open consultation by its id (the chat's, composed by AppShell): ①'s question (T12). */
  live?: TomariLivePort
  /** Opens a consultation in the chat (AppShell): 「頼んだこと」's ［開く］ and ⌘K 「次のあなたの番へ」 (T12). */
  openConsultation?: (sessionId: string, messageId?: string) => void
  /** The chat's drawing of an app card from a reply's part (AppShell): a handed consultation's cards in 「頼んだこと」 (stage 2c). */
  drawCard?: (part: { type: string; data?: unknown }, key: string) => ReactNode
  /** The company folder on screen and the app's file opener (AppShell): 「作ったもの」 (stage 2b). */
  companyRoot?: string
  openFile?: (absPath: string) => void
}

/** The ways to call とまり (piece T11): each null while とまり is not shown (T10's gate). */
export interface TomariCalls {
  /** 「とまりに話しかける」 at the top of 受け箱 (気づき's panel draws it under its head row). */
  box: ReactNode
  /** The strip the member's key opens (drawn over the screen). */
  strip: ReactNode
  /**
   * 「とまりに話しかける」 from 気づき's character (とまり design D15: it replaces stage 2's 「ACB に聞く」, which opened a new
   * consultation each time): its name, and the press — the caret into the box above, nothing sent or opened.
   */
  talkFromCharacter: { label: string; run: () => void }
  /**
   * ⌘K's rows with とまり's face: 「とまりに話しかける」 (runs `tomari.talk`) and, while a 「頼んだこと」 waits for the member,
   * 「次のあなたの番へ」 (T12: opens the one waiting longest).
   */
  palette: Array<{ action: { id: string; title: string; kindName: string; words: readonly string[] }; icon: ReactNode; run: () => void }>
}

/** What the chat pins at the top of 「AIへの相談」 (its `PinnedConversation`, matched by shape: the app composes the two). */
export interface TomariPinned {
  conversationId: string
  row: (p: { active: boolean; onOpen: () => void; compact?: boolean }) => ReactNode
  kept: {
    store: {
      get: (companyId: string, conversationId: string) => Promise<ChatSession | null>
      save: (companyId: string, session: ChatSession) => ReturnType<typeof saveTomariSession>
      flush: (companyId: string, session: ChatSession) => ReturnType<typeof flushTomariSession>
    }
    assistant: { name: string; icon: ReactNode }
    strip: ReactNode
    overlay: ReactNode
    linesAfter: ReadonlyMap<string, string>
    emptyHint: string
    placeholder: string
    beforeContinue: () => Promise<boolean>
    /** A settle card answered: its 「まだ押していないカード」 in 「頼んだこと」 goes (T12). */
    onCardAnswered: (cardId: string) => void
    /** とまり changed in main (`tomari:changed`): the open conversation reads in the lines the app wrote. */
    onStoredChange: (listener: () => void) => () => void
    /** The AI's in-between words fold into 「作業メモ」: とまり is the place of short answers (orchestrator design D-O4). */
    foldNotes: true
    /** Under the app's lines: the handed consultation the line is about, its question and ［答える］ (stage 1). */
    appLineExtra: (messageId: string) => ReactNode
  }
  generation: number
  /** 「とまりが伝えました」 in another consultation opens とまり (relay.ts `RelaySource`). */
  relaySource: 'tomari'
  /**
   * A send from the box or the strip, or ［まとめを聞く］'s message (the app's words), for the pinned conversation to take (it
   * answers when that turn ends).
   */
  request: TomariSendRequest | TomariSummaryRequest | null
  onRequestTaken: () => void
  /** ⑥ The consultations とまり started, tagged 「とまりから」 in the list (T12). */
  started?: { ids: ReadonlySet<string>; tag: ReactNode; report?: (sessionId: string) => ReactNode }
  /** Shown and in view in the chat or not: main holds とまり's Mac notification meanwhile (T15). */
  onShown: (shown: boolean) => void
}

/**
 * とまり's slot (piece T10): its one conversation pinned at the top of 「AIへの相談」 — never closed or deleted, kept in
 * とまり's own file — its name and face on the replies, 「ここで覚え直しました」 lines, and 「とまりが覚えていること」 (fix in
 * place, 忘れて, 全部忘れる). Read when the company comes on screen and when main says とまり changed.
 */
const TALK_PALETTE_ACTION = { id: 'tomari', title: TOMARI_TALK_LABEL, kindName: WATCH_NAME, words: TOMARI_TALK_WORDS }

export function useTomariSlot({ companyId: company, userId, character, ports, mic, onOpenConversation, keyEpoch, live, openConsultation, drawCard, companyRoot, openFile }: TomariSlotInput): { destination: Destination; pinned: TomariPinned | null; refused: boolean; calls: TomariCalls | null; asked: Pick<TomariAsked, 'panel' | 'since'>; handedConsultation: (sessionId: string) => boolean | undefined } {
  // One とまり per account × company: everything held is for this key only.
  const companyId = company && userId ? company : undefined
  const key = companyId ? `${userId}\u0000${companyId}` : undefined
  const reads = ports?.reads
  const writes = ports?.writes
  const screen = ports?.screen
  const [held, setHeld] = useState<{ key: string; conversationId: string | null; view: TomariScreenView | null } | null>(null)
  const [titles, setTitles] = useState<Record<string, ConsultationTopic | null> | undefined>(undefined)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [said, setSaid] = useState<{ text: string; ok: boolean } | null>(null)
  const [generation, setGeneration] = useState(0)
  const onScreen = useLatestRef(key)
  const characterRef = useLatestRef(character)

  const take = useCallback((c: string, k: string, view: TomariScreenView | null) => {
    if (onScreen.current !== k) return
    setHeld(h => (h && h.key === k ? { ...h, view } : h))
    // The memo's records by their titles as the member reads them now (never a title kept by とまり, nor one read
    // before: until the server answers again, no title shows and nothing is counted).
    setTitles(undefined)
    void readMemoRecords(c, memoRecordIds(view), reads).then(t => { if (onScreen.current === k && t) setTitles(t) })
  }, [onScreen, reads])

  // Opened when the company comes on screen and again when the settings close (「とまりを使う」 may have changed: main's
  // gate answers anew), then read again whenever main says it changed. Not offered for a reason that may pass by itself
  // (the role not read now — 0.7.10's startup made the first read time out —, the sign-in not confirmed in main yet): asked
  // again a few times (`TOMARI_OPEN_ASK_AGAIN_MS`, about two minutes), never after a definite no.
  const fresh = useRef(true)
  // `opens`: the latest `tomari:open` asked; an older answer landing after it (the settings closed meanwhile, another
  // company and back) changes nothing — neither what is held nor the asking again.
  const again = useRef<{ ask: (() => void) | null; timer: ReturnType<typeof setTimeout> | null; tries: number; opens: number }>({ ask: null, timer: null, tries: 0, opens: 0 })
  const subscribe = useCallback((listener: (payload: undefined) => void) => {
    if (!companyId) return undefined
    void keyEpoch
    void userId
    fresh.current = true
    const a = again.current
    if (a.timer) clearTimeout(a.timer)
    const ask = () => listener(undefined)
    Object.assign(a, { ask, timer: null, tries: 0 })
    listener(undefined)
    const stop = subscribeTomari(companyId, () => listener(undefined), reads)
    return () => {
      stop()
      if (a.ask !== ask) return
      if (a.timer) clearTimeout(a.timer)
      Object.assign(a, { ask: null, timer: null })
    }
  }, [companyId, userId, reads, keyEpoch])
  useIpcEvent(subscribe, () => {
    if (!companyId || !key) return
    const c = companyId
    const k = key
    const reopen = fresh.current
    fresh.current = false
    const a = again.current
    void (async () => {
      const kept = !reopen && held?.key === k && held.conversationId ? held.conversationId : null
      const asked = kept ? null : ++a.opens
      const opened = kept ? { offered: true as const, conversationId: kept } : await openTomari(c, reads)
      if (onScreen.current !== k || (asked !== null && asked !== a.opens)) return
      if (!tomariOpenMayAskAgain(opened)) {
        if (a.timer) clearTimeout(a.timer)
        Object.assign(a, { timer: null, tries: 0 })
      } else if (a.ask && !a.timer && a.tries < TOMARI_OPEN_ASK_AGAIN_MS.length) {
        const ask = a.ask
        a.timer = setTimeout(() => { a.timer = null; if (a.ask === ask) ask() }, TOMARI_OPEN_ASK_AGAIN_MS[a.tries++])
      }
      setHeld({ key: k, conversationId: opened.offered ? opened.conversationId : null, view: held?.key === k ? held.view : null })
      take(c, k, opened.offered ? await getTomariView(c, reads) : null)
    })()
  }, !!key)

  const current = held && held.key === key ? held : null
  const conversationId = current?.conversationId ?? null
  const view = current?.view ?? null
  // Read through a ref: the screen hands a new function each render, and the face is the member's own either way.
  const face = useCallback((size: 16 | 24 | 32, state: WatchState = 'idle') => characterRef.current?.(state, size) ?? null, [characterRef])

  const store = useMemo(() => ({
    get: (c: string, id: string) => getTomariSession(c, id, reads),
    save: (c: string, session: ChatSession) => saveTomariSession(c, session, writes),
    flush: (c: string, session: ChatSession) => flushTomariSession(c, session, writes),
  }), [reads, writes])

  // A press's answer, for the account × company the press was made in (`k`, taken before it was sent): the view it
  // changed to, or why nothing changed (read again). Another company on screen by then: nothing of it shows.
  const after = useCallback((c: string, k: string, next: TomariScreenView | null, done: string) => {
    if (onScreen.current !== k) return false
    if (next) { take(c, k, next); setSaid({ text: done, ok: true }); return true }
    setSaid({ text: 'できませんでした。開き直してから、もう一度お試しください。', ok: false })
    void getTomariView(c, reads).then(v => take(c, k, v))
    return false
  }, [take, reads, onScreen])

  // T11: everything of it only where T10's gate offered とまり's conversation (`conversationId`).
  const talk = useTomariTalk({
    scope: key, shown: !!conversationId, face, mic, keyEpoch,
    onOpenConversation: conversationId && onOpenConversation ? () => onOpenConversation(conversationId) : undefined, keyReads: ports?.keys,
  })
  // T12: 「頼んだこと」 only where T10's gate offered とまり's conversation (`conversationId`).
  const fromTag = useMemo(() => <span className="inline-flex items-center gap-0.5 rounded-small border border-ai-border bg-ai-bg px-1 text-caption font-normal text-ai-text">{face(16)}{TOMARI_FROM_TAG}</span>, [face])
  const asked = useTomariAsked({ companyId, scope: key, shown: !!conversationId, live, openConsultation, ports: ports?.asked, tag: fromTag, drawCard, companyRoot, openFile })
  const nextYourTurn = asked.nextYourTurn
  const calls = useMemo<TomariCalls | null>(() => (talk.box ? {
    box: talk.box, strip: talk.strip,
    talkFromCharacter: { label: TOMARI_TALK_LABEL, run: talk.focusBox },
    palette: [
      { action: TALK_PALETTE_ACTION, icon: face(16), run: () => { void runCommand('tomari.talk').catch(() => {}) } },
      ...(nextYourTurn ? [{ action: TOMARI_NEXT_YOUR_TURN_ACTION, icon: face(16), run: nextYourTurn }] : []),
    ],
  } : null), [talk.box, talk.strip, talk.focusBox, face, nextYourTurn])

  // Kept stable: the chat re-subscribes when it changes, which would drop a line it was holding until a reply ended.
  const onStoredChange = useCallback((listener: () => void) => (companyId ? subscribeTomari(companyId, listener, reads) : () => {}), [companyId, reads])

  const rows = useMemo(() => memoRows(view, titles), [view, titles])
  const overlay = useMemo(() => memoryOpen && companyId && conversationId && key ? (
    <TomariMemoryPanel rows={rows.rows} unreadable={rows.unreadable} readOnly={!!view?.readOnly} health={view?.health ?? 'ok'}
      face={face(24)} said={said} onClose={() => setMemoryOpen(false)}
      onFix={async (lineId, text) => {
        if (!view) return ''
        const ok = after(companyId, key, await setTomariMemoLine(companyId, lineId, text, writes), '直しました。次に話しかけたときから、直したメモで話します。')
        return ok ? null : '直せませんでした。'
      }}
      onForget={lineId => {
        if (!view) return
        void forgetTomariMemoLine(companyId, lineId, writes)
          .then(next => after(companyId, key, next, '忘れました。とまりは頭の中を新しくして、直したメモだけを持って続けます。'))
      }}
      onForgetAll={() => {
        if (!view) return
        void forgetAllTomari(companyId, conversationId, writes).then(next => {
          // The conversation was emptied underneath: its tab starts again from the file.
          if (after(companyId, key, next, '全部忘れました。')) setGeneration(g => g + 1)
        })
      }} />
  ) : null, [memoryOpen, companyId, conversationId, key, rows, view, face, said, after, writes])


  const pinned = useMemo<TomariPinned | null>(() => {
    if (!companyId || !conversationId) return null
    const c = companyId
    return {
      conversationId,
      generation,
      relaySource: 'tomari',
      request: asked.summaryRequest ?? talk.request,
      onRequestTaken: asked.summaryRequest ? asked.takeSummaryRequest : talk.takeRequest,
      ...(asked.started ? { started: asked.started } : {}),
      // T15: while it is in front of the member, a 「あなたの番です」 rings nothing.
      onShown: shown => reportTomariOnScreen(shown ? c : null, screen),
      // `compact`: stuck at the top of the scrolled list (owner FB 2026-12-01 #56), one line so the list keeps its room.
      row: ({ active, onOpen, compact }) => (
        <button type="button" onClick={onOpen} aria-current={active ? 'page' : undefined} data-tomari-pinned data-compact={compact ? 'true' : undefined}
          className={`${compact ? 'gap-1.5 py-1' : 'mb-2 mt-1 gap-2 py-2'} flex w-full items-center rounded-control border px-2 text-left focus-visible:outline-focus-ring ${active ? 'border-selected-border bg-selected-bg' : 'border-[color:var(--color-border)] bg-surface-raised hover:bg-surface-sunken'}`}>
          {face(compact ? 16 : 32)}
          {compact
            ? <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
              <span className="shrink-0 text-small font-strong text-text">{WATCH_NAME}</span>
              <span data-tomari-row-line className="min-w-0 truncate text-caption font-normal text-text-muted" title={asked.summary ?? TOMARI_ROW_IDLE}>{asked.summary ?? TOMARI_ROW_IDLE}</span>
            </span>
            : <span className="min-w-0 flex-1">
              <span className="block text-small font-strong text-text">{WATCH_NAME}</span>
              {/* What waits, or that とまり is there: short words that wrap rather than cut (no close or delete button says the rest). */}
              <span data-tomari-row-line className="block break-words text-caption font-normal text-text-muted">{asked.summary ?? TOMARI_ROW_IDLE}</span>
            </span>}
        </button>
      ),
      kept: {
        store,
        assistant: { name: WATCH_NAME, icon: face(24) },
        // ④ 「昨日から」 under the strip, at the head of the conversation too (T12).
        strip: (<>
          <div data-tomari-strip className="flex flex-shrink-0 items-center gap-2 border-b border-[color:var(--color-border)] px-3 py-1 text-caption font-normal text-text-muted">
            {face(16)}<span className="min-w-0 flex-1 truncate">{TOMARI_STRIP_LINE}</span>
            <button type="button" aria-expanded={memoryOpen} onClick={() => {
              setSaid(null)
              // Opened: read again, so a record the member can no longer read is not named from an earlier answer.
              if (!memoryOpen && key) void getTomariView(c, reads).then(v => take(c, key, v))
              setMemoryOpen(o => !o)
            }}
              className="rounded-control px-1.5 py-0.5 text-link hover:bg-surface-sunken">{TOMARI_MEMORY_TITLE}</button>
          </div>
          {asked.since}
        </>),
        overlay,
        linesAfter: compactionLines(view),
        emptyHint: TOMARI_EMPTY_HINT,
        placeholder: TOMARI_PLACEHOLDER,
        beforeContinue: () => continueTomari(c, conversationId, writes),
        onCardAnswered: asked.onCardAnswered,
        onStoredChange,
        foldNotes: true,
        appLineExtra: asked.lineExtra,
      },
    }
  }, [companyId, conversationId, key, generation, face, store, memoryOpen, overlay, view, reads, take, writes, talk.request, talk.takeRequest, asked.started, asked.since, asked.onCardAnswered, asked.summary, asked.lineExtra, asked.summaryRequest, asked.takeSummaryRequest, onStoredChange, screen])

  // The chat's composer entrance: undefined until the hand-off list is read; false once the read list
  // does not hold this consultation. It is read even when とまり itself is not shown, so an old handed one stays handed.
  const handedConsultation = useCallback((sessionId: string): boolean | undefined => {
    if (!companyId || !key) return false
    if (!asked.started) return undefined
    return asked.started.ids.has(sessionId)
  }, [companyId, key, asked.started])

  // Main answered and とまり is not shown (off, or not readable now); false while the answer is awaited.
  return { destination: TOMARI_DESTINATION, pinned, refused: !!current && !conversationId, calls, asked: { panel: asked.panel, since: asked.since }, handedConsultation }
}
