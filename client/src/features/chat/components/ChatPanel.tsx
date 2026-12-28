import { useState, useEffect, useRef, useCallback, useMemo, type ReactNode } from 'react'
import { useIsNarrowerThan } from '../../../shared/hooks/useIsNarrowerThan'
import { useTranslation } from 'react-i18next'
import { useAppStore } from '../../../stores/appStore'
import { useAuthStore } from '../../../stores/authStore'
import { OpenConsultationContext } from '../consultation-context'
import { type SlashCommandItem } from './SlashCommandDropdown'
import { ChatSidebar, type PinnedStarted } from './ChatSidebar'
import type { WaitingCard } from '../consultationStatus'
import { ChatPanelChat, type ChatInputRequest, type KeptConversation } from './ChatConversation'
import { AuthSettings } from './ChatAuthSettings'
import { ChatAuthChecking, ChatSetupNeeded } from './ChatAuthGate'
import { AgentLogNotice } from './AgentLogNotice'
import { useChatServer } from '../hooks/useChatServer'
import { useChatTabs } from '../hooks/useChatTabs'
import { useChatAttentionReport } from '../hooks/useChatAttentionReport'
import { useAgentAuth } from '../hooks/useAgentAuth'
import { getArchivedChatSessionsAbout, getChatSession, getChatSessionSummaries, onRelayOffer, readSameMatter, settleRelay } from '../api'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { readRelayOffer, type RelayMark, type RelaySource } from '../../../../shared/relay'
import { OpenRelaySourceContext } from '../relay-source-context'
import { useChatWindows } from '../hooks/useChatWindows'
import { useMoveToWindow } from '../hooks/useMoveToWindow'
import { consultationStatusOf, subscribeConsultationStatuses } from '../consultationStatusStore'
import { publishChatPane, showInOtherChatPane } from '../chatPanes'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { useInView } from '../../../shared/hooks/useInView'
import { commandArea, useCommandHandler } from '../../../shared/commands/commands'
import type { CompanyFeatures } from '../../../../../shared/core/features'
import type { AiTurnCandidate } from '../../../../shared/ai-turn-steps/types'
import type { AiTurnItemsView } from '../../../../shared/ai-turns'
import { consultationAbout, taskConsultFirstMessage, taskConsultPurposeTitle, taskConsultTitle, withArchived } from '../../../../shared/task-consult'
import { agentCan } from '../../../../shared/agents/registry'
import { inlineFixMessage, type InlineFixReply } from '../../../../shared/inline-fix'
import { useSettledConsultationsClose } from '../hooks/useSettledConsultationsClose'
import { reportHeldConsultations } from '../heldConsultations'
import { useAiTurnRunner } from '../hooks/useAiTurnRunner'
import { useBehindRequests } from '../hooks/useBehindRequests'
import { automaticConsultationsFor, consultationHoldOf, forgetAutomaticConsultations, rememberAutomaticConsultation } from '../automaticConsultationsStore'
import { closesWhenRecordEnds, workConsultationStep } from '../aiTurns'
import { AiTurnNotice } from './AiTurnNotice'
import { ClaudeSignInContext } from '../claudeSignInContext'

// The chat panel: one company's conversations as tabs (all mounted, only the
// active one visible), the conversation list, and the agent settings overlay.
// Each tab is a ChatPanelChat (ChatConversation.tsx); state lives in hooks/.

