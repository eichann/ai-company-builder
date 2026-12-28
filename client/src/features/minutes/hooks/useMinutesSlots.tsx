// What the minutes feature puts on the main screen (minutes.md "The app", "Meetings for their
// attendees"): AppShell places these parts and knows nothing else of minutes.
import { useMemo, useState } from 'react'
import type { AiTurnItemsView } from '../../../../shared/ai-turns'
import type { MeetingArrivalView, MinutesNotice } from '../../../../shared/minutes-app'
import { meetingNewsOfTurn, meetingTurns, type MeetingNewsRow, type RowButton } from '../../../../shared/notifications-app'
import type { TaskListItem } from '../../../../shared/tasks'
import type { CompanyFeatures } from '../../../../../shared/core/features'
import { skipMinutes } from '../api'
import { meetingRecordRows, meetingRecordsShown, mergeMeetingRows } from '../model'
import { MEETING_RECORDS_DESTINATION } from '../destinations'
import { MeetingRecordsList } from '../components/MeetingRecordsList'
import { startMinutesReading } from '../startReading'
import { useMeetingArrivals } from './useMeetingArrivals'
import { useMeetingInboxRows } from './useMeetingInboxRows'
import { useMinutesNotices } from './useMinutesNotices'

const NO_NOTICES: readonly MinutesNotice[] = []
const NO_ARRIVALS: readonly MeetingArrivalView[] = []

interface Args {
  companyId: string | undefined
  features: CompanyFeatures
  taskItems: readonly TaskListItem[]
  reloadTasks: () => void
  /** Where each waiting record stands with the automatic 「AI の番」 (the chat's runner reports it). */
  aiTurnItems: AiTurnItemsView | null
  /** The task list shows for the department on screen: then its meetings wait there, not in the title bar. */
  tasksShown: boolean
  /** The department's kind's name (「案件」): the questions never say 「まとまり」. */
  bundleWord: string
  openRecord: (recordId: string) => void
  /** Records are on for the company (the task list's answer; true while it is not read yet). */
  recordsOn: boolean
  /** ［表で見る］ in 「会議の記録」: 「記録の一覧」 of meetings (the records-table feature's, handed in). */
  showMeetingTable: () => void
  /**
   * The member sees 会議 (「画面に出す物」, the server's `show`; true when not answered). Not shown — 画面に出さずに読む or off —:
   * no meeting rows in the inbox, no 今日の予定; what is read keeps being read (the server's `runs`).
   */
  shown?: boolean
  /** The meetings whose question 決めること asks on its own row: their rows here say what happened, and ask nothing. */
  askedElsewhere?: ReadonlySet<string>
}

