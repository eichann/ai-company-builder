// The task list's access to the main process (stage 2, renderer-structure.md): small
// ports, each function taking its port last (default window.electronAPI).
// Main asks the company server with the member's session; the server decides what the
// member may read and do.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { CalendarTodayResult } from '../../../shared/calendar'
import type { TaskCardResult } from '../../../shared/task-card'
import type { TagSuggestions } from '../../../shared/tag-suggest'
import { privateBundleFolderNames } from './model'
import type { ArchiveCursor, ArchivedTasksResult, BundleChoice, BundleChoicesResult, BundleCreateInput, BundleKindsAnswer, RecordLinkInput, TaskActInput, TaskCreateInput, TaskListResult, TaskProposalsResult, TaskWriteResult } from '../../../shared/tasks'

/** Reading the member's own meetings today (no attendee address ever comes back). */
export type CalendarReads = ElectronPort<'getCalendarToday'>
/** Reading the list, and hearing that the member's turn, notices or records may have changed. */
export type TaskReads = ElectronPort<'getTaskList' | 'onRecordsChanged'>
/** Changing shared state on the server (a new task, an action on one). */
export type TaskWrites = ElectronPort<'createTask' | 'actOnTask' | 'undoTaskAction'>
/** Setting or taking off a link between two records (the server decides which links may change). */
export type RecordLinkWrites = ElectronPort<'linkRecordToRecord' | 'unlinkRecordFromRecord'>
/** 「新しい〇〇にする」: making a 案件・プロジェクト (shared state on the server). */
export type BundleWrites = ElectronPort<'createBundle'>

/**
 * A 非公開 案件・プロジェクト (records.md "Private 案件・プロジェクト"): who may make one (the private-folder
 * rights: role and managed departments) and its private folder, made by the existing private-folder
 * route — a person's press only, never the chat.
 */
export type PrivateBundleWrites = ElectronPort<'getPrivateFolderCreateContext' | 'createPrivateFolder'>

export async function privateBundleRights(companyId: string, ports: PrivateBundleWrites = window.electronAPI): Promise<{ role: string; managedDepartmentIds: string[] } | null> {
  const r = await ports.getPrivateFolderCreateContext(companyId, '').catch(() => null)
  return r?.success ? { role: r.context.role, managedDepartmentIds: r.context.managedDepartmentIds } : null
}

/** Makes the private folder under `parent` ('' = the company root) with the first free name: its path, or the reason in words. */
export async function createPrivateBundleFolder(companyId: string, parent: string, names: string[], ports: ElectronPort<'createPrivateFolder'> = window.electronAPI): Promise<{ path: string; scopeId: string } | { error: string }> {
  for (const name of names) {
    const r = await ports.createPrivateFolder(companyId, { parentPath: parent, name }).catch(() => null)
    if (r?.success) return { path: r.path, scopeId: r.scopeId }
    if (r?.code !== 'FOLDER_NAME_UNAVAILABLE') return { error: r?.error || 'サーバーに接続できませんでした。' }
  }
  return { error: '同じ名前のフォルダがあるため作れませんでした。名前を変えてください。' }
}
/**
 * 「非公開にする」 on an existing 案件・プロジェクト (records.md "Making a 案件・プロジェクト private"): its own private
 * folder (as 「新しい〇〇にする」 makes one), the people it names added as participants, then the move.
 */
export type BundlePrivateWrites = ElectronPort<'makeBundlePrivatePlan' | 'createPrivateFolder' | 'getPrivateFolderMembers' | 'setPrivateFolderMembers' | 'makeBundlePrivate' | 'getRecordCard'>

/**
 * The move's refusals (4xx with the server's code): nothing was moved. Anything else — no answer, a 5xx, a
 * code not listed (NOT_PUBLIC: someone, maybe this very press, moved it) — is read again before acting.
 */
const MAKE_PRIVATE_REFUSED: ReadonlySet<string> = new Set([
  'VERSION_CONFLICT', 'VERSION_REQUIRED', 'BAD_REQUEST', 'FOLDER_NOT_PLACEABLE', 'LINKED_NOT_MOVABLE', 'LINKED_RECORDS_WIDER',
  'PARTICIPANTS_WIDER', 'NAMED_PERSON_CANNOT_READ', 'MAKE_PRIVATE_NOT_ALLOWED', 'MAKE_PRIVATE_NOT_FOR_TYPE', 'NOT_A_BUNDLE', 'NOT_ALLOWED',
])

