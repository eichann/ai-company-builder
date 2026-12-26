// The new 受け箱's slot (notifications.md "The new 受け箱"): its one switch, and what the screen draws while it is on.
// AppShell reaches this feature only here; the feature uses today's parts (the inbox's list, the cards, the task list)
// through what AppShell hands in, and none of them knows this one (architecture-boundaries.test.ts).
import { useMemo, useState, type ReactNode } from 'react'
import { withAccessRows, withQuestionRows, withSetRows, decideOpenOf, decideRecordIds, noticeOpenOf, type DecideOpen, decideTakesHanded, fallsBackToToday, meetingsAskedOn, rowMarksOf, type DecideRow, type RowMark } from '../../../../shared/decide-inbox'
import type { NoticesState } from '../../../../shared/notifications-app'
import { runCommand } from '../../../shared/commands/commands'
import { useWorkThrough } from '../../../shared/hooks/useWorkThrough'
import { DecideInbox, type DecideTab } from '../components/DecideInbox'
import { useDecideState } from './useDecideState'
import { useAiDone } from './useAiDone'
import { AiDoneList } from '../components/AiDoneList'
import { putBackAiDone, undoNeedsReply } from '../api'
import { readNewInbox, writeNewInbox } from '../newInboxSwitch'

/** ↑ ↓ over 決めること (shared/lib/workThrough.ts). */
export const DECIDE_WORK_KEY = 'decide'

interface DecideSlotInput {
  companyId: string | undefined
  /** The company's notices as today's 受け箱 reads them: the 「サイトを使えるようにする」 requests waiting for the member are rows here. */
  notices: NoticesState
  /** This PC's storage (absent in a preview that keeps nothing). */
  store?: Storage
  /** A record's card in the middle (a やること, a 返事のお願い…), as the inbox opens one. */
  onOpenRecord: (recordId: string) => void
  /** The record shown in the middle now (its row is marked). */
  activeRecordId: string | null
  /** Drawn under 決めること's list (AppShell hands in the member's outside works, usability memo 67). */
  belowList?: () => ReactNode
  /**
   * The member turned やること off (「使う記録」, the server's `show`): the new 受け箱 is used whatever this PC's switch says
   * (12/11: no way back to today's screens then), and 決めること asks 頼まれごと too (`?include=handed`).
   */
  tasksOff?: boolean
}

const NO_MEETINGS: ReadonlySet<string> = new Set()

export interface DecideSlot {
  /** A clicked Mac notification's record: its card, as a row of 決めること about it would open it. */
  openNoticed: (recordId: string) => void
  /** Opens the first row of 決めること, when that tab shows one (the member opened 受け箱 with nothing in the middle). */
  openFirst: () => void
  /** The meetings whose question is asked here now: nowhere else in 受け箱. */
  asksMeetings: ReadonlySet<string>
  /** The question this work waits for with the member, for the top of its page. */
  questionOn: (recordId: string) => string | undefined
  /** The new screens are drawn now: the switch on, and a server that has 決めること for the member. */
  on: boolean
  /** The member's menu's one item (あなたの丸 → 「表示・言語」); absent where it does nothing (no company, or やること off). */
  menu?: { on: boolean; toggle: () => void }
  /**
   * 頼まれごと have their place in 決めること (it answered `?include=handed`): only then may やること be left out of the
   * screen. False on an older server or before the first answer, so nothing asked of the member is missed.
   */
  takesHanded?: boolean
  /**
   * While on: 受け箱's one count, 決めること's total (memo 60) — the strip's mark, the 決めること tab and the title bar's ［受け箱］
   * (AppShell hands it to the inbox slot) all show this number.
   */
  count?: number
  /** For the やること list while on: ⑦'s marks by record id (引き受け待ち is 決めること's ③ then). */
  taskList?: { marks: ReadonlyMap<string, RowMark> }
  /**
   * The records and requests 決めること shows (and the contacts its rows open), while on: today's 受け箱 under 「お知らせ」 leaves them out
   * (AppShell hands them to the inbox slot), so one thing is in one place. Absent: today's 受け箱 whole.
   */
  shownHere?: ReadonlySet<string>
  /**
   * 受け箱's list column and its mark in the strip while on, around today's 受け箱 place (the inbox slot's): drawn under
   * 「お知らせ」, its two counts beside the tab, its top (気づき, とまり) once above both tabs. Absent: today's place as it is.
   */
  placeFor?: (today: TodayPlace) => { mark?: ReactNode; render: () => ReactNode }
}

/** Today's 受け箱 place as the inbox slot hands it. */
export interface TodayPlace {
  title: string
  mark?: ReactNode
  render: () => ReactNode
  /** What sits at the top of today's 受け箱 (気づき and とまり), drawn once above both tabs so it is the same in each. */
  top?: () => ReactNode
  /** A meeting's question under its row (`DecideInbox`'s). */
  meetingQuestion?: (meetingId: string, open: boolean) => ReactNode
}

