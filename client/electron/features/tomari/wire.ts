// とまり, put together: its settings, its gate, its file and its one conversation, and what stands on them (「頼んだこと」, 「伝える」,
// the hand-offs, what they made, the review's fixes, its Mac notification). main.ts hands in the shell's parts and the other
// features' — this folder imports none of them — and gets back what the chat and the windows ask とまり.
import path from 'node:path'
import type { ConfigStore } from '../../services/config-store'
import type { ApiKeyStore } from '../../services/api-key-store'
import type { ClaudeCli } from '../../services/claude-cli'
import type { ShellEnvironment } from '../../services/shell-env'
import type { Session } from '../../services/session'
import type { OnSignOut } from '../../services/sign-out'
import type { AllowedRoots } from '../../allowed-roots'
import type { ChatTurns } from '../../chat-turns'
import type { PrivateMarks } from '../../private-marks-store'
import type { RecordToolProvider } from '../../records/tools'
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { AppLifecycle, WindowPort } from '../ports'
import type { wireChatHistory } from '../chat-history/wire'
import type { HiddenStarts } from '../chat/hidden-starts'
import type { MadeFiles } from '../chat/made-files'
import type { OwnWordsMarks } from '../chat/own-words'
import type { PrivateFolderGuards } from '../private-folders/guards'
import type { createRecordViewsApi } from '../record-views/ipc'
import type { RelayMouth, RelayTargets } from '../relay/mouth'
import type { ChatWindowStatus } from '../../../shared/chat-windows'
import { AGENTS } from '../../../shared/agents/registry'
import { topicRecordTitle } from '../../../shared/consultation-topics'
import { tomariAgentRefusal } from '../../../shared/tomari-tools'
import { readValidMemo } from '../../consultations/service'
import { createPrivateMarkBook } from '../../private-mark'
import { notDownloadedFolders } from '../../sync/not-downloaded'
import { readPrivateScopesCache } from '../../sync/private-folders'
import { tomariConsultationUse } from './archive-use'
import { createTomariAsked } from './asked'
import { registerTomariAskedIpc } from './asked-ipc'
import { tomariConsultationsProvider } from './consultations-tool'
import { registerTomariConversationIpc } from './conversation-ipc'
import { createTomariDesktop, createTomariOnScreen, fileTomariNotifiedStore } from './desktop'
import { companyRoleFromServer, createTomariGate } from './gate'
import { createTomariHandedCards } from './handed-cards'
import { lastAnswerOf } from './handed-results-tool'
import { createTomariHandoffs, type TomariHandoffs } from './handoff'
import { registerTomariHandoffIpc } from './handoff-ipc'
import { registerTomariIpc } from './ipc'
import { createTomariMade } from './made'
import { createTomariMemos } from './memo'
import { createTomariRelay } from './relay'
import { createTomariReview } from './review'
import { registerTomariReviewIpc } from './review-ipc'
import { createTomariSession, tomariConversationId } from './session'
import { createTomariSettings } from './settings'
import { createTomariStore, type TomariMemberStore } from './store'
import { tomariRequestsProvider } from './tools'
import { tomariTurnNarrowing } from './turn'
import { tomariWorkStoryLineProvider } from './work-story-line-tool'

export interface TomariWiring<E> {
  serverUrl: () => string
  session: Pick<Session, 'cookies' | 'userId'>
  userDataDir: () => string
  config: ConfigStore
  apiKey: Pick<ApiKeyStore, 'read'>
  claudeCli: Pick<ClaudeCli, 'path' | 'isInstalled'>
  shellEnv: Pick<ShellEnvironment, 'env'>
  /** The AI may run one-shot jobs now (an administrator's stop: no memo is made). */
  aiAllowed: () => boolean
  lifecycle: AppLifecycle
  onSignOut: OnSignOut
  window: WindowPort
  mainWindow: { isWindow(senderId: number): boolean; isFocused(): boolean }
  /** The event comes from a window showing this consultation (null: from the main window). */
  showsConsultation: (event: E, companyId: string, sessionId: string | null) => boolean
  /** A Mac notification whose click opens the company's 受け箱. */
  notify: (title: string, body: string, companyId: string) => void
  openPath: (path: string) => Promise<string>
  /** A made file in Google Drive, in the member's browser; false: no address for it. */
  openCloud: (fileId: string) => Promise<boolean>
  paths: Pick<AllowedRoots, 'rootOf'>
  chatHistory: Pick<ReturnType<typeof wireChatHistory>, 'history' | 'handoffStore'>
  /** The chat's running turns, once its server started. */
  turns: () => Pick<ChatTurns, 'abort' | 'isBusy'> | null
  mouth: RelayMouth
  targets: RelayTargets
  /** Consultations started behind the shown one. */
  starts: HiddenStarts
  redeem: OwnWordsMarks['redeem']
  privateMarks: PrivateMarks
  /** The guards that know which private folders the member reads now, once made. */
  privateReads: () => Pick<PrivateFolderGuards, 'readableFresh'> | null
  makerOf: MadeFiles['makerOf']
  recordTopics: ReturnType<typeof createRecordViewsApi>['topics']
  insightsTool: (companyId: string) => RecordToolProvider
  calendarTool: (companyId: string) => RecordToolProvider
  /** Whether the company turned 「仕事の説明」 on, read from the turn the record tools are made for. */
  workStoriesOn: (turn: { features: { workStories: boolean } } | undefined) => boolean
}

