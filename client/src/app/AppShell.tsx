import { Suspense, lazy, useState, useMemo, useCallback, useRef, type ReactNode } from 'react'
import { startupMarkAfterPaint } from '../shared/lib/startupTimeline'
import { useTranslation } from 'react-i18next'
import { ChatPanel, type ConsultationListView } from '../features/chat/components/ChatPanel'
import { useLinkedConsultations } from '../features/chat/recordConsultationsStore'
import { useConsultationTopics } from '../features/chat/consultationTopicsStore'
import { getChatSessionSummaries, patchChatSession } from '../features/chat/api'
import { paletteConsultations } from '../features/chat/conversationRows'
import { appCardMirroredElement } from '../features/chat/appCardViews'
import { refreshFileVersions } from '../features/history/refresh'
import { RecordCard } from '../features/records/components/RecordCard'
import { getRecordCard } from '../features/records/api'
import { currentCompanyEra, inEra } from '../shared/lib/companyEra'
import { usePlaceHistory } from '../features/editor/hooks/usePlaceHistory'
import { PlaceNavigation } from '../features/editor/components/PlaceNavigation'
import { FileSidePanel } from './FileSidePanel'
import { SearchPanel } from '../features/search/components/SearchPanel'
import type { PaletteRecent } from '../features/search/model'
import { useAppStore } from '../stores/appStore'
import { useSkills } from '../features/skills/hooks/useSkills'
import { useSparseCheckout } from '../shared/hooks/useSparseCheckout'
import { useDepartments } from '../shared/hooks/useDepartments'
import { useWriteAccess } from '../shared/hooks/useWriteAccess'
import { usePrivateFolderStore } from '../features/files/hooks/usePrivateFolders'
import { isChatInputRecentlyActive } from '../shared/lib/chatInputActivity'
import { recordIdOfTab, recordTabKey, viewTabKey, type RecordTabLook } from '../features/editor/editorTabs'
import { RECORDS_TABLE_TAB_LOOK, RECORDS_TABLE_VIEW, renderRecordsTable, startRecordsTable } from '../features/records-table/entry'
import { MANUAL_TAB_LOOK, MANUAL_VIEW, renderManual, type ManualTarget } from '../features/editor/manual'
import { JOB_PROPOSAL_TAB_LOOK, JOB_PROPOSAL_VIEW, renderJobProposalTab, type JobProposalTabTarget } from '../features/chat/jobProposalTab'
import { TitleBar } from './TitleBar'
import { FileTreePanel, type FileTreeControls } from '../features/files/components/FileTreePanel'
import { useFilePlaces } from '../features/files/hooks/useFilePlaces'
import { createEmptyFile } from '../features/files/api'
import { useTodayFolder } from '../features/workspace/hooks/useTodayFolder'
import { useAffiliationPlaces } from '../features/workspace/hooks/useAffiliationPlaces'
import { workDepartmentClue } from '../features/workspace/affiliation'
import { TodayFolderSetting } from '../features/settings/components/TodayFolderSetting'
import { fileNameProblem, NAME_TAKEN_MESSAGE } from '../../shared/file-names'
import { TabbedEditorPanel } from '../features/editor/components/TabbedEditorPanel'
import { EDITOR_SELECTION } from './editorSelection'
import { EDITOR_REVIEW_FRAME } from './editorReviewFrame'
import { AppDialogs } from './AppDialogs'
import { leftPanel, resolveLeftPanel, type LeftPanel } from '../features/workspace/leftPanels'
import { SKILLS_DESTINATION } from '../features/skills/destinations'
import { FILES_DESTINATION } from '../features/files/destinations'
import { PRESS_DESTINATION, TASKS_DESTINATION } from '../features/tasks/destinations'
import { SEARCH_DESTINATION } from '../features/search/destinations'
import { SkillsPanel } from '../features/skills/components/SkillsPanel'
import { LayoutControls } from '../features/workspace/components/LayoutControls'
import { useSplitLayout } from '../features/workspace/hooks/useSplitLayout'
import { withPaneShown } from '../features/workspace/layoutTree'
import { useEditorPersistence, type RestoredTabs } from '../features/editor/hooks/useEditorPersistence'
import { useEditorTabs } from '../features/editor/hooks/useEditorTabs'
import { useTabTidying } from '../features/editor/hooks/useTabTidying'
import { useTabArrangement } from '../features/editor/hooks/useTabArrangement'
import { TabTidyingMenu, TabTidyingNotice } from '../features/editor/components/TabTidyingControls'
import { useAiCommandRequests } from './useAiCommandRequests'
import { useCompanyWatcher } from '../features/files/hooks/useCompanyWatcher'
import { useSkillsTab } from '../features/skills/hooks/useSkillsTab'
import { useSkillsAutoRefresh } from '../features/skills/hooks/useSkillsAutoRefresh'
import { skillCommands, skillLabels, skillPlacesOf } from '../features/skills/model'
import { useSync } from '../features/sync/hooks/useSync'
import { useAutoSync } from '../features/sync/hooks/useAutoSync'
import { forgetNotices } from '../features/sync/lastingNotice'
import { commandArea, runCommand, useCommandHandler, useKeybindings } from '../shared/commands/commands'
import { isMacControlKey } from '../../shared/commands/define'
import { useFilesFromChatWindows } from '../features/chat/hooks/useFilesFromChatWindows'
import { useSaveBeforeLeaving } from '../features/editor/hooks/useSaveBeforeLeaving'
import { LeaveConfirmDialog } from '../features/editor/components/LeaveConfirmDialog'
import { useAuthStore } from '../stores/authStore'
import { useMinutesSlots } from '../features/minutes/hooks/useMinutesSlots'
import { renderMeetingPanel } from './meetingCard'
import { MeetingAnswered, MeetingQuestion } from './MeetingQuestion'
import type { AiTurnItemsView } from '../../shared/ai-turns'
import { DETACH_FAILED, detachOutcome } from '../../shared/consultation-links'
import { useNotices, useOpenTasksRequest } from '../features/notifications/hooks/useNotices'
import { useInboxSlot } from '../features/inbox/hooks/useInboxSlot'
import { usePreparedNext } from './preparedNext'
import { AskedQuestions } from '../features/run-questions/AskedQuestions'
import { useMyQuestions } from '../features/run-questions/useMyQuestions'
import { useDecideSlot } from '../features/decide/hooks/useDecideSlot'
import { useInsightsSlot } from '../features/insights/hooks/useInsightsSlot'
import { useTomariSlot } from '../features/tomari/hooks/useTomariSlot'
import { WatchCharacter } from '../features/watch/components/WatchCharacter'
import { useTaskList } from '../features/tasks/hooks/useTaskList'
import { useSeenTasks } from '../features/tasks/hooks/useSeenTasks'
import { usePluginStepTurns } from '../features/plugin-steps/hooks/usePluginStepTurns'
import { useJobTurns, useOutsideWorkTurns } from '../features/jobs/hooks/useJobTurns'
import { JobTaskPanel } from '../features/jobs/components/JobTaskPanel'
import { AfterMeetingPart } from '../features/after-meeting/entry'
import { OCCURRENCE_TASK_ID_RE } from '../../shared/jobs'
import { ContinueStepButton } from '../features/plugin-steps/components/ContinueStepButton'
import { PersonStepButtons } from '../features/plugin-steps/components/PersonStepButtons'
import { TASK_LIST_WORK_KEY, TaskListPanel } from '../features/tasks/components/TaskListPanel'
import { useWorkThrough } from '../shared/hooks/useWorkThrough'
import { WorkThroughBar } from '../shared/ui/WorkThrough'
import type { ConsultPress } from '../shared/ui/consultationLinks'
import { CorePressPanel } from '../features/tasks/components/CorePressPanel'
import { featuresFrom } from '../../../shared/core/features'
import { renderRecordBundleField } from './recordBundleField'
import { renderRecordSource, type RenderContactReply } from './recordSource'
import { useWaitingCorrections } from '../features/chat/hooks/useCorrection'
import { aiTurnQueue } from '../../shared/ai-turn-steps/registry'
import { askPlaceOf, bundleKindWord, bundlePlacesOf, companyPathOf, departmentBundleKind, tagCounts, taskTabShown } from '../features/tasks/model'
import { LinkToTaskDialog } from '../features/tasks/components/LinkToTaskDialog'
import { linkFileToTask, makeExistingBundlePrivate } from '../features/tasks/api'
import { TaskCard } from '../features/tasks/components/TaskCard'
import { PreparedMailCard } from '../features/chat/components/PreparedMailCard'
import { RecordPrepared } from './RecordPrepared'
import { PreparedSetCard } from '../features/chat/components/PreparedSetCard'
import { ContactReply } from '../features/chat/components/ContactReply'
import { ContactMessage } from '../features/threads/components/ContactMessage'
import { VoiceInputControl } from '../features/chat/components/VoiceInputControl'
import { ApprovalCard } from '../features/chat/components/ApprovalCard'
import { OkWaiversDialog } from '../features/chat/components/OkWaiversDialog'
import { BrowserInspectionCard, BrowserPlanCard } from '../features/browser-plans/components/LazyBrowserCards'
import { BrowserWaitingStrip } from '../features/browser-plans/components/BrowserWaitingStrip'
import { useWaitingBrowserCards } from '../features/browser-plans/hooks/useWaitingBrowserCards'
import { BROWSER_FRAME_RUN_REF_RE } from '../../shared/browser-inspection'
import { BROWSER_LIST_REF_RE } from '../../shared/browser-list-card'
import { listBrowserPlans } from '../features/browser-plans/api'
import { browserAccessConsultation } from '../features/browser-access/api'
import { planStatesVersion, subscribePlanStates } from '../features/browser-plans/planStore'
import { FileLinkRow, RecordRow } from '../features/records/components/RecordRows'
import type { RecordViewSummary } from '../../shared/record-views'
import { usePluginScreens } from '../features/plugins/hooks/usePluginScreens'
import { LazyPluginFileActionDialog as PluginFileActionDialog } from '../features/plugins/components/LazyPluginSlots'
import { pluginSlots, type FileActionOpen, type PluginTabAt } from './pluginSlots'
import type { DemoStandIns } from '../features/plugins/bridge-host'
import { companyHasSharedFolder } from '../../shared/company-folder'
import { closeStopsTheAI } from '../../shared/chat-windows'
import { consultationStatusOfConversation, someConsultationStatus, subscribeConsultationStatuses } from '../features/chat/consultationStatusStore'
import { useCompanySwitch } from '../features/company/hooks/useCompanySwitch'
import { CompanySwitcher } from '../features/company/components/CompanySwitcher'
import { DestinationFrame } from './frames/DestinationFrame'
import { destinationLeftTabs } from './frames/destinationOrder'
import { useRecordSwitches } from '../features/settings/hooks/useRecordSwitches'
import { screenShows } from '../../shared/record-switches'
import type { FrameParts } from './frames/frameParts'
import { DESTINATION_LAYOUT_STORAGE, consultationListOpen, type ConsultationListChoice } from '../features/workspace/destinationLayout'
import { Tray } from '@phosphor-icons/react'