const COUNT = 'rounded-full bg-selected-bg px-1.5 text-caption font-strong tabular-nums text-selected-text'

export function useDecideSlot({ companyId, notices, store, onOpenRecord, activeRecordId, belowList, tasksOff = false }: DecideSlotInput): DecideSlot {
  // AppShell is keyed by company: the switch is read once for the company on screen.
  const [switchOn, setSwitchOn] = useState(() => readNewInbox(store, companyId))
  const [tab, setTab] = useState<DecideTab>('decide')
  const [shownKey, setShownKey] = useState<string | null>(null)
  const reading = (switchOn || tasksOff) && !!companyId
  const read = useDecideState(companyId, reading, tasksOff)
  // The list as drawn: one set still to press is one row (what is left out elsewhere still names each of its items).
  const state = useMemo(() => withAccessRows(withQuestionRows(withSetRows(read)), notices), [read, notices])
  // An older server, or no 決めること for the member here: today's 受け箱 and やること, without a word.
  const on = reading && !fallsBackToToday(state)
  const aiDone = useAiDone(companyId, on)
  const marks = useMemo(() => rowMarksOf(read), [read])
  const shownHere = useMemo(() => decideRecordIds(withAccessRows(read, notices)), [read, notices])
  const asksMeetings = useMemo(() => meetingsAskedOn(state), [state])
  const items = state.status === 'ready' ? state.answer.items : []
  const itemOf = (key: string) => items.find(i => i.key === key)

  // A row opens the card today's screens open for it: an approval or a 連絡 in the inbox's card tab, else the record's
  // card in the middle (records.md: the server decides every press there).
  const show = (where: DecideOpen) => {
    if ('card' in where) void runCommand('card.open', { kind: where.card, id: where.id }).catch(() => {})
    else onOpenRecord(where.record)
  }
  const open = (key: string) => {
    const item = itemOf(key)
    if (!item) return
    setShownKey(key)
    show(decideOpenOf(item))
  }
  const shownItem = shownKey ? itemOf(shownKey) : undefined
  // The row shown: the one opened last while its record is still the one in the middle (or its card was opened).
  const shownAt = shownItem && decideOpenOf(shownItem)
  const currentKey = shownItem && shownAt && ('card' in shownAt || shownAt.record === activeRecordId) ? shownItem.key : null
  const work = useWorkThrough({ listKey: DECIDE_WORK_KEY, shownId: currentKey, open })

  const menu = companyId && !tasksOff ? {
    on: switchOn,
    toggle: () => { writeNewInbox(store, companyId, !switchOn); setSwitchOn(!switchOn) },
  } : undefined
  const openNoticed = (recordId: string) => {
    const where = noticeOpenOf(read, recordId)
    // Its row, when there is one, is marked as the one shown.
    const row = items.find(i => JSON.stringify(decideOpenOf(i)) === JSON.stringify(where))
    if (row) open(row.key)
    else show(where)
  }
  if (!on) return { on: false, menu, asksMeetings: NO_MEETINGS, questionOn: () => undefined, openNoticed, openFirst: () => {} }
  const count = state.status === 'ready' ? state.answer.total : 0
  // やること off and left out of the screen (決めること takes 頼まれごと): no row names it.
  const tasksHidden = tasksOff && decideTakesHanded(state)
  return {
    openNoticed, openFirst: () => { if (tab === 'decide' && items.length > 0) open(items[0].key) },
    on, menu, count, takesHanded: tasksHidden, asksMeetings,
    questionOn: recordId => (state.status === 'ready' ? state.answer.questions?.waiting.find(q => q.recordId === recordId)?.id : undefined),
    taskList: { marks },
    shownHere,
    placeFor: today => ({
      mark: count > 0 ? <span data-decide-count className={COUNT}>{count > 99 ? '99+' : count}</span> : undefined,
      render: () => (
        <DecideInbox title={today.title} tab={tab} onTab={setTab} state={state} noticesMark={today.mark} notices={today.render} top={today.top?.()}
          listKey={DECIDE_WORK_KEY} currentKey={currentKey} onOpen={(item: DecideRow) => work.show(item.key)} onOpenAway={onOpenRecord} below={belowList?.()} tasksHidden={tasksHidden} meetingQuestion={today.meetingQuestion}
          aiDone={<AiDoneList state={aiDone.state}
            onOpen={item => { void runCommand('card.open', { kind: 'contact', id: item.recordId }).catch(() => {}) }}
            onPutBack={async item => {
              if (!companyId) return { ok: false, words: '戻せませんでした。' }
              const r = await putBackAiDone(companyId, item)
              aiDone.reload()
              return r
            }}
            onUndo={async done => (companyId ? undoNeedsReply(companyId, done) : '取り消せませんでした。')} />} />
      ),
    }),
  }
}