const OFFLINE = 'サーバーに接続できませんでした。'

/**
 * Makes the 案件 `bundle` private. First the server's plan is asked again: refused, blocked or changed
 * meanwhile → nothing is made. Then its private folder in the plan's department (named after it), the
 * plan's people added as participants (the server already made the member and the department's managers
 * ones), then the server's move. A move refused after the folder was made puts the participants back as
 * the folder was made (the member and the managers only) and says, in words, that the empty folder is
 * left — the app cannot delete a private folder (owners / admins do, in the admin console).
 * null = done, else the reason in words.
 */
export async function makeExistingBundlePrivate(
  companyId: string, bundle: { id: string; title: string; version: number }, word: string,
  ports: BundlePrivateWrites = window.electronAPI,
): Promise<string | null> {
  const plan = await ports.makeBundlePrivatePlan(companyId, bundle.id).catch(() => null)
  if (!plan?.success) return plan?.error || OFFLINE
  const offer = plan.offer
  if (offer.blocked) return `つながっているやることや記録の中に、あなたからは見える範囲を変えられないものがあるため、非公開にできません。管理者に相談してください。`
  if (offer.version !== bundle.version) return `ほかの人が先にこの${word}を変えました。画面を開き直してから、もう一度お試しください。`
  const made = await createPrivateBundleFolder(companyId, offer.parent, privateBundleFolderNames(bundle.title, word), ports)
  if ('error' in made) return made.error
  const left = (why: string, restored: boolean) => `非公開にできませんでした。${why}\n作りかけた非公開のフォルダ「${made.path}」は、中身がないまま残っています（見られるのはあなたと部署の管理役・管理者だけです）。要らなければ管理者に消してもらってください。${restored ? '' : 'このフォルダに足した人を外せなかったので、管理者に相談してください。'}`
  const first = await ports.getPrivateFolderMembers(companyId, made.scopeId).catch(() => null)
  if (!first?.success) return left(first?.error || OFFLINE, true)
  const named = first.members.filter(m => m.via === 'rule')
  const before = { viewers: named.map(m => m.userId), editors: named.filter(m => m.canWrite).map(m => m.userId) }
  const people = offer.people.map(p => p.id)
  const added = people.some(id => !before.viewers.includes(id))
  if (added) {
    const set = await ports.setPrivateFolderMembers(companyId, made.scopeId, {
      viewers: [...new Set([...before.viewers, ...people])], editors: [...new Set([...before.editors, ...people])],
    }).catch(() => null)
    if (!set?.success) return left(set?.error || OFFLINE, true)
  }
  const r = await ports.makeBundlePrivate(companyId, bundle.id, made.path, offer.version).catch(() => null)
  if (r?.success) return null
  // Refused for sure (the server's own answer): nobody but who the folder was made for keeps it.
  const takeBack = async () => !added || (await ports.setPrivateFolderMembers(companyId, made.scopeId, before).catch(() => null))?.success === true
  if (r && MAKE_PRIVATE_REFUSED.has(r.code ?? '')) return left(r.error, await takeBack())
  // No answer, or one that does not say: the move may have been made. Read where the 案件 is now.
  const now = await ports.getRecordCard(companyId, bundle.id).catch(() => null)
  if (now?.success && now.card.privateFolder?.path === made.path) return null
  if (now?.success && !now.card.privateFolder) return left(r?.error || OFFLINE, await takeBack())
  return `うまくいったかどうか分かりませんでした（サーバーの返事が届きませんでした）。何も変えていません。この${word}の画面を開き直して、見られる人を確かめてください。`
}