export function useMinutesSlots({ companyId, features, taskItems, reloadTasks, aiTurnItems, tasksShown, bundleWord, openRecord, recordsOn, showMeetingTable, shown = true, askedElsewhere }: Args) {
  // Received minutes: main checks while Google may read the member's minutes; the
  // AI turn runner reads them, the task list shows them in 「AI の番」.
  const minutes = useMinutesNotices(companyId)
  // 「議事録が届きました」 (meetings for their attendees): the banner on やること; what the member asked to be read runs even with 自動で進める off.
  const meetings = useMeetingArrivals(companyId)
  const askedMeetings = useMemo(() => new Set(meetings.arrivals.items.filter(m => m.byYou && m.status === 'asked').map(m => m.recordId)), [meetings.arrivals])
  const aiTurnMinutes = useMemo(() => minutes.available ? minutes.notices : NO_NOTICES, [minutes.available, minutes.notices])
  // 「どのまとまりの会議ですか？」 answered on a row or on 「議事録を確認する」: what the row says since (meeting → the まとまり's name;
  // null: 〇〇はない).
  const [linkedTo, setLinkedTo] = useState<ReadonlyMap<string, string | null>>(new Map())
  // Bumped then, so an open meeting card reads again.
  const [bundleRev, setBundleRev] = useState(0)

  // 「議事録が届きました」 only while 会議と議事録 is on (the server answers none while it is off, too).
  const arrivalsShown = meetings.arrivals.available && features.meetings
  const changed = () => { meetings.reload(); reloadTasks() }
  const readMinutes = (recordId: string) => { const notice = minutes.notices.find(n => n.id === recordId); if (notice) startMinutesReading(notice, features) }

  // 「議事録が届きました」 (owner decision 2026-11-26): rows of the inbox, no banner on やること any more.
  const arrivalRows = useMeetingInboxRows({ companyId: companyId ?? '', items: companyId && arrivalsShown ? meetings.arrivals.items : NO_ARRIVALS,
    aiTurns: aiTurnItems, decisionsOn: features.decisions, onView: m => openRecord(m.id), onChanged: changed })

  const taskListActions = companyId && minutes.available && features.meetings ? {
    read: readMinutes,
    skip: async (recordId: string) => { const r = await skipMinutes(companyId, recordId); return r && !r.success ? r.error : null },
  } : undefined

  // The question of a read meeting is on its inbox row, whatever the department shows; the received minutes are rows only
  // where there is no task list for them.
  const listMeetings = !companyId ? [] : meetingTurns(taskItems, aiTurnItems?.items ?? [], bundleWord).filter(m => !tasksShown || m.kind === 'bundle')
  const turnRows: MeetingNewsRow[] = !companyId ? [] : listMeetings.map(m => {
    const actions: RowButton[] = []
    if (m.kind === 'minutes' && m.ai?.state !== 'running' && minutes.available && taskItems.find(i => i.id === m.id)?.state === 'received') {
      actions.push({ label: '自分で読み取る', run: () => readMinutes(m.id) })
      actions.push({ label: '今は読まない', run: () => void skipMinutes(companyId, m.id).then(() => reloadTasks()) })
    }
    if (m.ai?.canRetry) actions.push({ label: 'もう一度', run: () => aiTurnItems?.retry(m.id) })
    if (m.ai?.canHand) actions.push({ label: '人に渡す', run: () => aiTurnItems?.handOver(m.id) })
    return { ...meetingNewsOfTurn(m), actions }
  })
  // One meeting is one row (owner: 「同じ会議が受け箱に2行出ない」): the arrival's row, a stop from the list winning its look.
  const inboxMeetings = (shown ? mergeMeetingRows(arrivalRows.rows, turnRows) : [])
    .map((r): MeetingNewsRow => {
      if (!r.asks || !askedElsewhere?.has(r.id)) return r
      return { ...r, asks: undefined, ...(r.stage === 'ask' ? { stage: 'read', seen: true } : {}) }
    })
    .map(r => { const to = r.stage === 'read' && linkedTo.get(r.id); return to ? { ...r, line: `「${to}」につなぎました` } : r })
  // 「会議の記録」 (the destination frame's list column): the same arrivals, newest first.
  const recordRows = useMemo(() => meetingRecordRows(meetings.arrivals.items), [meetings.arrivals])
  const recordsShown = !!companyId && meetingRecordsShown({ recordsOn, meetingsOn: features.meetings, read: meetings.read, available: meetings.arrivals.available })

  return {
    /** 「今日の予定」 beside やること / 確かめること: 会議と議事録 is used by the company and shown to the member. */
    calendarShown: features.meetings && shown,
    /** The runner's queue: the received minutes, and the meetings the member asked to be read. */
    aiTurnMinutes,
    askedMeetings,
    taskListActions,
    /** The meetings as the inbox's rows (each with its buttons), `inboxMeetingSeen` for a finished one looked at on this PC. */
    inboxMeetings,
    inboxMeetingSeen: arrivalRows.markSeen,
    /** ［読まない］'s 「元に戻す」 and the auto-read suggestion (AppShell places the toast, the inbox the suggestion). */
    meetingToast: arrivalRows.toast,
    meetingSuggestion: arrivalRows.suggestion,
    /** Something on a meeting changed (its card): the arrivals and the task list read again. */
    changed,
    /** A meeting's card is drawn again after a まとまり was chosen for it. */
    cardKey: (recordId: string) => recordId.startsWith('meeting-') || recordId.startsWith('minutes-') ? `${recordId}:${bundleRev}` : recordId,
    /** What a meeting's question was answered with on this screen (undefined: not answered here; null: 〇〇はない). */
    answeredWith: (meetingId: string) => linkedTo.get(meetingId),
    /** The question was answered away from the meeting's card (`title`: linked to it; null: 〇〇はない). */
    questionAnswered: (meetingId: string, title: string | null) => {
      setLinkedTo(m => new Map(m).set(meetingId, title))
      setBundleRev(n => n + 1)
      reloadTasks()
    },
    /**
     * 「会議の記録」: its declaration, whether it has a place — none while the member does not see 会議 (「画面に出す物」; the
     * frame only orders) — and its list (a row opens the meeting in a tab).
     */
    meetingRecords: {
      destination: MEETING_RECORDS_DESTINATION,
      shown: recordsShown && shown,
      list: (activeRecordId: string | null) => (
        <MeetingRecordsList rows={recordsShown ? recordRows : []} loading={!meetings.read} activeRecordId={activeRecordId} onOpen={openRecord} onShowTable={showMeetingTable} />
      ),
    },
  }
}