interface ChatPanelProps {
  departmentPath?: string  // Working directory for AI (company root path)
  activeDepartment?: { name: string; folder: string }  // Currently selected department (undefined = company-wide)
  slashCommands?: SlashCommandItem[]
  /** This pane's id (the layout tree's leaf): what chat commands name in `pane`. */
  paneId?: string
  /**
   * 「AI の番」 waiting for the member's AI (received minutes). Given to the main window's main
   * pane only: its runner starts them automatically in hidden consultations (ai-turns.md).
   */
  aiTurnQueue?: readonly AiTurnCandidate[]
  /** Each waiting record's state and the member's 「もう一度」 / 「人に渡す」 (shown by the screens that list them). */
  onAiTurnItems?: (view: AiTurnItemsView) => void
  /** The company's 「使う機能」 (absent = all on): the runner's first messages follow it. */
  features?: CompanyFeatures
  /** The record open in the middle: its consultations on top of the list, and a new consultation's topic (the member may take it off). */
  focus?: { recordId: string; title: string } | null
  /** The member's 今日のフォルダ now (company path; today-folder.ts), sent with each request. */
  todayFolder?: () => string | null
  /** The member's own (所属) department folders now (department-skills.ts). */
  ownDepartments?: () => readonly string[]
  /**
   * The list of consultations shown from the start. The app leaves it closed (owner FB 2026-11-27: open at
   * the start, it hid the conversation in a narrow pane); preview pages that test the list open it.
   */
  listOpenAtStart?: boolean
  /**
   * The list as the frame places it (the destination frame): beside the conversation or over it, and whether it is
   * open (the frame's state: what is beside takes room from the middle). Absent = the panel's own
   * open state (`listOpenAtStart`), beside the conversation, over it in a pane under 680 px. The conversation always stays.
   */
  consultationList?: ConsultationListView
  /**
   * A conversation pinned at the top of 「AIへの相談」 (とまり's, composed by the app): always there, never closed or
   * deleted, not one of the tabs (never remembered or closed with them). Its row opens it in this pane.
   */
  pinned?: PinnedConversation | null
  /** Whether a consultation is one とまり handed on; undefined until the app has read that list. */
  handedConsultation?: (sessionId: string) => boolean | undefined
  /** The app's cards that wait for the member's press now (the app's one list, 受け箱's too): the consultation holding one is 「あなたの番」. */
  waitingCards: readonly WaitingCard[]
  /**
   * The panel fills the screen (とまり's place): the pinned conversation comes to the front as it starts to (any
   * other may then be chosen), and a conversation keeps a readable width in the middle.
   */
  full?: boolean
}

export interface PinnedConversation {
  conversationId: string
  /** Its row at the top of the list (`active`: it is the one shown; `compact`: one line, stuck while the list scrolls). */
  row: (p: { active: boolean; onOpen: () => void; compact?: boolean }) => ReactNode
  kept: KeptConversation
  /** Changes when the conversation was replaced underneath it (「全部忘れる」): its tab starts again from its store. */
  generation: number
  /** Words this conversation passed to another (「伝える」, relay.ts) are marked with this source: their bubble opens it. */
  relaySource?: RelaySource
  /**
   * Words the member pressed to send from outside the chat (とまり's box and strip): taken by the pinned conversation
   * whether shown or not, sent as from its composer (the person's own words, T4), answered when that turn ends.
   */
  request?: Extract<ChatInputRequest, { kind: 'pressedSend' | 'appSend' }> | null
  onRequestTaken?: () => void
  /** The consultations it started: their rows in the list carry its tag. Present once that list is read, empty included. */
  started?: PinnedStarted
  /** Told whether it is the one shown and in view now (とまり's Mac notification waits meanwhile, T15); false when it goes. */
  onShown?: (shown: boolean) => void
}

/** What a pinned conversation takes while it is shown; anything else is for an ordinary tab (it never starts a new chat). */
const PINNED_TAKES: ReadonlySet<ChatInputRequest['kind']> = new Set(['insertText', 'focusInput', 'revealMessage'])

export interface ConsultationListView {
  placement: 'beside' | 'over'
  open: boolean
  onOpenChange: (open: boolean) => void
}

const NO_AI_TURNS: readonly AiTurnCandidate[] = []

export function ChatPanel(props: ChatPanelProps) {
  const userId = useAuthStore(s => s.user?.id)
  const companyId = useAppStore(s => s.currentCompany?.id)
  if (!userId || !companyId) return null
  return <CompanyChatPanel key={`${userId}:${companyId}`} userId={userId} {...props} />
}