// The member's outside works under 決めること (usability memo 67): loaded only when drawn (the startup bundle).
const RunQuestionCard = lazy(() => import('../features/run-questions/RunQuestionCard').then(m => ({ default: m.RunQuestionCard })))
const WorkQuestion = lazy(() => import('../features/run-questions/RunQuestionCard').then(m => ({ default: m.WorkQuestion })))
const OutsideWorks = lazy(() => import('../features/jobs/components/OutsideWorks'))
// Loaded when the 受け箱 opens its card (the startup bundle stays as it was).
const BrowserAccessDecideCard = lazy(() => import('../features/browser-access/BrowserAccessDecideCard').then(m => ({ default: m.BrowserAccessDecideCard })))
const JobAcceptCard = lazy(() => import('../features/jobs/components/JobAcceptCard'))

// The destination frame's one tab for the inbox's card (a screen tab: never kept across a restart).
const INBOX_VIEW = 'inbox'
const INBOX_TAB = viewTabKey(INBOX_VIEW)
const INBOX_TAB_ICON = <Tray size={14} className="flex-shrink-0" aria-hidden />

// The main screen: composes the features (state lives in their hooks) into its parts; the frame
// (frames/DestinationFrame.tsx) lays them out.

/** 受け箱's place id (features/inbox/destinations.ts), which the new 受け箱 takes over while it is on. */
const INBOX_DESTINATION_ID = 'inbox'
const localStore = () => { try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined } }

// navigator.platform: the one platform hint the renderer has (Electron reports 'MacIntel' on every Mac).
const IS_MAC = typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac')
/** とまり's microphone reports nothing up: one function, so a render never cancels its recording (its `cancel` depends on it). */
const NO_BUSY = () => {}
/** Today's status of an open consultation by its id (the chat's rule), read by とまり's rows only when their own change. */
const LIVE_CONSULTATIONS = { subscribe: subscribeConsultationStatuses, get: consultationStatusOfConversation }

// The first registered panel opens when nothing (or an id no panel has) is remembered.
// A member's first start in a company opens とまり; where とまり is not shown, FALLBACK_LEFT_PANEL.
const TOMARI_DESTINATION_ID = 'tomari'
const DEFAULT_LEFT_PANEL = TOMARI_DESTINATION_ID
const FALLBACK_LEFT_PANEL = 'skills'

interface AppShellProps {
  /** The inbox's first day: only a preview on a fixed clock before it (the manual's) hands another. */
  inboxNewsSince?: string
  /**
   * Preview pages only (the plugin kit's one-file demo, client/tests/plugin-demo): where a plugin screen's
   * `acb-plugin://` page is served, and the ops the app does not have yet that the page answers. The app passes none.
   */
  pluginPreview?: { frameUrl: (src: string) => string; demoStandIns?: DemoStandIns; previewDocument?: Parameters<typeof pluginSlots>[0]['previewDocument'] }
}

// A plan's state moving on any card (the chat's ［任せる］) makes the inbox read its plans again.
const PLAN_STATES = { subscribe: subscribePlanStates, version: planStatesVersion }