export function wireTomari<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, {
  serverUrl, session, userDataDir, config, apiKey, claudeCli, shellEnv, aiAllowed, lifecycle, onSignOut, window, mainWindow, showsConsultation, notify, openPath, openCloud,
  paths, chatHistory, turns, mouth, targets, starts, redeem, privateMarks, privateReads, makerOf, recordTopics, insightsTool, calendarTool, workStoriesOn,
}: TomariWiring<E>) {
  // Live or put away, without reading an archived body when the archive's index is read (many requests list titles).
  const consultationTitle = (companyId: string, sessionId: string) => chatHistory.history.titleOf(companyId, sessionId)
  // とまり's settings on this PC, per account (T14); T10's session reads `tomariSettings` for its turns.
  const tomariSettings = createTomariSettings({ config, userId: session.userId })
  // とまり (features/tomari): its own file per account × company on this PC (T2), and its one conversation in the chat (T10).
  // Who sees とまり (owner decision 2026-11-30: every member of the company, with their own 「とまりを使う」 on — 「気づき」
  // is not asked): the one gate every とまり part asks (tomari:shown).
  const tomariGate = createTomariGate({
    role: companyId => companyRoleFromServer(serverUrl(), session.cookies(), companyId),
    tomariOn: () => tomariSettings.enabled(),
    // The role is kept a minute per member × company; sign-in and sign-out forget it (below, registerAuthIpc).
    userId: session.userId,
  })
  onSignOut.forget(() => tomariGate.forget())
  // Set once とまり's Mac notification exists (below): a state change may be one (T15).
  let tomariTurnMayNotify: (companyId: string) => void = () => {}
  const tomariStore = createTomariStore({
    dir: () => path.join(userDataDir(), 'tomari'), userId: session.userId, session: session.cookies,
    // A request, a relay or the memo changed: the screen reads 「頼んだこと」 again (T12), and a request that became
    // 「あなたの番です」 may be one Mac notification (T15).
    stateChanged: companyId => {
      window.send('tomari:changed', { companyId })
      tomariTurnMayNotify(companyId)
    },
  })
  // The company whose とまり conversation the main window's chat shows (tomari:onScreen), for the member who said so; a page
  // that went or a closed window forgets it.
  const tomariOnScreen = createTomariOnScreen({ userId: session.userId, focused: mainWindow.isFocused })
  // とまり's Mac notification (T15, features/tomari/desktop.ts): when a 「頼んだこと」 became 「あなたの番です」, no title, ≤ 3 a
  // company day, 9:00–18:00 of a business day, never while とまり is in front of the member; a click opens 受け箱.
  const tomariDesktop = createTomariDesktop({
    userId: session.userId,
    shown: companyId => tomariGate.shown(companyId),
    requests: companyId => tomariStore.read(companyId)?.state.requests ?? null,
    onScreen: companyId => tomariOnScreen.is(companyId),
    notify,
    store: fileTomariNotifiedStore(path.join(userDataDir(), 'tomari-notified.json')),
  })
  tomariTurnMayNotify = companyId => { void tomariDesktop.changed(companyId) }
  /** The hand-offs' 「全部終わった」 lines (set once the queue below is made; 「頼んだこと」 is read only after start-up). */
  let tomariGroupsDue: ((handle: TomariMemberStore) => void) | null = null
  /** A press on a group's finishing (stage 2a; set once the queue below is made). */
  let tomariPressFinish: TomariHandoffs['pressFinish'] | null = null
  const tomariConversationOf = (companyId: string) => { const userId = session.userId(); return userId ? tomariConversationId(userId, companyId) : null }
  // 「とまりのメモ」 at fixed times: the member's agent as a tool-less one-shot; record titles read with the session never stay.
  const tomariMemos = createTomariMemos({
    settings: () => ({ authMode: config.authMode(), apiKey: apiKey.read() }),
    claudeInstalled: claudeCli.isInstalled, getCli: claudeCli.path, getEnv: shellEnv.env,
    cwd: () => path.join(userDataDir(), 'tomari-memo-work'),
    aiAllowed,
    titles: async (companyId, ids) => {
      const answer = await recordTopics(companyId, ids)
      return answer.success ? Object.fromEntries(Object.entries(answer.topics).map(([id, topic]) => [id, topicRecordTitle(topic)])) : null
    },
    changed: companyId => window.send('tomari:changed', { companyId }),
  })
  // 「頼んだこと」 above the inbox (T12): from とまり's file where the gate shows とまり; its settle cards' count; 「閉じた時刻」 (④).
  const tomariAsked = createTomariAsked({
    store: tomariStore, shown: companyId => tomariGate.shown(companyId), conversationIdOf: tomariConversationOf, consultationTitle,
    makeMemo: (handle, reason) => { void tomariMemos.make(handle, reason) },
    // A group's 「全部終わった」 line the app could not put in before it stopped goes in when とまり is read again.
    groupsDue: handle => { tomariGroupsDue?.(handle) },
    pressFinish: (handle, groupId, action, seen) => tomariPressFinish?.(handle, groupId, action, seen) ?? { ok: false, reason: 'refused' },
  })
  lifecycle.beforeQuit(() => tomariAsked.closing())
  const tomariSession = createTomariSession({
    store: tomariStore,
    userId: session.userId,
    // The one gate (a member of the company with 「とまりを使う」 on), and only on an agent that can run it with とまり's tools alone (T5).
    // Its `answer` tells a role not read now (the screen asks again) from a definite no.
    shown: companyId => tomariGate.answer(companyId),
    agentRefusal: () => tomariAgentRefusal(AGENTS[config.authMode()].capabilities),
    // 「とまりが覚え直すまでの長さ」 (T14) goes to T3 for とまり's turns only.
    compaction: agent => tomariSettings.forTurn(agent),
    changed: companyId => window.send('tomari:changed', { companyId }),
    saved: (handle, messages) => tomariAsked.conversationSaved(handle, messages),
    // 「渡した仕事の今」 (stage 1): a handed consultation's title and what it asks, from this PC's history.
    consultation: (companyId, sessionId) => chatHistory.history.get(companyId, sessionId),
  })
  // 「とまりを使う」 off closes とまり's conversation in main too (no turn, read or save from a screen still holding its id).
  registerTomariIpc(ipc, tomariSettings, { switchedOff: () => tomariSession.closeAll() })
  registerTomariConversationIpc(ipc, {
    session: tomariSession, gate: tomariGate, isMainWindow: mainWindow.isWindow,
    onScreen: companyId => tomariOnScreen.set(companyId),
  })
  // とまり's 「伝える」 (T6): the mouth with とまり's file; its card's presses only from とまり's conversation while the gate shows it.
  const tomariRelay = createTomariRelay({
    mouth, store: tomariStore, shown: companyId => tomariGate.shown(companyId), consultationTitle,
    isTomari: (conversationId, companyId) => {
      const userId = session.userId()
      return !!userId && tomariSession.isTomari(conversationId) && tomariConversationId(userId, companyId) === conversationId
    },
    changed: (companyId, relayId) => window.send('relay:changed', { companyId, relayId }),
    tomariConversation: tomariConversationOf,
  })
  // What handed consultations made (stage 2b): recorded by the app when it happens (the chat's new files, the Drive tool's
  // puts), checked again (company folder, links, left out, private folders read now) whenever shown or opened.
  const tomariMade = createTomariMade({
    store: tomariStore, shown: companyId => tomariGate.shown(companyId),
    // The private folders the member reads now: the server's answer got now, never an earlier one (until those guards are
    // made: not known).
    readableNow: async companyId => privateReads()?.readableFresh(companyId, 3_000),
    notDownloaded: root => notDownloadedFolders(root),
    // A registered company folder, and this company's own checkout (its private scopes' record names the company; a
    // working folder without one has no private folders): never another company's folder with this company's records.
    companyRoot: (companyId, root) => {
      const r = paths.rootOf(root)
      if (r === null || r !== path.resolve(root)) return null
      const scopes = readPrivateScopesCache(r)
      return !scopes || scopes.companyId === companyId ? r : null
    },
    openPath,
    openCloud,
  })
  registerTomariAskedIpc(ipc, {
    asked: tomariAsked, relay: tomariRelay, redeem, isMainWindow: mainWindow.isWindow,
    made: tomariMade, conversationIdOf: tomariConversationOf, shown: companyId => tomariGate.shown(companyId),
    // The cards handed consultations show (stage 2c): read from their history each time; mirrorable kinds drawn in とまり's list.
    handedCards: createTomariHandedCards({ store: tomariStore, shown: companyId => tomariGate.shown(companyId), consultation: (c, id) => chatHistory.history.get(c, id) }),
  })
  // とまり's group of a finishing keeps whether a member consultation read a private folder: this run's memory, the mark
  // kept on this PC (an earlier run's too) and とまり's own finishing, asked in one place (private-mark.ts).
  const tomariPrivateMarks = createPrivateMarkBook({
    kept: privateMarks,
    finishing: (_companyId, conversationId) => tomariStore.finishingAnywhere(conversationId)?.readPrivate ?? false,
  })
  const tomariHandoffs = createTomariHandoffs({
    store: tomariStore,
    starts,
    handedTo: (companyId, conversationId) => {
      const userId = session.userId()
      if (!userId) throw new Error('nobody signed in')
      privateMarks.addSource(companyId, conversationId, tomariConversationId(userId, companyId))
    },
    changed: companyId => window.send('tomari:changed', { companyId }),
    finished: handle => { void tomariMemos.make(handle, 'handoffFinished') },
    every: (ms, fn) => { const timer = setInterval(fn, ms); timer.unref?.(); return () => clearInterval(timer) },
    // A start given up on whose AI began late is stopped the way the chat's stop does (never an ad-hoc kill).
    stopWork: (_companyId, conversationId) => turns()?.abort(info => info.appSessionId === conversationId, 'handoff-given-up') ?? 0,
    // A turn of とまり may still add to its group: no 「全部終わった」 line while one is prepared or runs.
    busy: handle => turns()?.isBusy(tomariConversationId(handle.userId, handle.companyId)) ?? false,
    // A group's finishing (stage 2a): its materials read now from this PC's history (title, last answer), whether one read a
    // private folder in this run (I16c), and whether the member's agent can be held to a folder without a shell (D-N5).
    material: (companyId, sessionId) => {
      const consultation = chatHistory.history.get(companyId, sessionId)
      return consultation ? { title: consultation.title ?? null, answer: lastAnswerOf(consultation)?.text ?? null } : null
    },
    readPrivate: (companyId, conversationId) => tomariPrivateMarks.saysRead(companyId, conversationId),
    enforceable: () => AGENTS[config.authMode()].capabilities.dropsOwnTools,
  })
  tomariGroupsDue = handle => { tomariHandoffs.groupsDue(handle) }
  tomariPressFinish = (handle, groupId, action, seen) => tomariHandoffs.pressFinish(handle, groupId, action, seen)
  registerTomariHandoffIpc(ipc, { handoffs: tomariHandoffs, store: tomariStore, shown: companyId => tomariGate.shown(companyId), fromMainWindow: (event, companyId) => showsConsultation(event, companyId, null) })
  // ③ After ［レビュー完了］ (T13): 「AI に直してもらう」 to the consultation that made the document (this run's `madeFiles`)
  // through the relay mouth, else to a new one (T7); only where とまり is shown, only with the press's mark.
  const tomariReview = createTomariReview({
    store: tomariStore, mouth, targets, handoffs: tomariHandoffs,
    shown: companyId => tomariGate.shown(companyId), tomariConversation: tomariConversationOf,
    makerOf, consultationTitle,
    changed: companyId => window.send('tomari:changed', { companyId }),
  })
  registerTomariReviewIpc(ipc, { review: tomariReview, redeem, isMainWindow: mainWindow.isWindow })
  // 「仕事の説明にしませんか」: the feature switch is main's answer; the once-a-day note is とまり's own file.
  const workStoryLine = tomariWorkStoryLineProvider({ store: tomariStore, workStoriesOn })
  // とまり's turn in the chat (T5's narrowing): its tools, its reads (気づき, 「頼んだこと」), 「伝える」 and its session (T10);
  // and the consultations it handed work to (T8).
  const tomariNarrowing = tomariTurnNarrowing({
    isTomari: tomariSession.isTomari,
    // T8 (D7): a consultation とまり handed work to asks another person only through the 「頼む案」 card.
    isHanded: conversationId => tomariStore.startedByTomariAnywhere(conversationId),
    // Stage 2a (D-N5): a finishing started without a press is held to its folder, with no shell.
    isHeldFinishing: conversationId => tomariStore.finishingAnywhere(conversationId)?.enforced ?? false,
    reads: companyId => [
      insightsTool(companyId),
      tomariRequestsProvider({ store: tomariStore, consultationTitle })(companyId),
      // 「あの件どうなった？」 (memo 62): the 件's consultation, found on demand (とまり follows only what it handed on).
      // Consultations put away count (archive memo P2): live and archived together, then today's order.
      tomariConsultationsProvider({ summaries: c => chatHistory.history.summariesWithArchived(c), summariesReady: c => chatHistory.history.archiveReady(c) })(companyId),
      // U3 (N10): the member's own calendar, ≤ 14 days, with the session; never `/me/calendar/today`.
      calendarTool(companyId),
    ],
    relay: { relay: tomariRelay, store: tomariStore, consultationTitle },
    handoff: { store: tomariStore, handoffs: tomariHandoffs, shown: c => tomariGate.shown(c), summaries: c => chatHistory.history.summariesWithArchived(c), summariesReady: c => chatHistory.history.archiveReady(c) },
    // Stage 0-C (D-O7): the results of the consultations とまり handed on, by id, in a budget apart from search_consultations'.
    handedResults: {
      store: tomariStore, consultation: (c, id) => chatHistory.history.get(c, id),
      memo: async (c, s) => (await readValidMemo(chatHistory.handoffStore, c, s))?.markdown,
    },
    workStoryLine,
    prepare: (request, agent) => tomariSession.prepare(request, agent),
    inputMessages: (conversationId, messages) => tomariSession.inputMessages(conversationId, messages),
    safetyRefused: conversationId => tomariSession.safetyRefused(conversationId),
  })

  return {
    /** Somebody signed in: whose role was read before is asked again. */
    forgetRole: () => tomariGate.forget(),
    /** The main window's page went or its window closed: とまり is on no screen. */
    offScreen: () => tomariOnScreen.clear(),
    /** What keeps a consultation from being put away. */
    consultationUse: tomariConsultationUse(companyId => tomariStore.read(companyId)),
    /** 「伝える」's cards. */
    relayCards: tomariRelay,
    /** A consultation in a window of its own said how it stands. */
    windowStatus(companyId: string, sessionId: string, status: ChatWindowStatus): void {
      const handle = tomariStore.forSignedIn(companyId)
      if (!handle) return
      void tomariGate.shown(companyId).then(shown => {
        if (shown) tomariHandoffs.observe(handle, sessionId, { state: status.state, ...(status.kind ? { kind: status.kind } : {}) })
      }, () => {})
    },
    // What the chat asks とまり and tells it.
    narrowing: tomariNarrowing,
    made: tomariMade,
    wordsFrom: tomariSession.wordsFrom,
    memberSpoke(companyId: string, conversationId: string): void {
      const handle = tomariStore.forSignedIn(companyId)
      if (handle) tomariHandoffs.memberSpoke(handle, conversationId)
    },
    /** A turn ended: were it とまり's, its groups' 「全部終わった」 lines that are due now go in (stage 1). */
    turnEnded(conversationId: string): void {
      const companyId = tomariSession.companyOf(conversationId)
      const handle = companyId ? tomariStore.forSignedIn(companyId) : null
      if (handle) tomariHandoffs.groupsDue(handle)
    },
    /** The finishing this consultation is, or null: none, or not knowable (とまり's file did not read). */
    finishing(conversationId: string) {
      try { return tomariStore.finishingAnywhere(conversationId) } catch { return null }
    },
  }
}