function CompanyChatPanel({ userId, departmentPath, activeDepartment, slashCommands, paneId = 'chat', aiTurnQueue = NO_AI_TURNS, onAiTurnItems, features, focus, todayFolder, ownDepartments, listOpenAtStart = false, consultationList, pinned, handedConsultation, full = false, waitingCards }: ChatPanelProps & { userId: string }) {
  const { t } = useTranslation()
  const chatServer = useChatServer()
  const currentCompany = useAppStore((s) => s.currentCompany)

  const [panelRef, narrow] = useIsNarrowerThan<HTMLDivElement>(680)
  const [ownListOpen, setOwnListOpen] = useState(listOpenAtStart)
  const sidebarOpen = consultationList ? consultationList.open : ownListOpen
  const setSidebarOpen = consultationList ? consultationList.onOpenChange : setOwnListOpen
  const compact = consultationList ? consultationList.placement === 'over' : narrow
  // 「いま見ているものの相談だけ」 (the list's switch): in memory only (stage 5 plan, decision 8: not remembered, no setting),
  // here and not in the list, so folding or moving the list keeps it. Nothing viewed any more (the record closed): it goes
  // off, so opening a record later never narrows by itself; another record keeps it on. (Adjusted during render.)
  const [onlyViewed, setOnlyViewed] = useState(false)
  if (onlyViewed && !focus?.recordId) setOnlyViewed(false)
  const [showSettings, setShowSettings] = useState(false)

  // The chat's working folder (ChatConversation: departmentPath || the company root).
  const auth = useAgentAuth(departmentPath || currentCompany?.rootPath)
  const { isReady, isChecking, authMode, codexStatus } = auth

  const { tabs, activeTabId, setActiveTabId: showTab, createNewTab: createTab, openBackgroundTab, openSession: openSessionTab, detachSession, closeTab, tabCallbacks } = useChatTabs(currentCompany?.id ?? '', paneId, t('chat.newChat'))
  // The pinned conversation is shown in place of the active tab; any tab shown or opened takes its place again.
  const [pinnedShown, setPinnedShown] = useState(full)
  const [wasFull, setWasFull] = useState(full)
  if (wasFull !== full) {
    setWasFull(full)
    if (full) setPinnedShown(true)
  }
  const showPinned = pinnedShown && !!pinned
  // The chat's Mac notification and badge: the main window's first chat pane reports (chat-attention.ts).
  useChatAttentionReport(currentCompany?.id, showPinned ? null : tabs.find(tab => tab.id === activeTabId)?.sessionId ?? null, paneId === 'chat')
  // Shown and really in view (not a frame that keeps the chat mounted out of sight, nor under the chat's settings): the
  // pinned conversation is told, through a mark drawn only then; its going tells false — also to a pinned one now gone.
  const pinnedShownTo = useRef<PinnedConversation['onShown']>(undefined)
  const pinnedViewRef = useInView<HTMLSpanElement>(inView => {
    const tell = pinned?.onShown ?? pinnedShownTo.current
    pinnedShownTo.current = pinned?.onShown
    tell?.(inView)
  })
  const setActiveTabId = useCallback((id: string) => { setPinnedShown(false); showTab(id) }, [showTab])
  // 「とまりが伝えました」 pressed in a tab: the pinned conversation the words came from comes to the front.
  const pinnedSource = pinned?.relaySource
  const openRelaySource = useMemo(() => (pinnedSource ? (mark: RelayMark) => { if (mark.from === pinnedSource) setPinnedShown(true) } : null), [pinnedSource])
  const createNewTab = useCallback(() => { setPinnedShown(false); return createTab() }, [createTab])
  const openSession = useCallback((sessionId: string, options?: { activate?: boolean }): string => {
    if (options?.activate !== false) setPinnedShown(false)
    return openSessionTab(sessionId, options)
  }, [openSessionTab])

  // 「別ウィンドウで開く」: consultations other windows show, and moving one there.
  // One that comes back (its window closed) is listed here again as an open tab.
  const companyId = currentCompany?.id ?? ''
  const returnFromWindow = useCallback((sessionId: string) => {
    void getChatSession(companyId, sessionId).then(session => { if (session) openSession(sessionId, { activate: false }) }).catch(() => {})
  }, [companyId, openSession])
  const chatWindows = useChatWindows(companyId, returnFromWindow)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const handedNow = (sessionId: string | null | undefined) => sessionId ? handedConsultation?.(sessionId) : false
  const moveToWindow = useMoveToWindow({
    company: currentCompany ? { id: currentCompany.id, name: currentCompany.name, rootPath: currentCompany.rootPath } : null,
    department: activeDepartment,
    slashCommands,
    workStories: features?.workStories === true,
    handed: handedNow,
    windows: chatWindows,
    tabOf: sessionId => {
      const tab = tabsRef.current.find(candidate => candidate.sessionId === sessionId)
      return tab && { id: tab.id, status: consultationStatusOf(tab.id) }
    },
    detach: detachSession,
    reopen: sessionId => openSession(sessionId, { activate: false }),
  })
  useCommandHandler('chat.openInWindow', ({ sessionId }) => moveToWindow(sessionId), { target: paneId })

  const workStoriesOn = features?.workStories === true
  // A consultation another window shows is brought to the front there, never opened here too.
  // True when it is shown in this pane.
  const openOrFocus = useCallback((sessionId: string): boolean => {
    if (chatWindows.has(sessionId)) { void moveToWindow(sessionId); return false }
    if (showInOtherChatPane(sessionId, paneId)) return false
    openSession(sessionId)
    return true
  }, [chatWindows, moveToWindow, openSession, paneId])
  // Which consultations this pane has open (chatPanes.ts): one is never open in two panes.
  const showHere = useLatestRef(openSession)
  // 「AIに相談する」 / ＋ while a record is open: the new consultation starts about it (its topic chip above the input, × takes
  // it off before anything is stored). Read once by the new tab; one per tab, so a pane of its own keeps its own.
  const [startTopics, setStartTopics] = useState<Readonly<Record<string, string>>>({})
  const focusRef = useLatestRef(focus)
  const startNew = useCallback(() => {
    const tabId = createNewTab()
    const recordId = focusRef.current?.recordId
    if (recordId) setStartTopics(map => ({ ...map, [tabId]: recordId }))
  }, [createNewTab, focusRef])
  // …and main, which never puts one a tab holds away (features/chat-history/auto-archive.ts).
  useEffect(() => {
    const held = tabs.flatMap(tab => tab.sessionId ? [tab.sessionId] : [])
    const unpublish = publishChatPane(paneId, held, id => showHere.current(id))
    const unreport = reportHeldConsultations(companyId, paneId, held)
    return () => { unpublish(); unreport() }
  }, [companyId, paneId, tabs, showHere])

  // chat.newConsultation / chat.insertText for this pane wait here until the active tab can take them.
  const [inputRequest, setWaitingRequest] = useState<ChatInputRequest | null>(null)
  // A 「AI に直してもらう」 still waiting for the tab is answered when another request takes its place.
  const inputRequestRef = useLatestRef(inputRequest)
  const setInputRequest = useCallback((next: ChatInputRequest | null) => {
    // A new consultation, a fix or a request the pinned one does not take goes to the tabs: they come to the front.
    if (next && !PINNED_TAKES.has(next.kind)) setPinnedShown(false)
    const waiting = inputRequestRef.current
    if (next && waiting?.kind === 'inlineFix') waiting.answer({ ok: false, reason: 'busy' })
    inputRequestRef.current = next
    setWaitingRequest(next)
  }, [inputRequestRef])
  // A person step's procedure is the app's instruction to the AI: sent, shown only as a chip (app-instruction.ts).
  useCommandHandler('chat.newConsultation', ({ message, title, minutesId, pluginStep, skill }) => setInputRequest({
    kind: 'newConsultation', message, title, minutesId, pluginStep, ...(skill ? { skill } : {}),
    ...(pluginStep && message ? { instruction: { kind: 'step', recordId: pluginStep.recordId, title: title ?? '' } } : {}),
  }), { target: paneId })
  useCommandHandler('chat.insertText', ({ text }) => setInputRequest({ kind: 'insertText', text }), { target: paneId })
  // 「AI に直してもらう」 (files-and-editor.md "Asking the AI to fix a passage"): into the shown tab's consultation; the
  // promise is the answer (the AI's reply when that turn ends). A request still waiting for the tab is answered busy first.
  useCommandHandler('chat.askToFix', ({ ask, file, passage, before, after, comment }) => new Promise<InlineFixReply>(answer => {
    setInputRequest({ kind: 'inlineFix', message: inlineFixMessage({ ask, file, passage, before, after, ...(comment ? { comment } : {}) }), answer })
  }), { target: paneId })
  // 「この作業をする」 (jobs.md, owner memo 「4b-4 挟む部分」 E5): remembered like an automatic run's consultation (ending the
  // やること closes it too), and closed by itself once its work is done while not in front — the rules of `closesWhenRunEnds`
  // (a review, an approval, a failure, the member's words, another conversation in the tab or the tab in front keep it open).
  // Watched outside React (no effect); stops with the tab.
  const closeWhenWorkDone = (recordId: string, tabId: string, conversationId: string, messageId: string) => {
    if (!companyId) return
    rememberAutomaticConsultation(companyId, userId, conversationId, recordId, messageId)
    let sawWorking = false
    const stop = subscribeConsultationStatuses(() => {
      const status = consultationStatusOf(tabId)
      if (!tabsRef.current.some(tab => tab.id === tabId)) { stop(); return }
      if (status?.state === 'working') sawWorking = true
      const step = workConsultationStep(status, consultationHoldOf(tabId), { sessionId: conversationId, messageId }, sawWorking)
      if (step === 'wait') return
      stop()
      if (step === 'close') {
        closeTab(tabId)
        forgetAutomaticConsultations(companyId, userId, [conversationId])
      }
    })
  }
  // The consultation of a record's 件 (memo 62): the record's own first, else one about a record of its origin lineage.
  // The record's own one opens at once: the lineage is read (through the server) only when it has none.
  // Consultations put away count as well (archive memo P2): live and archived together, then today's order. When the
  // archive cannot be read now this throws: nothing new is started (it could be a second consultation about the 件).
  const matterOf = async (recordId: string) => {
    if (!companyId) return { existing: null, summaries: [] }
    const live = await getChatSessionSummaries(companyId).catch(() => [])
    let summaries = withArchived(live, await getArchivedChatSessionsAbout(companyId, [recordId]))
    const own = consultationAbout(summaries, recordId)
    if (own) return { existing: own, summaries }
    const sameMatter = await readSameMatter(companyId, recordId)
    if (sameMatter.length) summaries = withArchived(summaries, await getArchivedChatSessionsAbout(companyId, sameMatter.slice(0, 50)))
    return { existing: consultationAbout(summaries, recordId, sameMatter), summaries }
  }
  const consultationOfMatter = async (recordId: string) => (await matterOf(recordId)).existing
  const openAboutChain = useRef<Promise<void>>(Promise.resolve())
  const startTopicsRef = useLatestRef(startTopics)
  // 「相談する」 on a record: the member's most recent consultation about it, else a new one with it as the main topic.
  useCommandHandler('chat.consultAbout', async ({ recordId, title, fresh, purpose, madeAt, detail }) => {
    // A purpose (［催促の下書きを作る］, 「この作業をする」) always starts its own consultation.
    let existing: string | null = null
    try { existing = fresh || purpose ? null : await consultationOfMatter(recordId) } catch (error) {
      window.alert(error instanceof Error ? error.message : '過去の相談をいまは調べられません。')
      return false
    }
    if (existing) { openOrFocus(existing); return }
    setInputRequest({
      kind: 'newConsultation', title: purpose ? taskConsultPurposeTitle(title, purpose) : taskConsultTitle(title), topicRecordId: recordId,
      message: taskConsultFirstMessage({ id: recordId, title, ...(madeAt ? { madeAt } : {}), ...(detail && purpose === 'work' ? { detail } : {}) }, agentCan(authMode, 'recordsMcp'), purpose),
      instruction: { kind: 'task', recordId, title },
      ...(purpose === 'work' ? { onSent: ({ tabId, conversationId, messageId }: { tabId: string; conversationId: string; messageId: string }) => closeWhenWorkDone(recordId, tabId, conversationId, messageId) } : {}),
    })
    // Handed to the pane (a caller that recorded a press before asking, 「会議のあと」, takes it back when this is not true).
    return true
  }, { target: paneId })
  // ［この件を相談する］: the consultation linked to the record, else a new one about it (its topic chip by the input, linked
  // when the first message is sent); the input is focused and nothing is sent — the member writes first (decision 8).
  useCommandHandler('chat.openAbout', ({ recordId, quote }) => {
    // One press at a time per pane: a second press while the first still looks would otherwise open a second new one.
    const run = openAboutChain.current.then(async () => {
      let matter: Awaited<ReturnType<typeof matterOf>>
      try { matter = await matterOf(recordId) } catch (error) {
        window.alert(error instanceof Error ? error.message : '過去の相談をいまは調べられません。')
        return
      }
      const { existing, summaries } = matter
      if (existing) {
        if (!openOrFocus(existing)) return
      } else {
        // The new one this pane opened for the same record, while the member has not sent anything in it: that one again.
        const stored = (id: string | null | undefined) => (id ? summaries.find(x => x.id === id) : undefined)
        const unsent = (id: string | null | undefined) => { const st = stored(id); return !st || (!st.topicRecordId && st.sent === false) }
        const waiting = tabsRef.current.find(tab => startTopicsRef.current[tab.id] === recordId && unsent(tab.sessionId))
        if (waiting) setActiveTabId(waiting.id)
        else {
          const tabId = createNewTab()
          setStartTopics(map => ({ ...map, [tabId]: recordId }))
        }
      }
      setInputRequest(quote ? { kind: 'insertQuote', quote } : { kind: 'focusInput' })
    })
    openAboutChain.current = run.catch(() => {})
    return run
  }, { target: paneId })
  // The pinned conversation opens in its own place (it is never a tab).
  // With a message (a card 「頼んだこと」 opened), the pinned conversation brings it into view: in front already, it still moves.
  useCommandHandler('chat.openConsultation', ({ sessionId, messageId }) => {
    if (pinned && sessionId === pinned.conversationId) {
      setPinnedShown(true)
      if (messageId) setInputRequest({ kind: 'revealMessage', messageId })
      return
    }
    openOrFocus(sessionId)
  }, { target: paneId })
  const consumeInputRequest = useCallback(() => setInputRequest(null), [setInputRequest])
  // The member ended a record: its automatic consultations close, unless they hold anything of the member's.
  useCommandHandler('chat.closeRecordConsultations', ({ recordId }) => {
    const automatic = automaticConsultationsFor(companyId, userId, recordId)
    // Matched by conversation (a tab that started another one in its place is not it); the pane keeps
    // one tab (closeTab never closes the last), so at most all but one go.
    const closed = tabsRef.current.filter(tab => automatic.some(a => a.sessionId === tab.sessionId && closesWhenRecordEnds(consultationHoldOf(tab.id), a)))
      .slice(0, Math.max(0, tabsRef.current.length - 1))
    for (const tab of closed) closeTab(tab.id)
    forgetAutomaticConsultations(companyId, userId, closed.map(tab => tab.sessionId!))
  }, { target: paneId })

  // Tabs behind the shown one, one request each: 「AI の番」's runs, the consultations main starts there (the main pane
  // only) and 「伝える」's words for a consultation opened for them.
  const behind = useBehindRequests({ companyId, takesStarts: paneId === 'chat', openBackgroundTab, closeTab })
  // 「伝える」 (shared/relay.ts) for a consultation no tab or window shows: the main pane opens it behind the shown one and
  // hands the tab the words (one shown here, in a window or in another pane listens itself). Without the person's press
  // a consultation that is not open is not opened for it (design §6-3): 「伝えられませんでした」.
  useIpcEvent(onRelayOffer, value => {
    const offer = readRelayOffer(value)
    if (!offer || paneId !== 'chat') return
    // Another company on screen now: not delivered (「伝えられませんでした」), never left waiting without an end.
    if (offer.companyId !== companyId) { void settleRelay(offer.relayId, offer.companyId, offer.sessionId, 'failed'); return }
    if (chatWindows.has(offer.sessionId) || showInOtherChatPane(offer.sessionId, paneId)) return
    if (tabsRef.current.some(tab => tab.sessionId === offer.sessionId)) return
    if (!offer.reopen) { void settleRelay(offer.relayId, offer.companyId, offer.sessionId, 'failed'); return }
    const tabId = openSession(offer.sessionId, { activate: false })
    behind.deliver(tabId, { kind: 'relay', offer })
  })

  // 「AI の番」: a hidden consultation (a tab behind the shown one) per record, one at a time.
  const aiTurns = useAiTurnRunner({
    companyId: currentCompany?.id ?? '',
    companyRoot: currentCompany?.rootPath,
    userId,
    queue: aiTurnQueue,
    authMode,
    agentReady: isReady,
    loginRejected: auth.claudeStatus?.signIn?.state === 'rejected',
    openBackgroundTab,
    closeTab,
    deliver: behind.deliver,
    onItems: onAiTurnItems,
    features,
  })
  // The consultations the app started about a record move to 「終わったもの」 once that record is settled (FB #54).
  useSettledConsultationsClose({ companyId: currentCompany?.id ?? '', userId, tabs, closeTab, heldTabId: aiTurns.heldTabId })
  const aiTurnNotice = aiTurns.notice && <AiTurnNotice text={aiTurns.notice} canResume={aiTurns.canResume} onResume={aiTurns.resume} sitePress={aiTurns.sitePress} />

  const openSettings = useCallback(() => setShowSettings(true), [])
  const openInWindow = useCallback((sessionId: string) => { void moveToWindow(sessionId) }, [moveToWindow])
  const toggleSidebar = useCallback(() => setSidebarOpen(!sidebarOpen), [setSidebarOpen, sidebarOpen])
  // The layout passes a new object on every render; only its value matters.
  const departmentName = activeDepartment?.name
  const departmentFolder = activeDepartment?.folder
  // The sign-in for a conversation whose turn Anthropic refused for its login (ClaudeLoginRejectedCard): one recheck
  // whose identity stays, so the card asks once on arrival.
  const latestAuth = useLatestRef(auth)
  const recheckAuth = useCallback(() => latestAuth.current.recheck(), [latestAuth])
  const claudeSignIn = useMemo(() => ({ status: auth.claudeStatus, root: auth.root, recheck: recheckAuth }), [auth.claudeStatus, auth.root, recheckAuth])
  const stableDepartment = useMemo(
    () => departmentName === undefined && departmentFolder === undefined ? undefined : { name: departmentName ?? '', folder: departmentFolder ?? '' },
    [departmentName, departmentFolder],
  )

  if (isChecking || !chatServer) return <ChatAuthChecking />

  // The agent settings, over the conversations or over the setup screen.
  const settingsOverlay = showSettings && (
    <div role="dialog" aria-label="相談の設定" className="absolute inset-0 z-10">
      <AuthSettings
        authMode={authMode}
        claudeCodeAvailable={auth.claudeCodeAvailable}
        claudeCodeError={auth.claudeCodeError}
        claudeStatus={auth.claudeStatus}
        claudeRoot={auth.root}
        onRecheck={auth.recheck}
        onClose={() => {
          setShowSettings(false)
          auth.recheck()
        }}
      />
    </div>
  )

  if (!isReady) {
    return (
      <div className="h-full relative flex flex-col">
        {aiTurnNotice}
        <div className={showSettings ? 'min-h-0 flex-1 invisible' : 'min-h-0 flex-1'}>
          <ChatSetupNeeded claudeSetupShown={auth.claudeSetupShown} claudeStatus={auth.claudeStatus} claudeRoot={auth.root} onRecheck={auth.recheck} claudeCodeAvailable={auth.claudeCodeAvailable} claudeCodeError={auth.claudeCodeError} onOpenSettings={openSettings} />
        </div>
        {settingsOverlay}
      </div>
    )
  }

  return (
    <ClaudeSignInContext.Provider value={claudeSignIn}>
    <OpenRelaySourceContext.Provider value={openRelaySource}>
    <OpenConsultationContext.Provider value={id => {
      if (!currentCompany) return
      void getChatSession(currentCompany.id, id).then(session => {
        if (session) openOrFocus(id)
        else window.alert("この相談は削除されたか、参照できません。")
      }).catch(() => window.alert("相談を開けませんでした。"))
    }}>
    <div ref={panelRef} className={`h-full relative flex min-w-0 ${full ? 'bg-surface' : ''}`} {...commandArea('chat', paneId)}>
      {sidebarOpen && <>
        {compact && <button aria-label="AIへの相談の一覧を閉じる" className="absolute inset-0 bg-black/20 z-20" onClick={() => setSidebarOpen(false)} />}
        <div className={compact ? 'absolute inset-y-0 left-0 z-30 shadow-xl' : 'shrink-0'} data-consultation-list={compact ? 'over' : 'beside'}>
          <ChatSidebar companyId={currentCompany!.id} tabs={tabs} activeTabId={showPinned ? '' : activeTabId} focus={focus}
            onlyViewed={onlyViewed} onOnlyViewedChange={setOnlyViewed}
            windows={chatWindows} onOpenInWindow={id => void moveToWindow(id)}
            onSelectTab={id => { setActiveTabId(id); if (compact) setSidebarOpen(false) }}
            onOpenSession={id => { openOrFocus(id); if (compact) setSidebarOpen(false) }}
            onCloseTab={closeTab} onNew={() => { startNew(); if (compact) setSidebarOpen(false) }}
            onHide={() => setSidebarOpen(false)}
            top={pinned ? stuck => pinned.row({ active: showPinned, compact: stuck, onOpen: () => { setPinnedShown(true); if (compact) setSidebarOpen(false) } }) : undefined}
            started={pinned?.started} />
        </div>
      </>}

      {/* Chat instances (all mounted, only active visible) */}
      <div className={`flex-1 min-h-0 min-w-0 flex flex-col ${full ? 'mx-auto max-w-4xl' : ''}`}>
      {aiTurnNotice}
      <div className="flex-1 min-h-0 min-w-0 relative">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            // Hidden tabs stay mounted (streams, drafts, questions keep running)
            // but skip style, layout and paint entirely.
            className={`absolute inset-0 ${tab.id === activeTabId && !showPinned ? '' : 'invisible pointer-events-none [content-visibility:hidden]'}`}
          >
            <div className={showSettings && tab.id === activeTabId ? 'h-full invisible' : 'h-full'}>
              <ChatPanelChat
                tabId={tab.id}
                isShown={tab.id === activeTabId && !showPinned}
                paneId={paneId}
                departmentPath={departmentPath}
                activeDepartment={stableDepartment}
                todayFolder={todayFolder}
                ownDepartments={ownDepartments}
                waitingCards={waitingCards}
                chatServer={chatServer}
                authMode={authMode}
                codexStatus={codexStatus}
                slashCommands={slashCommands}
                onShowSettings={openSettings}
                onTitleChange={tabCallbacks(tab.id).title}
                onNewTab={startNew}
                initialTopicRecordId={startTopics[tab.id]}
                onToggleSidebar={toggleSidebar}
                sidebarOpen={sidebarOpen}
                initialSessionId={tab.sessionId}
                workStories={workStoriesOn}
                workStoryComposer={handedNow(tab.sessionId) === false}
                onSessionIdChange={tabCallbacks(tab.id).sessionId}
                onLeftBlank={tabCallbacks(tab.id).close}
                inputRequest={behind.requestFor(tab.id) ?? (tab.id === activeTabId && !showPinned ? inputRequest : null)}
                onInputRequestConsumed={behind.requestFor(tab.id) ? behind.consumedFor(tab.id) : consumeInputRequest}
                onOpenInWindow={openInWindow}
              />
            </div>
          </div>
        ))}
        {/* The pinned conversation: mounted while it exists (its turn goes on behind a tab), its own store and look. */}
        {pinned && (
          <div key={`${pinned.conversationId}:${pinned.generation}`} data-pinned-conversation
            className={`absolute inset-0 ${showPinned ? '' : 'invisible pointer-events-none [content-visibility:hidden]'}`}>
            {showPinned && !showSettings && <span ref={pinnedViewRef} aria-hidden className="pointer-events-none absolute left-0 top-0 h-px w-px" />}
            <div className={showSettings && showPinned ? 'h-full invisible' : 'h-full'}>
              <ChatPanelChat
                tabId={`pinned:${pinned.conversationId}`}
                isShown={showPinned}
                paneId={paneId}
                departmentPath={departmentPath}
                activeDepartment={stableDepartment}
                todayFolder={todayFolder}
                ownDepartments={ownDepartments}
                waitingCards={waitingCards}
                chatServer={chatServer}
                authMode={authMode}
                codexStatus={codexStatus}
                slashCommands={slashCommands}
                onShowSettings={openSettings}
                onNewTab={startNew}
                onToggleSidebar={toggleSidebar}
                sidebarOpen={sidebarOpen}
                initialSessionId={pinned.conversationId}
                workStories={workStoriesOn}
                workStoryComposer
                inputRequest={pinned.request ?? (showPinned && inputRequest && PINNED_TAKES.has(inputRequest.kind) ? inputRequest : null)}
                onInputRequestConsumed={pinned.request ? pinned.onRequestTaken : consumeInputRequest}
                kept={pinned.kept}
              />
            </div>
          </div>
        )}
      </div>
      </div>

      {settingsOverlay}
      {/* Once per account on this PC: the AI action log goes to the administrators. */}
      {!showSettings && <AgentLogNotice userId={userId} />}
    </div>
    </OpenConsultationContext.Provider>
    </OpenRelaySourceContext.Provider>
    </ClaudeSignInContext.Provider>
  )
}