export function AppShell({ inboxNewsSince, pluginPreview }: AppShellProps = {}) {
  // The startup timeline (shared/lib/startupTimeline.ts): first time only, a timestamp; no effect needed.
  startupMarkAfterPaint('shell')
  // Drawn again when the language changes: the left tabs' names are read as they are drawn.
  useTranslation()
  const currentCompany = useAppStore((s) => s.currentCompany)
  const rootPath = currentCompany?.rootPath
  // A company without the shared folder (client/shared/company-folder.ts): rootPath is a plain
  // working folder on this PC. Sync, download choices, private folders, history and backups
  // get no folder (their hooks stay idle) and their buttons are hidden.
  const sharedFolder = companyHasSharedFolder(currentCompany)
  const syncedRoot = sharedFolder ? rootPath : undefined

  const { departments, isLoading: departmentsLoading, error: departmentsError, refresh: refreshDepartments } = useDepartments(currentCompany?.id)
  // Where each waiting record stands with the automatic 「AI の番」 (the chat's runner reports it).
  const [aiTurnItems, setAiTurnItems] = useState<AiTurnItemsView | null>(null)
  // 「あなたの番」 and the bell (features/notifications): main reads them with the session.
  const notices = useNotices(currentCompany?.id)
  // 「人に聞いて続ける」, whichever 受け箱 is on: its card opens in the middle, from its notice as from the やること list.
  const questions = useMyQuestions(currentCompany?.id)
  const openQuestion = (id: string) => { void runCommand('card.open', { kind: 'question', id }).catch(() => {}) }
  // 「使う記録」 (features/settings): the server's `show` per kind, handed to what shows each kind.
  const recordSwitches = useRecordSwitches(currentCompany?.id)
  // やることの一覧 (features/tasks): read here for the tab's count and whether it shows.
  const taskList = useTaskList(currentCompany?.id)
  const everyone = taskList.data?.members ?? []
  // The やること tab's dot: something of あなたの番 came that the member has not seen in the tab.
  const seenTasks = useSeenTasks(currentCompany?.id)
  // A business plugin's steps that start as an AI turn (plugin-steps.md): the server lists the member's records at one.
  const pluginTurns = usePluginStepTurns(currentCompany?.id)
  // 自動の仕事 that run on this PC (jobs.md "The app's runner"): the server lists the member's occurrences to claim.
  const jobTurns = useJobTurns(currentCompany?.id)
  const outsideWorkTurns = useOutsideWorkTurns(currentCompany?.id)
  const corrections = useWaitingCorrections(currentCompany?.id)
  const { isReadOnly } = useWriteAccess()
  // 「やることにつなぐ…」 from the file tree: the file chosen (as the company names it), while its chooser is open.
  const [linkingFile, setLinkingFile] = useState<string | null>(null)
  const [fileAction, setFileAction] = useState<FileActionOpen | null>(null)
  const sparseCheckout = useSparseCheckout({ rootPath: syncedRoot || '' })

  // No department tab (design memo 2026-12-11 §3): what it chose follows 所属 (tasks.md "Each member's affiliation") —
  // the 案件's name and default place, where a request is shown, whose Skills are listed — in three states; not readable
  // is never 全社. Departments left out of this PC's download are listed nowhere (their files show in the tree as before).
  const { enabled: sparseEnabled, isCheckedOut } = sparseCheckout
  const isDownloaded = useCallback((folder: string) => !sparseEnabled || isCheckedOut(folder), [sparseEnabled, isCheckedOut])
  const unsyncedFolders = useMemo(() => {
    const left = departments.filter(d => d.folder && !isDownloaded(d.folder)).map(d => d.folder)
    return left.length > 0 ? new Set(left) : undefined
  }, [departments, isDownloaded])
  // An older server without `/me/affiliation` only: the home department's kind from the task list's kinds.
  const bundleKinds = taskList.data?.bundleKinds
  const olderBundleKind = useCallback((folder: string | null) => departmentBundleKind(bundleKinds, folder), [bundleKinds])
  const workPlaces = useAffiliationPlaces(currentCompany?.id, departments, departmentsLoading ? 'loading' : departmentsError ? 'failed' : 'ready', isDownloaded, olderBundleKind)
  const { mine: myDepartments, homeFolder, bundleKind: deptBundleKind } = workPlaces
  // The Skill tab's list and the dialogs' choices, from one answer (design §3-4, Codex review).
  const skillPlaces = useMemo(() => skillPlacesOf(workPlaces.onThisPc), [workPlaces.onThisPc])

  // Open tabs (files and records side by side), the active one and the left tab, saved per company.
  // Set while the chosen place (a wide left tab, とまり) covers the middle. The daily tidy hears when a company's tabs are restored (set below).
  const middleHidden = useRef(false)
  const tabsRestored = useRef<(companyId: string, tabs: RestoredTabs) => void>(() => {})
  const onTabsRestored = useCallback((companyId: string, tabs: RestoredTabs) => tabsRestored.current(companyId, tabs), [])
  const { openFiles, setOpenFiles, activeFilePath, setActiveFilePath, leftTab, setLeftTab, recordLooks, setRecordLooks, pinnedTabs, setPinnedTabs } =
    useEditorPersistence(currentCompany?.id, DEFAULT_LEFT_PANEL, onTabsRestored)
  // A record's card tells its title and kind once read: its tab shows them (and after a restart).
  const noteRecordLook = useCallback((id: string, look: RecordTabLook) => {
    setRecordLooks(prev => {
      const old = prev[id]
      if (old && old.title === look.title && old.state === look.state && old.typeLabel === look.typeLabel) return prev
      return { ...prev, [id]: look }
    })
  }, [setRecordLooks])
  // Tabs closed any way (set below, once the place history exists).
  const tabsClosed = useRef<(keys: readonly string[], shownNext: string | null) => void>(() => {})
  const { previewFilePath, openFile: handleOpenFile, pinFile: handlePinFile, selectFile: handleSelectOpenFile, closeFile: handleCloseFile, closeTabs, openTabs: reopenTabs } =
    useEditorTabs({ openFiles, setOpenFiles, activeFilePath, setActiveFilePath, onClosed: (keys, shownNext) => tabsClosed.current(keys, shownNext) })
  // 「タブを片づける」 (tabs.tidy / list / restore, also the AI's) and the daily tidy; 固定 tabs stay.
  const tidying = useTabTidying({ companyId: currentCompany?.id, rootPath, openTabs: openFiles, pinnedTabs, setPinnedTabs, recordLooks, closeTabs,
    reopenTabs: keys => { reopenTabs(keys); if (middleHidden.current && keys.length > 0) setLeftTab('files') } })
  tabsRestored.current = tidying.onTabsRestored
  // Their order by drag, named groups and 「種類ごとにまとめる」 (per company on this Mac).
  const arrangement = useTabArrangement({ companyId: currentCompany?.id, openTabs: openFiles, setOpenTabs: setOpenFiles, pinned: tidying.pinned, recordLooks })
  useAiCommandRequests() // the consultation AI's app commands (the tabs above) run in this window

  // Which panes the member hid, the left column and the chat (not saved: every pane shows at the next start).
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set())
  const setPaneShown = useCallback((paneId: string, shown?: boolean) => setHidden(h => withPaneShown(h, paneId, shown)), [])
  // Set while the consultation fills the screen (とまり's place): no column is hidden or shown then.
  const chatFills = useRef(false)
  const toggleChat = useCallback(() => { if (!chatFills.current) setPaneShown('chat') }, [setPaneShown])
  const toggleLeft = useCallback(() => { if (!chatFills.current) setPaneShown('fileTree') }, [setPaneShown])
  // A left tab asked for (⌘⇧F, 今日のフォルダ, 「あなたの番」, a folder link) shows the column too, even when it is already the chosen tab.
  const showLeftTab = useCallback((id: string) => { setLeftTab(id); setPaneShown('fileTree', true) }, [setLeftTab, setPaneShown])

  const searchInputRef = useRef<HTMLInputElement>(null)
  const [showFileSearch, setShowFileSearch] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  // Settings opened on 「自分の鍵」 for one service (the chat's "no key" card); null = the usual first page.
  const [settingsFocus, setSettingsFocus] = useState<{ service?: string; tab?: 'ownkeys' | 'jobs' | 'google' | 'slack'; at: number } | null>(null)
  const [showBackupHistory, setShowBackupHistory] = useState(false)

  // ← → over the files and records the middle showed (design §7-4): both are tabs.
  const showFileAgain = useCallback((path: string) => {
    if (openFiles.includes(path)) handleSelectOpenFile(path)
    else { handleOpenFile(path); handlePinFile(path) }
  }, [openFiles, handleSelectOpenFile, handleOpenFile, handlePinFile])
  const places = usePlaceHistory({ companyId: currentCompany?.id, activeFilePath, showFile: showFileAgain })
  const { visitFile } = places
  // The inbox's card tab gone any way (×, ［閉じる］, Esc, 片づける, the last card finished): ← → never
  // bring it back, an empty tab or a second copy of a card (Codex review of stage 5); the tab shown instead is the place
  // shown. Another company starts a new history anyway.
  tabsClosed.current = (keys, shownNext) => { if (keys.includes(INBOX_TAB)) places.forget(INBOX_TAB, shownNext) }
  const activeRecordId = recordIdOfTab(activeFilePath)
  const openFileFromTree = useCallback((path: string) => { visitFile(path); handleOpenFile(path) }, [visitFile, handleOpenFile])
  const selectOpenFile = useCallback((path: string) => { visitFile(path); handleSelectOpenFile(path) }, [visitFile, handleSelectOpenFile])

  // The listed places' Skills, one list for the Skill tab, the slash commands and ⌘K.
  const { skills, ruleClashes, isLoading: isLoadingSkills, refresh: refreshSkills } = useSkills({ rootPath: rootPath || '', places: skillPlaces.list })
  const slashCommands = useMemo(() => skillCommands(skills, departments), [skills, departments])
  const skillsTab = useSkillsTab({ rootPath, departments, skills, refreshSkills })

  useCompanyWatcher(rootPath)
  const skillFolders = useMemo(() => skillPlaces.list.map(p => p.folder), [skillPlaces.list])
  useSkillsAutoRefresh({ rootPath, folders: skillFolders, refreshSkills })

  // After a sync: private folders, departments, teammates' skills (shown and slash commands) and history.
  const handleSynced = useCallback(async () => {
    if (currentCompany?.id && sharedFolder) void usePrivateFolderStore.getState().load(currentCompany.id)
    await refreshDepartments()
    void refreshSkills()
    refreshFileVersions()
  }, [currentCompany?.id, sharedFolder, refreshDepartments, refreshSkills])
  const signedInUserId = useAuthStore(s => s.user?.id)
  const sync = useSync({ rootPath: syncedRoot, companyId: currentCompany?.id, userId: signedInUserId, onSynced: handleSynced })

  // Signing out closes this screen: every open tab is saved first (useSaveBeforeLeaving).
  const leaving = useSaveBeforeLeaving()
  const signOut = useAuthStore(s => s.signOut)
  const handleLogout = useCallback(async () => {
    if (!await leaving.confirmLeave()) return
    try {
      await signOut()
      if (signedInUserId) forgetNotices(signedInUserId)
    } catch (error) {
      console.error('Logout failed:', error)
    }
  }, [leaving, signOut, signedInUserId])
  const { handleSync } = sync

  // The title bar's company switch: waits for a running sync, asks before stopping an AI at work, saves every tab.
  const companySwitch = useCompanySwitch({
    currentId: currentCompany?.id,
    userId: signedInUserId,
    isSyncing: sync.isSyncing,
    aiWorking: () => someConsultationStatus(closeStopsTheAI),
    saveTabs: leaving.confirmLeave,
  })

  // 「自動で受け取る」 / 「自動で送る」 while the app is open (Settings → 自動同期).
  const autoSync = useAutoSync({
    rootPath: syncedRoot,
    companyId: currentCompany?.id,
    isSyncing: sync.isSyncing,
    setIsSyncing: sync.setIsSyncing,
    showNotice: sync.setSyncNotification,
    keepNoticeFor: sync.keepNoticeFor,
    onSynced: handleSynced,
  })
  const handlePrivateFolderCreated = useCallback(() => { void handleSync() }, [handleSync])

  // The app's shortcuts are commands (shared/commands/catalog.ts), delivered to the focused area only.
  useKeybindings()
  useCommandHandler('search.show', () => {
    showLeftTab('search')
    requestAnimationFrame(() => searchInputRef.current?.focus())
  })
  useCommandHandler('file.search', () => setShowFileSearch(true))
  useCommandHandler('find.byName', () => setShowFileSearch(true))
  useCommandHandler('settings.openOwnKey', ({ service }) => {
    // Already open: stay where the member is (a new focus would remount the settings and drop what they typed).
    if (showSettings) return
    setSettingsFocus({ service, at: Date.now() })
    setShowSettings(true)
  })
  const openServiceSettings = (tab: 'google' | 'slack') => {
    // Already open: stay where the member is, as 「自分の鍵」.
    if (showSettings) return
    setSettingsFocus({ tab, at: Date.now() })
    setShowSettings(true)
  }
  useCommandHandler('settings.openGoogle', () => openServiceSettings('google'))
  useCommandHandler('settings.openSlack', () => openServiceSettings('slack'))

  // 今日のフォルダ (client/shared/today-folder.ts): which department holds it, opening it, a task's new file in it.
  const today = useTodayFolder(currentCompany?.id, rootPath, departments, isDownloaded)
  // 所属's folders, asked by each chat request: with the work's clue, whose Skills the AI lists (department-skills.ts).
  const ownDepartments = useCallback(() => myDepartments.map(d => d.folder), [myDepartments])
  const treeControls = useRef<FileTreeControls>(null)
  // ファイル's 「よく使う場所」 (features/files/filePlaces.ts): the company's (the member's departments, worked out here each
  // time; none without the shared folder) and the member's own; the chosen one narrows the tree.
  const providedPlaces = useMemo(() => (sharedFolder ? myDepartments.map(d => ({ path: d.folder, name: d.name })) : []), [sharedFolder, myDepartments])
  // A favourite inside a folder left out of this PC (a department or any folder under one) is there, though not on disk.
  const notDownloadedPlace = useCallback((path: string) => !isDownloaded(path), [isDownloaded])
  const filePlaces = useFilePlaces({ companyId: currentCompany?.id, rootPath: rootPath || '', provided: providedPlaces,
    notDownloaded: notDownloadedPlace, store: localStore() })
  const openToday = async () => {
    const made = await today.ensure()
    if ('error' in made) { sync.setSyncNotification({ type: 'error', message: made.error }); return }
    filePlaces.showing(made.folder)
    showLeftTab('files')
    // The tree shows the department after the next render.
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
    await treeControls.current?.reveal(`${rootPath}/${made.folder}`)
  }
  const createTodayFile = async (name: string): Promise<{ path: string } | { error: string }> => {
    const problem = fileNameProblem(name)
    if (problem) return { error: problem }
    const made = await today.ensure()
    if ('error' in made) return made
    const r = await createEmptyFile(`${rootPath}/${made.folder}/${name}`)
    if (!r.success) return { error: r.code === 'name_taken' ? r.error || NAME_TAKEN_MESSAGE : 'ファイルを作れませんでした。もう一度試してください。' }
    return { path: `${made.folder}/${name}` }
  }
  useCommandHandler('files.openToday', () => { void openToday() })
  // A folder linked to a record opens in the file tree, under its department (records.md "Folder links").
  useCommandHandler('folder.reveal', async ({ path }) => {
    const inside = rootPath ? companyPathOf(path, rootPath) : null
    if (!inside) return
    // Outside the place chosen in 「よく使う場所」: the tree shows everything, so the folder is found.
    filePlaces.showing(inside)
    showLeftTab('files')
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
    await treeControls.current?.reveal(path)
  })

  // The middle (open files and records) is beside the left tab, except while a wide tab (Skill…) covers it.
  const showMiddle = useCallback(() => { if (middleHidden.current) setLeftTab('files') }, [setLeftTab])
  const handleEditFile = (filePath: string) => {
    setLeftTab('files')
    openFileFromTree(filePath)
  }
  // Opens a tab for good (not the preview tab the next single click replaces).
  const openTab = useCallback((key: string) => {
    showMiddle()
    visitFile(key)
    handleOpenFile(key)
    handlePinFile(key)
  }, [showMiddle, visitFile, handleOpenFile, handlePinFile])
  const handleFileSearchSelect = openTab
  // A file opened from 探す shows the line that was found (its editor tab only).
  const [gotoLine, setGotoLine] = useState<{ path: string; line: number } | null>(null)
  useCommandHandler('file.open', ({ path }) => openTab(path))
  // A record (search, 「つながっているもの」, a notice) opens in a tab in the middle, next to the files.
  useCommandHandler('record.open', ({ recordId }) => openTab(recordTabKey(recordId)))
  // 「記録の一覧」 (features/records-table): ［表で見る］ and ⌘K open it as a tab beside the files and records.
  const showRecordsTable = (kind?: string) => {
    if (!currentCompany) return
    startRecordsTable(currentCompany.id, kind)
    openTab(viewTabKey(RECORDS_TABLE_VIEW))
  }
  // 「使い方」 (the user manual): the title bar's button, ⌘K and any screen (`help.openManual { page }`)
  // open its tab at that page; each request opens it afresh.
  const [manualTarget, setManualTarget] = useState<ManualTarget>({ page: 'index', anchor: null, request: 0 })
  useCommandHandler('help.openManual', ({ page, anchor }) => {
    setManualTarget(t => ({ page: page ?? 'index', anchor: anchor ?? null, request: t.request + 1 }))
    openTab(viewTabKey(MANUAL_VIEW))
  })
  // ［大きく開く（タブ）］ on a consultation's 「自動の仕事の案」: the same card as a tab (features/chat/jobProposalTab).
  const [jobProposalTarget, setJobProposalTarget] = useState<JobProposalTabTarget | null>(null)
  useCommandHandler('jobProposal.open', ({ companyId, candidateId }) => {
    setJobProposalTarget({ companyId, candidateId })
    openTab(viewTabKey(JOB_PROPOSAL_VIEW))
  })
  // A task list row opens its item as the preview tab, like a single click in the file tree.
  const openListItem = useCallback((item: { id: string; title: string; type: string; typeLabel: string; state: string | null; implements?: string[] }) => {
    noteRecordLook(item.id, { title: item.title, type: item.type, typeLabel: item.typeLabel, state: item.state, ...(item.implements ? { implements: item.implements } : {}) })
    const key = recordTabKey(item.id)
    visitFile(key)
    handleOpenFile(key)
  }, [noteRecordLook, visitFile, handleOpenFile])
  // A file link in a consultation's own window opens here (that window has no editor).
  useFilesFromChatWindows()

  const approvalCard = (approvalId: string, at: string, onDone?: () => void) => currentCompany
    ? <ApprovalCard key={approvalId} card={{ id: `card-${approvalId}`, companyId: currentCompany.id, conversationId: null, approvalId, origin: 'shown', at }} onDone={onDone} />
    : null
  // What the AI prepared for a task: the same mail and approval cards as in the consultation (the person sends / approves).
  const renderPrepared = (record: RecordViewSummary) => {
    if (!currentCompany) return null
    if (record.type === 'outbound_message') return <PreparedMailCard key={record.id} companyId={currentCompany.id} messageId={record.id} />
    if (record.type === 'approval') return approvalCard(record.id, record.updatedAt)
    return <RecordRow record={record} />
  }

  // 「部署・全社に出す」 (an owner-only record's 「あなただけ」 badge) offers the departments the member can write to (the server checks again).
  const shareFolders = rootPath ? departments.filter(d => d.folder && !isReadOnly(`${rootPath}/${d.folder}`)).map(d => ({ folder: d.folder, name: d.name })) : []
  // 「相談する」 on a task: the chat opens the member's latest consultation about it, else starts one (its first message has the
  // AI read the task). ［この件を相談する］ (`ask`) sends nothing: the linked one opens, else a new one waits for the member.
  const consultAbout = (task: { id: string; title: string }, press: ConsultPress = 'start') => {
    if (press === 'ask') { void runCommand('chat.openAbout', { recordId: task.id }).catch(() => {}); return }
    void runCommand('chat.consultAbout', { recordId: task.id, title: task.title, ...(press === 'fresh' ? { fresh: true } : {}) }).catch(() => {})
  }
  // ［催促の下書きを作る］ on a task whose 返事の見込み passed: a new consultation that drafts the nudge (the member sends it).
  const draftNudge = (task: { id: string; title: string }) => { void runCommand('chat.consultAbout', { recordId: task.id, title: task.title, purpose: 'nudge' }).catch(() => {}) }
  // A record's 「つながっているもの」 lists the consultations about it (this PC's history).
  const recordConsultations = useLinkedConsultations(currentCompany?.id)
  // 探す finds a consultation through the やること / 案件 it is about (the answers 「AIへの相談」 reads too).
  const topicIds = useMemo(() => [...recordConsultations.keys()], [recordConsultations])
  const consultationTopics = useConsultationTopics(currentCompany?.id ?? '', topicIds)
  // Business plugins' four slots (plugin-frame.md "The four slots"): only verified packages the company lists now.
  const pluginScreens = usePluginScreens(currentCompany?.id)
  // A plugin's tab opened at a record (an inbox row of the AI's changes): its frame starts afresh, told the record.
  const [pluginAt, setPluginAt] = useState<PluginTabAt | null>(null)
  // 「ブラウザ操作」's cards on this PC that wait for the member's press now (automation redesign 12-23 §3-2): rows in 受け箱
  // and a line above each business plugin's screen, so a card made in a consultation behind the screen is not missed.
  const waitingBrowserCards = useWaitingBrowserCards(currentCompany?.id)
  const plugins = pluginSlots({ companyId: currentCompany?.id, rootPath, todayFolder: today.folderNow, plugins: pluginScreens, taskItems: taskList.data?.items ?? [], onFileAction: setFileAction, at: pluginAt, ...pluginPreview,
    // Always an element (the strip draws nothing when none waits): the plugin's frame is never mounted again for it.
    above: () => <BrowserWaitingStrip cards={waitingBrowserCards} onOpen={id => { void runCommand('card.open', { kind: 'browser', id }).catch(() => {}) }} /> })
  // Handed once: when the member leaves that tab, the record is let go (its frame stays as the member left it; pressing
  // the tab later never starts it again at that record).
  if (pluginAt && leftTab !== plugins.tabIdOf(pluginAt.pluginId)) setPluginAt(null)
  const openPluginScreen = (pluginId: string, recordId: string): boolean => {
    const tab = plugins.tabIdOf(pluginId)
    const companyId = currentCompany?.id
    if (!tab || !companyId) return false
    setPluginAt(at => ({ companyId, pluginId, recordId, visit: (at?.visit ?? 0) + 1 }))
    showLeftTab(tab)
    return true
  }
  // 「使う機能」 (records.md "Features on and off"): an older server or main without them = everything on.
  const features = featuresFrom(taskList.data?.features)
  // A record opened from 受け箱 or 決めること opens in a tab in the middle.
  const openRecordFromInbox = (id: string) => { openTab(recordTabKey(id)) }
  // The new 受け箱 (features/decide; notifications.md "The new 受け箱"): this PC's switch per company, today's 受け箱 under
  // its 「お知らせ」 tab without what 決めること shows. Off, or a server without 決めること =
  // today's screens exactly.
  const decide = useDecideSlot({
    companyId: currentCompany?.id, notices, store: localStore(),
    // Opened from 決めること: today's 受け箱 reads that record's notices too (it leaves the row out of お知らせ meanwhile).
    onOpenRecord: id => { seenInInbox(id); openRecordFromInbox(id) }, activeRecordId,
    // What the AI does with outside notices, where members look (usability memo 67); 設定 → 自動の仕事 keeps the full list.
    belowList: () => currentCompany ? <Suspense fallback={null}><OutsideWorks key={currentCompany.id} companyId={currentCompany.id} inMotionOnly /></Suspense> : null,
    tasksOff: !recordSwitches.shows('tasks'),
  })
  // What the screen shows of each kind (「使う記録」), worked out once before any part is made: やること is left out only
  // once 決めること takes 頼まれごと.
  const takesHanded = decide.takesHanded === true
  const shows = useMemo(() => screenShows(recordSwitches.shows, takesHanded), [recordSwitches.shows, takesHanded])
  // Shown while the list is still read (「読み込んでいます」 inside); hidden once an answer says it is off here (tasks-ui.md),
  // or the member does not see やること (「使う記録」): then nothing opens, links to or lists by it either.
  const tasksShown = !!currentCompany && taskTabShown(taskList.tabFacts) && shows('tasks')
  // The task list turned off for the company: 「確かめること」, the small list of what only ACB can act on.
  const pressShown = !!taskList.data?.available && !features.taskList
  // What the member's home department makes as its 案件・プロジェクト (none: the company's own kind; records.md "Bundle kinds").
  // 「新しい〇〇にする」 puts it in the member's own department (所属) by default, else asks (records.md "A task and its 案件・プロジェクト").
  const bundlePlaces = bundlePlacesOf(bundleKinds, workPlaces.request)
  const bundleWord = bundleKindWord(bundleKinds, deptBundleKind)
  // A meeting's まとまり linked from a row or the chooser: what was prepared for it is brought on screen in its card.
  const next = usePreparedNext({ companyId: currentCompany?.id, notices, middle: activeFilePath, openRecord: id => openTab(recordTabKey(id)) })
  // Meetings and received minutes (features/minutes): its banners, buttons and title bar rows.
  const meetings = useMinutesSlots({ companyId: currentCompany?.id, features, taskItems: taskList.data?.items ?? [], reloadTasks: taskList.reload, aiTurnItems,
    tasksShown, bundleWord, openRecord: id => openTab(recordTabKey(id)), recordsOn: taskList.data?.available !== false, showMeetingTable: () => showRecordsTable('meeting'),
    shown: shows('meetings'), askedElsewhere: decide.asksMeetings })
  // 「『…』の会議ですか？」 where the member looks first: the meeting's row in 受け箱, the top of 「議事録を確認する」.
  // Answered on a row, what was prepared for the meeting is brought on screen; 「議事録を確認する」 is being read and stays.
  const meetingQuestion = (meetingId: string, then?: (meetingId: string) => void) => currentCompany
    ? <MeetingQuestion key={meetingId} companyId={currentCompany.id} meetingId={meetingId} word={bundleWord} thanks={{ waiting: next.waiting, ...(activeRecordId === meetingId ? {} : { openCard: () => openTab(recordTabKey(meetingId)) }) }} onAnswered={title => { meetings.questionAnswered(meetingId, title); if (title !== null) then?.(meetingId) }} />
    : null
  const rowQuestion = (meetingId: string) => meetingQuestion(meetingId, next.show)
  // The same on a 決めること row. The server says it no longer asks: what it was answered with on this screen, while the row
  // is there; asked again (the link taken off), it is the question again.
  const decideMeetingQuestion = (meetingId: string, open: boolean) => {
    if (open) return rowQuestion(meetingId)
    const answered = meetings.answeredWith(meetingId)
    return answered === undefined ? null : <MeetingAnswered title={answered} word={bundleWord} />
  }
  // What the chat's runner starts by itself: every waiting kind that has a step (ai-turn-steps/registry.ts).
  const aiTurns = useMemo(
    () => aiTurnQueue({ minutes: meetings.aiTurnMinutes, tasks: taskList.data?.items ?? [], plugins: pluginTurns, jobs: jobTurns, outsideWorks: outsideWorkTurns, corrections, asked: meetings.askedMeetings }),
    [meetings.aiTurnMinutes, taskList.data, pluginTurns, jobTurns, outsideWorkTurns, corrections, meetings.askedMeetings],
  )
  // A linked folder left out on this computer is marked on the cards (download-choices.md).
  const notDownloadedFolderOf = sparseCheckout.enabled ? sparseCheckout.notDownloadedFolderOf : undefined
  // A record's card: a task opens with its actions (its id starts with its type), anything else read only.
  // A row of the task list (or ↑ ↓ over it) opens its item as the preview tab.
  const openFromTaskList = (id: string) => {
    const item = taskList.data?.items.find(i => i.id === id)
    if (item) openListItem(item)
    else openTab(recordTabKey(id))
  }
  const tasksWork = useWorkThrough({ listKey: TASK_LIST_WORK_KEY, shownId: activeRecordId, open: openFromTaskList })
  // The list is on screen beside the middle: its tab chosen and the left column shown.
  const taskListBeside = () => leftTab === 'tasks' && tasksShown && !hidden.has('fileTree')
  // A record the member ended (the list's ☑, the card's 完了 / 済んだ / 終わりにする; owner FB #15, #28, #29):
  // its tab in the middle and its automatic consultations close; 元に戻す / やり直す bring neither back.
  // Working through the list (UX 点検 14, owner decision 2026-11-28; tasks-ui.md "Working through a list"): while the
  // list is beside the middle, its item ended there is followed by the next one, with 取り消す; the ended tab still goes.
  const recordEnded = (recordId: string, undo?: () => Promise<string | null>) => {
    if (taskListBeside()) tasksWork.ended(recordId, recordLooks[recordId]?.title ?? taskList.data?.items.find(i => i.id === recordId)?.title ?? '', undo)
    closeTabs([recordTabKey(recordId)])
    void runCommand('chat.closeRecordConsultations', { recordId }).catch(() => {})
  }
  // 「連絡」1枚's reply box (its ［送る］ the card's main press): the AI's draft, or an empty box the member writes in (owner
  // 2026-12-02), keyed by the 連絡 so text typed survives a draft arriving. ［AI に相談する］ is ［この件を相談する］'s
  // `chat.openAbout` (Codex review: 「相談する」's 'start' would send a first message the member never saw; nothing is sent).
  // The inbox's card and a 来た連絡's / 返事のお願い's record card (under 元のスレッド) draw this same box.
  const renderContactReply: RenderContactReply = (id, box, onSent) => currentCompany
    ? <ContactReply key={id} companyId={currentCompany.id} interactionId={id} draftId={box.draftId} preparing={box.preparing} onDone={onSent} onAskAi={() => consultAbout({ id, title: box.title }, 'ask')} />
    : null
  // `ended`: what finishing it here does (the middle's tab: `recordEnded`; beside a 案件: the next やること there).
  const recordCard = (recordId: string, ended: (recordId: string, undo?: () => Promise<string | null>) => void = recordEnded): ReactNode => {
    if (!currentCompany || !rootPath) return null
    if (recordId.startsWith('task-')) {
      // Keyed by id only: a new version (the AI linked a file, a press in the list) updates it in place.
      // 「続きをする」 sits above a やること an automatic step run handed over (plugin-steps.md).
      return <div key={recordId}><ContinueStepButton companyId={currentCompany.id} rootPath={rootPath} recordId={recordId} /><PreparedSetCard companyId={currentCompany.id} recordId={recordId} /><TaskCard knownVersion={taskList.data?.items.find(i => i.id === recordId)?.version} onLoaded={look => noteRecordLook(recordId, look)} companyId={currentCompany.id} rootPath={rootPath} recordId={recordId} renderPrepared={renderPrepared} renderSource={record => renderRecordSource(currentCompany.id, record)} renderSections={plugins.renderSections} shareFolders={shareFolders} onConsult={consultAbout} onNudge={draftNudge} onEnded={ended} consultations={recordConsultations.get(recordId)} tagsInUse={tagCounts(taskList.data?.items ?? []).map(t => t.tag)} onChanged={taskList.reload} bundleKind={deptBundleKind} bundleFolder={homeFolder} bundlePlaces={bundlePlaces} createTodayFile={createTodayFile} notDownloadedFolderOf={notDownloadedFolderOf} sharedFolder={sharedFolder} renderMeetingQuestion={meetingQuestion}
        // A やること a scheduled job made (its id is the occurrence's, jobs.md "The set watch (schema 5)" "The app (PR6)").
        {...(OCCURRENCE_TASK_ID_RE.test(recordId) ? {
          meetingBesideTitle: true,
          renderJobPart: ctx => <>
            <JobTaskPanel companyId={currentCompany.id} task={ctx.task} busy={ctx.busy} onComplete={ctx.complete} onDismiss={ctx.dismiss} />
            {/* 「会議のあと」 (4b-4 PR6-A): drawn only while the company turned it on in 「使う機能」 (off by default). */}
            <AfterMeetingPart enabled={features.afterMeeting} companyId={currentCompany.id} rootPath={rootPath ?? ''} task={ctx.task} busy={ctx.busy} onComplete={ctx.complete} />
          </>,
        } : {})}
        // Compare-and-clear: taken off only while its main topic is still this やること (another screen may have changed it).
        onDetachConsultation={sessionId => patchChatSession(currentCompany.id, sessionId, { topicRecordId: null, ifTopicRecordId: recordId }).then(detachOutcome, () => DETACH_FAILED)} /></div>
    }
    // A business plugin's `start: person` steps at the record's state (plugin-steps.md) sit above its card.
    // A まとまり chosen from the list or the title bar: a meeting's open card reads again (its key).
    // 「確かめて送る」 sits above any record the member's own AI run prepared a set on (the server answers whether there is one).
    const readOnly = (made: ReactNode) => <div key={meetings.cardKey(recordId)}><PersonStepButtons companyId={currentCompany.id} rootPath={rootPath} recordId={recordId} /><ContinueStepButton companyId={currentCompany.id} rootPath={rootPath} recordId={recordId} />{made}<RecordCard companyId={currentCompany.id} rootPath={rootPath} recordId={recordId} shareFolders={shareFolders} renderSections={plugins.renderSections} renderSource={record => renderRecordSource(currentCompany.id, record, renderContactReply)} renderApproval={id => approvalCard(id, '')} consultations={recordConsultations.get(recordId)} onConsult={consultAbout} onEnded={ended} notDownloadedFolderOf={notDownloadedFolderOf}
      // A 案件's やること worked through beside it: its own card, and finishing it there closes its automatic consultations too.
      renderPeek={(taskId, peekEnded) => recordCard(taskId, (id, undo) => {
        peekEnded(id, undo)
        void runCommand('chat.closeRecordConsultations', { recordId: id }).catch(() => {})
      })}
      renderBundleField={ctx => renderRecordBundleField(currentCompany.id, ctx, deptBundleKind, homeFolder, taskList.reload, bundlePlaces, { waiting: next.waiting, renderPrepared, reveal: next.reveal })}
      // 「非公開にする」 (records.md "Making a 案件・プロジェクト private"): its private folder, the people it names as participants, then the server's move.
      onMakePrivate={async b => {
        const failure = await makeExistingBundlePrivate(currentCompany.id, b, b.word)
        if (!failure) taskList.reload()
        return failure
      }}
      renderMeeting={(r, parts) => renderMeetingPanel(currentCompany.id, r.id, { parts, members: (taskList.data?.members ?? []).filter(p => p.id !== taskList.data?.me), onConsult: m => consultAbout(m), onChanged: meetings.changed })} onLoaded={r => noteRecordLook(recordId, { title: r.title, type: r.type, typeLabel: r.typeLabel, ...(r.kind === 'bundle' ? { implements: ['bundle'] } : {}) })} /></div>
    // An approval request also gets its own card on top: approving or sending back is the person's press.
    const approval = recordId.startsWith('approval-') && <div className="px-5 pt-5">{approvalCard(recordId, '')}</div>
    return <div key={recordId}>
      <RecordPrepared companyId={currentCompany.id} rootPath={rootPath} recordId={recordId} look={recordLooks[recordId]} renderPrepared={renderPrepared} renderFile={f => <FileLinkRow rootPath={rootPath} path={f.path} broken={f.broken} />}>
        {({ set, made }) => <>{set}{approval}{readOnly(made)}</>}
      </RecordPrepared>
    </div>
  }
  // A record's card in the middle; one of the task list's, while the list is beside it, under 「3 / 11」 and its keys.
  const middleCard = (recordId: string) => {
    const working = taskListBeside() && tasksWork.position !== null
    return (
      <div data-work-card={TASK_LIST_WORK_KEY} tabIndex={-1} {...(working ? commandArea('list', TASK_LIST_WORK_KEY) : {})} className="flex h-full min-h-0 flex-col outline-none">
        {working && <WorkThroughBar position={tasksWork.position} onStep={tasksWork.step} />}
        <div className="min-h-0 flex-1 overflow-auto">
          {currentCompany && <Suspense fallback={null}><WorkQuestion key={recordId} companyId={currentCompany.id} questionId={questions.waiting.find(q => q.recordId === recordId)?.id} members={everyone} onOpenRecord={openRecordFromInbox} /></Suspense>}
          {recordCard(recordId)}
        </div>
      </div>
    )
  }
  // 探す ⌘K's 「最近開いたもの」: the tabs open in the middle, newest first.
  const recentTabs: PaletteRecent[] = [...openFiles].reverse().flatMap((key): PaletteRecent[] => {
    const id = recordIdOfTab(key)
    if (id) return recordLooks[id] ? [{ key, recordId: id, record: recordLooks[id] }] : []
    const path = rootPath ? companyPathOf(key, rootPath) : null
    return path ? [{ key, path }] : []
  })
  // 探す ⌘K's skills: the ones the Skill tab lists (already loaded), named with their place when two share a name.
  const paletteSkills = useMemo(() => {
    const labels = skillLabels(skills)
    return skills.map(s => ({ id: s.id, name: labels.get(s.id) ?? s.name, command: s.skillPath?.split('/').pop() ?? '', group: s.group }))
  }, [skills])
  const companyId = currentCompany?.id
  const loadPaletteConsultations = useMemo(() => companyId ? () => getChatSessionSummaries(companyId).then(paletteConsultations) : undefined, [companyId])
  // 探す's consultations: this PC's history with the record each was started from (shown ones only).
  const loadFindConsultations = useMemo(() => companyId ? () => getChatSessionSummaries(companyId).then(all => {
    const listed = new Set(paletteConsultations(all).map(c => c.id))
    return all.filter(s => listed.has(s.id)).map(s => ({ id: s.id, title: s.title, updatedAt: s.updatedAt, ...(s.topicRecordId ? { topicRecordId: s.topicRecordId } : {}) }))
  }) : undefined, [companyId])
  const openConsultation = (sessionId: string) => {
    setPaneShown('chat', true)
    void runCommand('chat.openConsultation', { sessionId }).catch(() => {})
  }
  const departmentNames = useMemo(() => Object.fromEntries(departments.map(d => [d.folder, d.name])), [departments])
  const myTurnIds = (taskList.data?.items ?? []).filter(i => i.turn === 'mine' || i.turn === 'acceptance').map(i => i.id)
  // Opening the やること tab, or leaving it, means the member has seen what is in it.
  const tomariConversation = useRef<string | null>(null)
  const choosePlace = (id: string) => {
    if (id === 'tasks' || leftTab === 'tasks') seenTasks.markSeen(myTurnIds)
    showLeftTab(id)
    // 受け箱 is a list beside the middle: a card opened with it in the same press must not turn the place to ファイル
    // (showMiddle), whatever filled the screen before.
    if (id === INBOX_DESTINATION_ID) middleHidden.current = false
    // とまり's place: its conversation in front, also when another one was chosen there; it stays on the right afterwards.
    if (id === TOMARI_DESTINATION_ID && tomariConversation.current) openConsultation(tomariConversation.current)
  }
  const selectLeftTab = (id: string) => {
    choosePlace(id)
    // 受け箱 opened with nothing in the middle: what waits first is opened with it, never over what the member has open.
    if (id === INBOX_DESTINATION_ID && !activeFilePath) decide.openFirst()
  }
  const openTasks = () => { if (tasksShown) selectLeftTab('tasks'); else if (pressShown) selectLeftTab('press') }
  // The inbox (features/inbox): あなた待ち and 新着 from what main already read and the meetings; its approval and mail
  // rows open the same cards as a task: two places (受け箱・連絡), the card as one screen tab. Its ［受け箱］ is the title bar's.
  const inboxTabOpen = openFiles.includes(INBOX_TAB)
  // とまり (features/tomari, pieces T10, T11, T12): its one conversation pinned at the top of 「AIへの相談」 in the main chat
  // pane, the ways to call it — the box at the top of 受け箱, the member's key, ⌘K — and 「頼んだこと」 under that box.
  // Every member of the company with their own 「とまりを使う」 on (T10's one gate; 「気づき」 is not asked).
  const tomari = useTomariSlot({
    companyId: currentCompany?.id,
    userId: signedInUserId ?? undefined,
    character: (state, size) => signedInUserId ? <WatchCharacter memberId={signedInUserId} rerolls={0} size={size} state={state} /> : null,
    // The chat's microphone (today's voice input); its key stays with the chat panes.
    mic: (editor, place) => <VoiceInputControl editor={{ current: editor }} active pane={`tomari-${place}`} keyless disabled={false} scope={`tomari-${place}`} onBusy={NO_BUSY} />,
    // とまり is pinned in the main pane only: named, so another pane used last never opens it as a tab.
    onOpenConversation: sessionId => {
      setPaneShown('chat', true)
      void runCommand('chat.openConsultation', { sessionId, pane: 'chat' }).catch(() => {})
    },
    keyEpoch: showSettings,
    // Today's status of the open consultations (the chat's own rule), for ①'s question on a 「あなたの番です」 row; a row's
    // ［開く］ opens its consultation (or とまり's own, at the card's message) in the main pane, as the conversation's.
    live: LIVE_CONSULTATIONS,
    openConsultation: (sessionId, messageId) => {
      setPaneShown('chat', true)
      void runCommand('chat.openConsultation', { sessionId, pane: 'chat', ...(messageId ? { messageId } : {}) }).catch(() => {})
    },
    // A handed consultation's mirrorable cards (stage 2c): drawn as the chat draws them, the same press — a kind whose
    // kept card is not its state (a mail draft) read from the server now.
    drawCard: appCardMirroredElement,
    // 「作ったもの」 (stage 2b): checked in main against the folder on screen; one the app shows opens as a tab.
    companyRoot: rootPath,
    openFile: absPath => openTab(absPath),
  })
  tomariConversation.current = tomari.pinned?.conversationId ?? null
  // とまり's place, remembered or the first start's: until main offers とまり the fallback shows; refused, it is the place from now on, so とまり shown later never takes the screen by itself.
  const tomariPlace = !!tomari.pinned
  const selectedPlace = leftTab === TOMARI_DESTINATION_ID && !tomariPlace ? FALLBACK_LEFT_PANEL : leftTab
  if (tomari.refused && selectedPlace !== leftTab) setLeftTab(selectedPlace)
  // 気づき (features/insights): its panel at the top of 受け箱. A press only opens — a consultation the way a
  // task card starts one. Its title is read again at the press with the member's session (the server decides what they
  // read now, never a title kept from before); a record that cannot be read opens its card, which says why.
  const insights = useInsightsSlot({
    companyId: currentCompany?.id,
    onConsult: (recordId, purpose) => {
      if (!currentCompany) return
      // Answered after another company came on screen: nothing starts there (the company era).
      const era = currentCompanyEra()
      void getRecordCard(currentCompany.id, recordId).then(r => {
        if (!inEra(era)) return
        if (!r?.success || !r.card.record.title) { openRecordFromInbox(recordId); return }
        const task = { id: recordId, title: r.card.record.title }
        if (purpose === 'nudge') draftNudge(task); else consultAbout(task)
      }, () => { if (inEra(era)) openRecordFromInbox(recordId) })
    },
    onOpenRecord: openRecordFromInbox,
    memberName: id => taskList.data?.members?.find(m => m.id === id)?.name ?? null,
    // The member's own character (watch.md): chosen from their account id; choosing another (rerolls) is not stored yet.
    character: state => signedInUserId ? <WatchCharacter memberId={signedInUserId} rerolls={0} size={24} state={state} /> : null,
    // とまり's box (T11), then 「昨日から」 and 「頼んだこと」 (T12), under 気づき's head row.
    talk: tomari.calls?.box,
    // D15: the character is 「とまりに話しかける」 where とまり is shown (never a new consultation, the old 「ACB に聞く」).
    characterPress: tomari.calls?.talkFromCharacter,
    asked: tomari.asked.panel ? <>{tomari.asked.since}{tomari.asked.panel}</> : null,
  })
  // The left panel's tabs: each feature's declared destination with its parts here (what the member sees decided above);
  // 受け箱・連絡 join below, and the frame orders them.
  const otherPanels: LeftPanel[] = [
    leftPanel(SKILLS_DESTINATION, {
      className: 'flex',
      render: () => (
        <SkillsPanel
          skills={skills}
          isLoading={isLoadingSkills}
          color={skillPlaces.create.choices.find(p => p.folder === skillPlaces.create.defaultFolder)?.color || '#6366f1'}
          selectedSkill={skillsTab.selectedSkill}
          selectedSkillId={skillsTab.selectedSkillId}
          onSelectSkill={skillsTab.selectSkill}
          onCloseSkill={() => skillsTab.selectSkill(null)}
          onExecuteSkill={skillsTab.executeSkill}
          onAddSkill={() => skillsTab.setWizardOpen(true)}
          onCopySkill={() => skillsTab.setCopyOpen(true)}
          onEditFile={handleEditFile}
          onPublish={sharedFolder ? skillsTab.shareSkill : undefined}
          rootPath={syncedRoot}
          onToggleNurturing={skillsTab.toggleNurturing}
          ruleClashes={ruleClashes}
          companyShelf={sharedFolder ? undefined : {
            publish: skillsTab.publishToCompany, editLocally: skillsTab.editLocally, restoreCompany: skillsTab.restoreCompany,
            requestPublish: skillsTab.requestToCompany, openBackup: skillsTab.openBackup, fixWithAi: skillsTab.fixWithAi,
          }}
        />
      ),
    }),
    leftPanel(FILES_DESTINATION, {
      render: () => (
        <FileTreePanel
          rootPath={rootPath || ''}
          departmentFolder={filePlaces.treeFolder}
          places={filePlaces}
          selectedFilePath={activeFilePath}
          onSelectFile={openFileFromTree}
          onDoubleClickFile={handlePinFile}
          onPrivateFolderCreated={handlePrivateFolderCreated}
          sharedFolder={sharedFolder}
          // A file on one PC means nothing to others: the server refuses file links without the shared folder.
          onLinkToTask={tasksShown && rootPath && sharedFolder ? path => setLinkingFile(companyPathOf(path, rootPath)) : undefined}
          extraMenuItems={plugins.fileMenuItems}
          onOpenToday={() => { void openToday() }}
          controls={treeControls}
        />
      ),
    }),
    // Shown for the departments the company setting names (tasks-ui.md); records off → no tab.
    leftPanel(TASKS_DESTINATION, {
      className: 'flex',
      visible: tasksShown,
      // No count here: the count of あなたの番 is the title bar's alone (owner 2026-11-02); a dot for what is new.
      dot: leftTab !== 'tasks' && myTurnIds.some(id => !seenTasks.seen.has(id)),
      render: () => currentCompany && rootPath ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
        <TaskListPanel
          companyId={currentCompany.id}
          rootPath={rootPath}
          localFiles={!sharedFolder}
          list={taskList}
          aiTurns={aiTurnItems}
          activeRecordId={activeRecordId}
          // Through the work-through: a row pressed is the place ↑ ↓ start from, and clears the last notice.
          onOpen={tasksWork.show}
          onConsult={consultAbout}
          onCompleted={recordEnded}
          askPlace={askPlaceOf(workPlaces.request)}
          showCalendar={meetings.calendarShown}
          meetingActions={meetings.taskListActions}
          onShowTable={() => showRecordsTable('task')}
          newInbox={decide.taskList}
          above={questions.asked.length > 0 ? <AskedQuestions asked={questions.asked} onOpen={openQuestion} /> : undefined}
          renderMeetingQuestion={rowQuestion}
        />
        </div>
        </div>
      ) : null,
    }),
    // The task list turned off (「使う機能」): what only ACB can act on, with 今日の予定 (arrived minutes: the inbox).
    leftPanel(PRESS_DESTINATION, {
      className: 'flex',
      visible: pressShown,
      render: () => currentCompany ? (
        <CorePressPanel companyId={currentCompany.id} data={taskList.data} showCalendar={meetings.calendarShown}
          onOpen={id => { const item = taskList.data?.items.find(i => i.id === id); if (item) openListItem(item); else openTab(recordTabKey(id)) }} />
      ) : null,
    }),
    // 「会議の記録」: none while 会議 is off.
    leftPanel(meetings.meetingRecords.destination, {
      className: 'flex',
      visible: meetings.meetingRecords.shown,
      render: () => meetings.meetingRecords.list(activeRecordId),
    }),
    leftPanel(SEARCH_DESTINATION, {
      onOpen: () => requestAnimationFrame(() => searchInputRef.current?.focus()),
      render: () => <SearchPanel rootPath={rootPath || ''} companyId={currentCompany?.id} inputRef={searchInputRef}
        departmentNames={departmentNames} recent={recentTabs} bundleWord={bundleWord} bundleKinds={bundleKinds} activeRecordId={activeRecordId}
        loadConsultations={loadFindConsultations} consultationTopics={consultationTopics} onOpenConsultation={openConsultation}
        notDownloaded={sparseCheckout.enabled ? sparseCheckout.excludedPaths : undefined}
        onOpenFile={(path, line) => { if (line !== undefined) setGotoLine({ path, line }); openTab(path) }} />,
    }),
    leftPanel(tomari.destination, { visible: tomariPlace }),
    ...plugins.tabs,
  ]
  const inbox = useInboxSlot({
    shownElsewhere: decide.shownHere,
    // While the new 受け箱 is on, 受け箱 is its 「お知らせ」 and とまり's area sits above both of its tabs.
    asNotices: decide.on,
    // …and its one count (決めること's) is the title bar's too (memo 60).
    decideCount: decide.count,
    // From a department not downloaded here (its prompt hides the middle and the list), 全社 shows what was opened.
    companyId: currentCompany?.id, notices, features,
    // The meetings (the banner on やること before 2026-11-26) are its rows, each with the minutes feature's buttons.
    meetings: meetings.inboxMeetings, onMeetingSeen: meetings.inboxMeetingSeen, meetingNote: meetings.meetingSuggestion, meetingQuestion: rowQuestion, newsSince: inboxNewsSince,
    onOpenRecord: openRecordFromInbox,
    onOpenPluginScreen: openPluginScreen,
    onOpenTasks: openTasks,
    onOpenJobs: () => { if (!showSettings) setSettingsFocus({ tab: 'jobs', at: Date.now() }); setShowSettings(true) },
    renderApprovalCard: (id, onDone) => approvalCard(id, '', onDone),
    renderJobAccept: readKey => currentCompany ? <Suspense fallback={null}><JobAcceptCard key={readKey} companyId={currentCompany.id} /></Suspense> : null,
    renderOkWaivers: onClose => currentCompany ? <OkWaiversDialog companyId={currentCompany.id} onClose={onClose} /> : null,
    renderMailDraft: (id, onDone) => currentCompany ? <PreparedMailCard key={id} companyId={currentCompany.id} messageId={id} onDone={onDone} /> : null,
    // 「サイトを使えるようにする」: an owner / admin decides on the card; the asker's own decided one leads back to its consultation.
    renderBrowserAccess: (id, onDone) => currentCompany ? <Suspense fallback={null}><BrowserAccessDecideCard key={id} companyId={currentCompany.id} requestId={id} onDone={onDone} /></Suspense> : null,
    renderQuestion: id => currentCompany ? <Suspense fallback={null}><RunQuestionCard key={id} companyId={currentCompany.id} questionId={id} members={everyone} onOpenRecord={openRecordFromInbox} /></Suspense> : null,
    onOpenAskedBrowserAccess: async id => {
      const sessionId = currentCompany ? await browserAccessConsultation(currentCompany.id, id) : null
      if (sessionId) openConsultation(sessionId)
      return sessionId !== null
    },
    // 「連絡」1枚 (small-fix memo 51): the message that came at its top, read now with the member's own connection and
    // never kept, and the reply box under it (`renderContactReply`, above).
    renderContactMessage: id => currentCompany ? <ContactMessage key={id} companyId={currentCompany.id} interactionId={id} /> : null,
    renderContactReply,
    // 「ブラウザ操作」's plans: main decides (the switch is per PC, agent-browser.md "This PC's registration"); switched off,
    // `browserPlans:list` answers empty and asks the server nothing, so there is no row.
    // A write run's card waiting for a press (`bf_…`), or a list's (`bq_…`), is the consultation's own card, opened here as it is there.
    browserPlans: currentCompany ? {
      list: listBrowserPlans, planStates: PLAN_STATES, waiting: waitingBrowserCards,
      renderCard: (id, onDone) => (BROWSER_FRAME_RUN_REF_RE.test(id) || BROWSER_LIST_REF_RE.test(id)
        ? <BrowserInspectionCard key={id} companyId={currentCompany.id} planId={id} />
        : <BrowserPlanCard key={id} companyId={currentCompany.id} planId={id} onDone={onDone} />),
    } : undefined,
    // 「連絡」1枚's 「田中さんが返します」: the names the task list already read (none yet → 「ほかの人」).
    memberName: id => taskList.data?.members?.find(m => m.id === id)?.name ?? null,
    // The record open in the middle and the inbox's card shown now are being dealt with: their 気づき wait meanwhile.
    top: shownCardId => insights.panel(new Set([activeRecordId, shownCardId].filter((id): id is string => !!id))),
    shows,
    destinations: {
      // The place on screen once every place's tab is known (a remembered one now hidden opens the first): the inbox's
      // own two are told by the inbox.
      chosen: inboxPlaces => resolveLeftPanel(selectedPlace, destinationLeftTabs([...otherPanels, ...inboxPlaces.map(p => leftPanel(p.destination, { visible: p.visible }))])),
      listShown: !hidden.has('fileTree'), select: choosePlace, open: selectLeftTab,
      cardTab: {
        open: inboxTabOpen,
        shown: inboxTabOpen && activeFilePath === INBOX_TAB,
        show: () => { openTab(INBOX_TAB) },
        close: () => closeTabs([INBOX_TAB]),
      },
    },
  })
  const leftPanels = destinationLeftTabs([
    ...otherPanels,
    // 受け箱 and 連絡.
    ...(inbox?.places ?? []).map(place => (decide.placeFor && place.destination.id === INBOX_DESTINATION_ID
      ? { ...place, ...decide.placeFor({ title: place.destination.title(), mark: place.mark, render: place.render, top: place.top, meetingQuestion: decideMeetingQuestion }) } : place)).map(place => leftPanel(place.destination, {
      mark: place.mark, render: place.render, className: 'flex',
      visible: place.visible,
    })),
  ])
  /** A record opened from 決めること: today's 受け箱 reads its notices (hoisted: the decide slot is made before the inbox's). */
  function seenInInbox(recordId: string) { inbox?.seeRecord(recordId) }
  // ⌘J chooses 受け箱 (decision 6); declined while the company has none.
  const toggleBottom = () => { inbox?.show() }
  // The morning's 「今日のあなたの番」 Mac notification and ⌘K 「受け箱」 choose 受け箱 (I2); without one, the task list.
  const showInbox = () => { if (!inbox) openTasks(); else inbox.show() }
  // A clicked Mac notification about a record opens that record's card, 受け箱 beside it.
  useOpenTasksRequest(currentCompany?.id, ({ recordId, questionId, first }) => {
    if (questionId) { openQuestion(questionId); return }
    // Several things told together: 決めること with the first of them, whatever the middle shows.
    if (first && inbox) { choosePlace(INBOX_DESTINATION_ID); decide.openGathered(); return }
    if (!recordId) { showInbox(); return }
    if (inbox) choosePlace(INBOX_DESTINATION_ID)
    decide.openNoticed(recordId)
  })
  // A skill opens where a click in the Skill tab opens it.
  const openSkillFromPalette = (id: string) => {
    skillsTab.selectSkill(id)
    selectLeftTab('skills')
  }
  const shownLeft = leftPanels.find(p => p.id === resolveLeftPanel(selectedPlace, leftPanels))
  const chatFull = shownLeft?.kind === 'chat'
  middleHidden.current = shownLeft?.kind === 'wide' || chatFull
  chatFills.current = chatFull

  // Pane sizes as a split tree, saved per company and fitted to the window for the panes on
  // screen (layoutTree.ts); a wide left tab covers the middle, unless the left column is hidden.
  const middleShown = shownLeft?.kind !== 'wide' || hidden.has('fileTree')
  // A place may want its list column wider than the column's own minimum (受け箱・連絡, destinationLayout's rules).
  const listMin = shownLeft?.listMin
  const paneView = useMemo(() => ({ leftShown: !hidden.has('fileTree'), chatShown: !hidden.has('chat'), middleShown, listMin }), [hidden, middleShown, listMin])
  // The destination frame's consultation list (destinationLayout.ts): beside the conversation when it has room, else
  // folded and opened over it; the member's open / close holds within one placement. Open beside, it takes its width
  // from the middle, so its state is the screen's.
  const [listChoice, setListChoice] = useState<ConsultationListChoice | null>(null)
  const split = useSplitLayout(currentCompany?.id, paneView, paneId => setPaneShown(paneId, false),
    DESTINATION_LAYOUT_STORAGE, consultationListOpen(listChoice, 'beside'))
  const listPlacement = split.asideFits ? 'beside' as const : 'over' as const
  if (listChoice && listChoice.placement !== listPlacement) setListChoice(null)
  // Filling the screen, the list is beside the conversation at any window width, its open state its own.
  const [fullListOpen, setFullListOpen] = useState(true)
  const consultationList: ConsultationListView | undefined = chatFull ? { placement: 'beside', open: fullListOpen, onOpenChange: setFullListOpen } : {
    placement: listPlacement,
    open: consultationListOpen(listChoice, listPlacement),
    onOpenChange: open => setListChoice({ placement: listPlacement, open }),
  }
  const resetLayout = () => { split.resetSizes(); setHidden(new Set()) }
  // Just typed in the chat: ⌘⇧C stays with the chat input instead of hiding it.
  useCommandHandler('layout.toggleChat', toggleChat, { acceptsKey: () => !isChatInputRecentlyActive() })
  // ⌘B only on a Mac: Ctrl+B stays the text fields' "back one character".
  useCommandHandler('layout.toggleLeft', toggleLeft, { acceptsKey: input => !isMacControlKey(input, IS_MAC) })
  // ⌘J the same way (never Ctrl+J on a Mac); declined while nothing is there to show.
  useCommandHandler('layout.toggleBottom', toggleBottom, { acceptsKey: input => inbox !== undefined && !isMacControlKey(input, IS_MAC) })

  const titleBar = (
    <TitleBar
      companyName={currentCompany?.name}
      isLoadingPreview={sync.isLoadingPreview}
      isSyncing={sync.isSyncing}
      syncTitle={autoSync.syncButtonTitle}
      syncWaitsForYou={autoSync.syncWaitsForMember}
      sharedFolder={sharedFolder}
      onPreview={sync.handlePreview}
      onSync={() => handleSync()}
      onShowBackups={() => setShowBackupHistory(true)}
      onShowSettings={() => setShowSettings(true)}
      onShowManual={() => { void runCommand('help.openManual', {}) }}
      onLogout={() => { void handleLogout() }}
      companySwitcher={currentCompany ? (
        <CompanySwitcher
          companyName={currentCompany.name}
          shown={companySwitch.shown}
          targets={companySwitch.targets}
          onSwitch={company => { void companySwitch.switchTo(company) }}
          question={companySwitch.question}
          onAnswer={companySwitch.answer}
          waitingForSync={companySwitch.waitingForSync}
          onStopWaiting={companySwitch.stopWaiting}
        />
      ) : undefined}
      onResetLayout={resetLayout}
      newInboxSwitch={decide.menu}
      layoutControls={<LayoutControls leftShown={!hidden.has('fileTree')} chatShown={!hidden.has('chat')}
        onToggleLeft={toggleLeft} onToggleChat={toggleChat} fixed={chatFull} />}
      inbox={inbox?.titleBarButton}
    />
  )
  const openTabs = (
    <TabbedEditorPanel
      openFiles={openFiles}
      activeFilePath={activeFilePath}
      previewFilePath={previewFilePath}
      recordLooks={recordLooks}
      onSelectFile={selectOpenFile}
      // The inbox's card tab closed by its ×: the card goes with it.
      onCloseFile={key => { if (key === INBOX_TAB) inbox?.closeContent(); handleCloseFile(key) }}
      onPinFile={handlePinFile}
      navigation={<PlaceNavigation canBack={places.canBack} canForward={places.canForward} onBack={places.back} onForward={places.forward} />}
      renderRecord={middleCard}
      viewLooks={{ [RECORDS_TABLE_VIEW]: RECORDS_TABLE_TAB_LOOK, [MANUAL_VIEW]: MANUAL_TAB_LOOK, [JOB_PROPOSAL_VIEW]: JOB_PROPOSAL_TAB_LOOK,
        [INBOX_VIEW]: { title: inbox?.contentTitle ?? '受け箱', icon: INBOX_TAB_ICON } }}
      renderView={name => name === MANUAL_VIEW ? renderManual(manualTarget)
        : name === INBOX_VIEW ? inbox?.content ?? null
        : name === JOB_PROPOSAL_VIEW ? renderJobProposalTab(jobProposalTarget, currentCompany?.id ?? null)
        : name === RECORDS_TABLE_VIEW && currentCompany ? renderRecordsTable(currentCompany.id, id => openTab(recordTabKey(id))) : null}
      gotoLine={gotoLine?.path === activeFilePath ? gotoLine.line : null}
      aside={activeFilePath && !activeRecordId && rootPath && sharedFolder
        ? <FileSidePanel companyId={currentCompany?.id} rootPath={rootPath} filePath={activeFilePath} />
        : undefined}
      pinnedTabs={tidying.pinned}
      onTogglePinned={tidying.togglePinned}
      arrangement={arrangement}
      notice={<TabTidyingNotice tidying={tidying} />}
      tabsEnd={<TabTidyingMenu tidying={tidying} arrangement={arrangement} activeKey={activeFilePath} looks={recordLooks} />}
      inPlaceEditing
      selection={EDITOR_SELECTION}
      reviewFrame={EDITOR_REVIEW_FRAME}
    />
  )
  const workClue = workDepartmentClue(activeFilePath, rootPath, departments)
  const chatPane = (paneId: string) => (
    <ChatPanel
      departmentPath={rootPath}
      // Only a clue from the work in front of the member (the open file's department); none is never 全社.
      activeDepartment={workClue}
      slashCommands={slashCommands}
      paneId={paneId}
      aiTurnQueue={aiTurns}
      onAiTurnItems={setAiTurnItems}
      features={features}
      focus={activeRecordId ? { recordId: activeRecordId, title: recordLooks[activeRecordId]?.title ?? '' } : null}
      todayFolder={today.folderNow}
      ownDepartments={ownDepartments}
      consultationList={paneId === 'chat' ? consultationList : undefined}
      pinned={paneId === 'chat' ? tomari.pinned : undefined}
      full={paneId === 'chat' && chatFull}
      waitingCards={waitingBrowserCards}
    />
  )
  const parts: FrameParts = {
    titleBar,
    overlays: <>
      <LeaveConfirmDialog question={leaving.question} onAnswer={leaving.answer} />
      {inbox?.dialog}
      {meetings.meetingToast}
      {tomari.calls?.strip}
    </>,
    places: { panels: leftPanels, selectedId: selectedPlace, onSelect: selectLeftTab },
    openTabs,
    renderChat: chatPane,
    dialogs: <>
      {linkingFile && currentCompany && (
        <LinkToTaskDialog
          key={linkingFile}
          companyPath={linkingFile}
          items={taskList.data?.items ?? []}
          onLink={async task => {
            const r = await linkFileToTask(currentCompany.id, task.id, linkingFile, task.version)
            taskList.reload()
            return r.success ? null : r.error
          }}
          onClose={() => setLinkingFile(null)}
        />
      )}
      {/* Hidden as soon as its plugin is no longer listed (turned off, stopped). */}
      {fileAction && currentCompany && pluginScreens.screens.some(s => s.plugin.id === fileAction.action.plugin.id && s.plugin.version === fileAction.action.plugin.version) && (
        <Suspense fallback={null}>
          <PluginFileActionDialog
            companyId={currentCompany.id}
            action={fileAction.action}
            companyPath={fileAction.companyPath}
            isFolder={fileAction.isFolder}
            onOpen={target => { setFileAction(null); return plugins.openFromPlugin(target) }}
            onClose={() => setFileAction(null)}
          />
        </Suspense>
      )}
      <AppDialogs
        companyId={currentCompany?.id}
        rootPath={rootPath || ''}
        departments={departments}
        skillPlaces={skillPlaces.create}
        unsyncedFolders={unsyncedFolders}
        skillsTab={skillsTab}
        sync={sync}
        showFileSearch={showFileSearch}
        onCloseFileSearch={() => setShowFileSearch(false)}
        onFileSearchSelect={handleFileSearchSelect}
        recentTabs={recentTabs}
        onOpenRecord={id => openTab(recordTabKey(id))}
        onShowRecordsTable={() => showRecordsTable()}
        onOpenInbox={inbox ? showInbox : undefined}
        tomariActions={tomari.calls?.palette}
        paletteSkills={paletteSkills}
        onOpenSkill={openSkillFromPalette}
        loadConsultations={loadPaletteConsultations}
        onOpenConsultation={openConsultation}
        tidying={tidying}
        showSettings={showSettings}
        features={features}
        settingsFocus={settingsFocus}
        onCloseSettings={() => { setShowSettings(false); setSettingsFocus(null); sparseCheckout.refresh() }}
        todayFolderSetting={<TodayFolderSetting choices={today.choices} chosenId={today.chosenId} onChoose={today.choose}
          defaultName={today.defaultDepartment?.name ?? null}
          chosenMissingName={today.chosenMissing?.name ?? null} folderNow={today.folderNow()}
          departmentFolder={today.department?.folder ?? null} shape={today.shape} onChooseShape={today.chooseShape} waitingFolder={today.waitingFolder()} />}
        showBackupHistory={showBackupHistory}
        setShowBackupHistory={setShowBackupHistory}
      />
    </>,
  }

  return (
    <DestinationFrame parts={parts} split={split} hidden={hidden} leftWide={shownLeft?.kind === 'wide'} chatFull={chatFull} onToggleChat={toggleChat} />
  )
}