/** One task's card, and the AI's proposals (案) of a meeting for 「議事録を確認する」. */
export type TaskCardReads = ElectronPort<'getTaskCard' | 'getTaskProposals'>
/** Linking a company file to a task, or taking the link away (the server checks both sides). */
export type TaskFileWrites = ElectronPort<'linkFileToTask' | 'unlinkFileFromTask'>
/** The company's file names on this computer (downloaded folders only), for 「＋ファイルをつなぐ」. */
export type CompanyFileReads = ElectronPort<'gitListFiles'>
/** 「どのまとまりの会議ですか？」: the まとまり to choose from, and linking the chosen one (nothing goes outside). */
export type MeetingBundleReads = ElectronPort<'getBundleChoices'>
/** 「どの〇〇の会議ですか？」 of one meeting: the likely ones the server finds. */
export type LikelyBundleReads = ElectronPort<'getMeetingBundleQuestion'>
/** What each department makes as its 束ねるもの and the names (案件, 番組, the company's 「プロジェクト」). */
export type BundleKindReads = ElectronPort<'getBundleKinds'>
export type MeetingBundleWrites = ElectronPort<'linkMinutesBundle' | 'declineMinutesBundle'>
/** 「部署・全社に出す」: the member's owner-only record shown to a department's readers or the whole company (the server decides). */
export type TaskShareWrites = ElectronPort<'shareTask' | 'shareTaskToCompany' | 'shareTaskToBundle'>
/** Tags in use that fit a title: main asks a Haiku model through the company's key (only the title and the tags), else matches locally. */
export type TagSuggestionReads = ElectronPort<'suggestTaskTags'>
/** A run held for a person: 「もう一度」, or what the member found outside (the server records it). */
export type TaskRunWrites = ElectronPort<'retryTaskRun' | 'reconcileTaskRun'>

/**
 * Today's meetings of the member in `companyId`. A calendar that cannot be read
 * (no permission, the connection off) is `success: true` with an empty list and
 * `data.reason`; `success: false` only when the server could not answer.
 */
export function getCalendarToday(companyId: string, reads: CalendarReads = window.electronAPI, options?: { fresh?: boolean }): Promise<CalendarTodayResult> {
  return options?.fresh ? reads.getCalendarToday(companyId, { fresh: true }) : reads.getCalendarToday(companyId)
}

/** `fresh`: after the member's own change — main never answers it with a read that began before. */
export function getTaskList(companyId: string, reads: TaskReads = window.electronAPI, options?: { fresh?: boolean }): Promise<TaskListResult> {
  return options?.fresh ? reads.getTaskList(companyId, { fresh: true }) : reads.getTaskList(companyId)
}

/** The folded 「アーカイブ」: archived tasks, newest first, one page (20) from `cursor`. */
export type ArchiveReads = ElectronPort<'getArchivedTasks'>

export function getArchivedTasks(companyId: string, cursor: ArchiveCursor, reads: ArchiveReads = window.electronAPI): Promise<ArchivedTasksResult> {
  return reads.getArchivedTasks(companyId, cursor)
}

/**
 * `listener` hears that this company's records — and so 「あなたの番」 — may have changed:
 * `records:changed` comes at once when the member's own AI wrote a record, once per burst of the
 * push channel's records signals, and when main's own look (the title bar's watcher, the received
 * minutes) found the turn changed without a signal. A change of the notices alone
 * (`notifications:changed`) is the title bar's and never re-reads the list. This only listens.
 */
export function onTasksMayHaveChanged(companyId: string, listener: () => void, reads: TaskReads = window.electronAPI): () => void {
  return reads.onRecordsChanged?.((change: { companyId: string }) => { if (change.companyId === companyId) listener() }) ?? (() => {})
}

export function createTask(companyId: string, input: TaskCreateInput, writes: TaskWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.createTask(companyId, input)
}

export function actOnTask(companyId: string, recordId: string, input: TaskActInput, writes: TaskWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.actOnTask(companyId, recordId, input)
}

export function getTaskCard(companyId: string, recordId: string, reads: TaskCardReads = window.electronAPI): Promise<TaskCardResult> {
  return reads.getTaskCard(companyId, recordId)
}

export function retryTaskRun(companyId: string, runId: string, writes: TaskRunWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.retryTaskRun(companyId, runId)
}

export function reconcileTaskRun(companyId: string, runId: string, key: string, done: boolean, seen: string, writes: TaskRunWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.reconcileTaskRun(companyId, runId, key, done, seen)
}

/** `companyPath`: inside the company folder (`営業/見積.xlsx`), never a local path. */
export function linkFileToTask(companyId: string, recordId: string, companyPath: string, expectedVersion: number, writes: TaskFileWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.linkFileToTask(companyId, recordId, companyPath, expectedVersion)
}

export function unlinkFileFromTask(companyId: string, recordId: string, companyPath: string, expectedVersion: number, writes: TaskFileWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.unlinkFileFromTask(companyId, recordId, companyPath, expectedVersion)
}

/** Whether a linked file inside a `.personal/` folder (never synced) is on this computer. */
export type PersonalFileReads = ElectronPort<'exists'>

export function fileIsHere(absPath: string, reads: PersonalFileReads = window.electronAPI): Promise<boolean> {
  return reads.exists(absPath)
}

/** Company-relative paths of the files on this computer. */
export function listCompanyFiles(rootPath: string, reads: CompanyFileReads = window.electronAPI) {
  return reads.gitListFiles(rootPath, '')
}

export function getBundleKinds(companyId: string, reads: BundleKindReads = window.electronAPI): Promise<BundleKindsAnswer> {
  return reads.getBundleKinds(companyId)
}

export function getBundleChoices(companyId: string, text?: string, reads: MeetingBundleReads = window.electronAPI): Promise<BundleChoicesResult> {
  return reads.getBundleChoices(companyId, text)
}

export async function getLikelyBundles(companyId: string, meetingId: string, reads: LikelyBundleReads = window.electronAPI): Promise<BundleChoice[]> {
  const r = await reads.getMeetingBundleQuestion(companyId, meetingId)
  return r?.success ? r.likely ?? [] : []
}

/** `onlyWhileUnlinked`: an answer to a question read earlier — never over a まとまり linked meanwhile. */
export function linkMeetingBundle(companyId: string, meetingId: string, bundleId: string, opts?: { onlyWhileUnlinked: true }, writes: MeetingBundleWrites = window.electronAPI) {
  return writes.linkMinutesBundle(companyId, meetingId, bundleId, opts)
}

/** 「まとまりはない（社内の会議など）」: the server closes the question for good (no AI turn). */
export function declineMeetingBundle(companyId: string, meetingId: string, writes: MeetingBundleWrites = window.electronAPI) {
  return writes.declineMinutesBundle(companyId, meetingId)
}

/** `folder`: a department folder as the company names it (`営業`). Never undone. */
export function shareTaskToFolder(companyId: string, recordId: string, folder: string, expectedVersion: number, writes: TaskShareWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.shareTask(companyId, recordId, folder, expectedVersion)
}

/** 「全社に出す」: shown to the whole company, said on purpose (the server refuses a やること wider than its まとまり). Never undone. */
export function shareTaskToCompany(companyId: string, recordId: string, expectedVersion: number, writes: TaskShareWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.shareTaskToCompany(companyId, recordId, expectedVersion)
}

/** ［〇〇の人に見せる］: shown to the people of the 案件・プロジェクト it belongs to (the server finds where that is). */
export function shareTaskToBundle(companyId: string, recordId: string, expectedVersion: number, writes: TaskShareWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.shareTaskToBundle(companyId, recordId, expectedVersion)
}

/** Only suggestions: the member chooses. Never fails (no AI → the app's own matching). */
export function suggestTaskTags(companyId: string, title: string, tagsInUse: string[], reads: TagSuggestionReads = window.electronAPI): Promise<TagSuggestions> {
  return reads.suggestTaskTags(companyId, title, tagsInUse)
}

/** 「取り消す」 right after the member's own action: undoes ledger `version` (the server decides). */
export function undoTaskAction(companyId: string, recordId: string, version: number, expectedVersion: number, writes: TaskWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.undoTaskAction(companyId, recordId, version, expectedVersion)
}

/** Links `recordId` to another record (`link` names it there; a `one` link is replaced), or takes that link off. */
export function setRecordLink(companyId: string, recordId: string, input: RecordLinkInput, remove: boolean, writes: RecordLinkWrites = window.electronAPI): Promise<TaskWriteResult> {
  return remove ? writes.unlinkRecordFromRecord(companyId, recordId, input) : writes.linkRecordToRecord(companyId, recordId, input)
}

/** The AI's proposals (案) from one meeting, proposed and put away. */
export function getTaskProposals(companyId: string, meetingId: string, reads: TaskCardReads = window.electronAPI): Promise<TaskProposalsResult> {
  return reads.getTaskProposals(companyId, meetingId)
}

/** A new 案件・プロジェクト of the department's kind, the member its 責任者; answers its id. */
export function createBundle(companyId: string, input: BundleCreateInput, writes: BundleWrites = window.electronAPI): Promise<TaskWriteResult> {
  return writes.createBundle(companyId, input)
}
