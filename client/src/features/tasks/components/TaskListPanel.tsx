// Over ~300 lines on purpose: every press of the list (☑, 引き受ける, まとまり, 期限切れ's まとめて直す) shares its busy and
// message state and the list's reload; split, each would need them handed back.
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { CaretDown, CaretRight, Briefcase, Table } from '@phosphor-icons/react'
import type { AiTurnItemsView } from '../../../../shared/ai-turns'
import { meetingBundleWords, type TaskActInput, type TaskCreateInput, type TaskListData, type TaskListItem } from '../../../../shared/tasks'
import { useInterval } from '../../../shared/hooks/useInterval'
import { actOnTask, createTask, declineMeetingBundle, linkMeetingBundle, undoTaskAction } from '../api'
import { useLinkDrop } from '../../../shared/hooks/useLinkDrop'
import { LinkDropNotice } from '../../../shared/ui/LinkDropNotice'
import { NEXT_STEP } from '../../../../shared/thing-words'
import { useCalendarToday } from '../hooks/useCalendarToday'
import { bundleListWord, companyNow, departmentBundleKind, dueText, filterByTag, listEvents, listRows, listSections, nextMondayDue, tagCounts, turnSectionsForNewInbox, workOrder, type RequestPlace, type ListGroup, type ListMode, type ListRow, type ListSection } from '../model'
import type { RowMark } from '../../../../shared/decide-inbox'
import { commandArea } from '../../../shared/commands/commands'
import { workListRef } from '../../../shared/lib/workThrough'
import { WorkThroughNotice } from '../../../shared/ui/WorkThrough'
import { OverdueFix, type OverdueDone } from './OverdueFix'
import { CALM } from '../../../../shared/thing-words'
import { ThingIcon } from '../../../shared/ui/ThingIcon'
import { ArchiveSection } from './ArchiveSection'
import { BundleChooser } from './BundleChooser'
import { QuickAdd } from './QuickAdd'
import { EventRow, TaskRow } from './TaskRow'

/** The list's name for working through it (shared/lib/workThrough.ts): AppShell shows its items in the middle. */
export const TASK_LIST_WORK_KEY = 'tasks'

const HEADER = 'mb-1 flex w-full items-center gap-1.5 px-2.5 text-caption font-semibold text-gray-500 dark:text-zinc-400'

interface Props {
  companyId: string
  /** The member's company folder (a dragged file's path is named inside it for the server). */
  rootPath: string
  list: { data: TaskListData | null; error: string | null; reload: () => void }
  /** The automatic 「AI の番」's view of each record it holds (the chat's runner), when known. */
  aiTurns: AiTurnItemsView | null
  /** The record whose tab the middle shows (its row is marked). */
  activeRecordId?: string | null
  /** A row opens its record in a tab in the middle, where files open too (AppShell: `record.open`). */
  onOpen: (recordId: string) => void
  /**
   * A received meeting the AI has not started (stopped, or no Claude Code): the member reads it in a
   * consultation themselves, or puts it aside. Absent where the company reads no minutes.
   */
  meetingActions?: { read: (recordId: string) => void; skip: (recordId: string) => Promise<string | null> }
  /**
   * Where a task asked of someone from the one line is shown (`askPlaceOf`: the home department, or asked of the member
   * while they belong nowhere or 所属 is not readable — never 全社). Absent = asked of the member, with no department.
   */
  askPlace?: RequestPlace
  /** A meeting's まとまり was linked from the list: what was prepared for the meeting is shown next (AppShell). */
  onMeetingLinked?: (meetingId: string) => void
  /** 「相談する」 on a task row (AppShell: `chat.consultAbout`). */
  onConsult?: (task: { id: string; title: string }) => void
  /**
   * A task the member completed with its ☑ here (owner FB #15), or a 来た連絡 they checked as 済んだ
   * (owner FB #20): AppShell closes its tab in the middle and its automatic consultations (as the card's
   * own end button does, owner FB #29). Not for 見てもらう, やり直す or 元に戻す. `undo` takes the press back (the
   * refusal's words, or null): working through the list, the next item takes its place with 取り消す.
   */
  onCompleted?: (recordId: string, undo: () => Promise<string | null>) => void
  /** 「今日の予定」 belongs to 会議と議事録 (owner decision 2026-11-07): off, no meeting is read or mixed in. */
  showCalendar?: boolean
  /** A company without the shared folder: a file dropped on a row is linked as the member's own (あなただけ). */
  localFiles?: boolean
  /** ［表で見る］: 「記録の一覧」 in the middle (AppShell; absent = no button). */
  onShowTable?: () => void
  /**
   * The new 受け箱 is on (AppShell; tasks-ui.md "The list with the new 受け箱"): 番ごと is 自分の番 / 待っている / 終わった in
   * one-line rows, without 引き受け待ち; `marks` are ⑦'s, by record id. Absent = today's list exactly.
   */
  newInbox?: { marks: ReadonlyMap<string, RowMark> }
}

const NO_ASK_PLACE: RequestPlace = { kind: 'ask', choices: [] }
const ASK_PLACE_WAITING = 'あなたの部署を確かめています。少しあとで、もう一度頼んでください。'
const ASK_PLACE_MISSING = 'どの部署の人に見せるかを選んでから頼んでください。'
const GROUP_TITLE: Record<ListGroup, string> = { mine: '自分の番', waiting: '待っている', done: '終わった' }
const GROUP_HEAD = 'flex w-full items-center gap-1.5 px-2.5 pb-0.5 text-small font-semibold text-text'

/** The task list tab (やること): the list; an item opens in a tab in the middle (records and files share the tabs). */
export function TaskListPanel({ companyId, rootPath, list, aiTurns, activeRecordId = null, onOpen, meetingActions, onMeetingLinked, onConsult, askPlace = NO_ASK_PLACE, onCompleted, showCalendar = true, localFiles = false, onShowTable, newInbox }: Props) {
  const [choosing, setChoosing] = useState<TaskListItem | null>(null)
  const [mode, setMode] = useState<ListMode>('turn')
  const [tag, setTag] = useState<string | null>(null)
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [overdueDone, setOverdueDone] = useState<OverdueDone | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  useInterval(() => setNowMs(Date.now()), 60_000)
  const now = useMemo(() => companyNow(nowMs), [nowMs])
  const calendar = useCalendarToday(showCalendar ? companyId : undefined)

  const items = useMemo(() => list.data?.items ?? [], [list.data])
  const tags = useMemo(() => tagCounts(items), [items])
  const shownTag = tag !== null && tags.some(t => t.tag === tag) ? tag : null
  const events = useMemo(() => (shownTag === null ? listEvents(calendar?.events ?? [], now) : []), [calendar, now, shownTag])
  const kinds = list.data?.bundleKinds
  // The one line's ［〇〇］: what the department on screen makes (全社: the company's own kind).
  const askFolder = askPlace.kind === 'department' ? askPlace.folder : null
  const deptKind = departmentBundleKind(kinds, askFolder)
  // 「どの〇〇の会議ですか？」 in the department's kind's name (never 「まとまり」).
  const meetingWords = meetingBundleWords(deptKind?.name ?? 'プロジェクト')
  // 「〇〇ごと」: the kinds in the member's list; with none linked, the department on screen's kind.
  const bundleWord = useMemo(() => bundleListWord(items, deptKind?.name ?? kinds?.core.name), [items, deptKind, kinds])
  const marks = newInbox?.marks
  const lines = !!newInbox && mode === 'turn'
  const sections = useMemo(() => (lines && marks
    ? turnSectionsForNewInbox(filterByTag(items, shownTag), events, now, marks)
    : listSections(filterByTag(items, shownTag), events, mode, now, deptKind?.name ?? kinds?.core.name)), [lines, marks, items, events, mode, now, shownTag, deptKind, kinds])
  // What ↑ ↓ go over and 「3 / 11」 counts: the rows on screen (tasks-ui.md "Working through a list").
  const order = useMemo(() => workOrder(sections, key => unfolded[key] === true), [sections, unfolded])
  const aiOf = (id: string) => aiTurns?.items.find(i => i.recordId === id) ?? null

  /** True when every step went through. */
  const run = async (item: TaskListItem, steps: Array<Omit<TaskActInput, 'expectedVersion'>>): Promise<boolean> => {
    setBusy(item.id)
    setMessage(null)
    try {
      let version = item.version
      for (const step of steps) {
        const r = await actOnTask(companyId, item.id, { ...step, expectedVersion: version })
        if (!r.success) { setMessage(r.error); return false }
        version += 1
      }
      return true
    } finally {
      setBusy(null)
      list.reload()
    }
  }
  const undoOne = async (item: TaskListItem, version: number) => {
    setBusy(item.id)
    setMessage(null)
    try {
      const r = await undoTaskAction(companyId, item.id, version, item.version)
      if (!r.success) setMessage(r.error)
    } finally {
      setBusy(null)
      list.reload()
    }
  }
  // One press that ends the item: its tab goes too, and the undo is that one entry (the version after the one the list knows).
  const end = (item: TaskListItem, action: 'complete' | 'settle' | 'handle') => {
    const entry = item.version + 1
    const undo = async () => {
      const r = await undoTaskAction(companyId, item.id, entry, entry)
      list.reload()
      return r.success ? null : r.error
    }
    void run(item, [{ action }]).then(ok => { if (ok) onCompleted?.(item.id, undo) })
  }
  // ☑ (task v9): complete from any state but 準備中 — no made-up start; 確かめてから → 見てもらう; done → やり直す.
  const press = (item: TaskListItem) => {
    const c = item.check
    if (!c) return
    if (c.action === 'request_review') void run(item, [{ action: 'request_review', args: { reviewer: c.reviewer } }])
    // Checked off (a task's 完了, a 来た連絡's 済んだ — owner FB #20): its tab in the middle goes too
    // (owner FB #15); やり直す / 元に戻す do not bring it back.
    else if (c.action === 'complete' || c.action === 'settle') end(item, c.action)
    // A 来た連絡 closed today: 元に戻す is the undo of that 済んだ (the server refuses when something changed since).
    else if (c.action === 'undo') void undoOne(item, c.version)
    else void run(item, [{ action: c.action }])
  }
  // A file, folder, record or consultation dropped on a task row is linked to it (owner decision 2026-11-03).
  const linkDrop = useLinkDrop({ companyId, rootPath, targetWord: 'やること', localFiles, onChanged: list.reload })
  const yesBundle = async (item: TaskListItem, bundleId: string) => {
    setBusy(item.id)
    setMessage(null)
    try {
      const r = await linkMeetingBundle(companyId, item.id, bundleId)
      if (r?.success) onMeetingLinked?.(item.id)
      else setMessage(r?.error ?? 'できませんでした。')
    } finally {
      setBusy(null)
      list.reload()
    }
  }
  // 「まとまりはない（社内の会議など）」: the server closes the question for good; no AI turn follows.
  const noBundle = async (item: TaskListItem) => {
    setBusy(item.id)
    setMessage(null)
    try {
      const r = await declineMeetingBundle(companyId, item.id)
      if (!r.success) setMessage(r.error)
    } finally {
      setBusy(null)
      list.reload()
    }
  }
  // 「まとめて直す」 of 期限切れ: each item at the version the list knows; what went through can be put back in one press.
  const fixOverdue = async (items: readonly TaskListItem[], step: Omit<TaskActInput, 'expectedVersion'>, words: (n: number) => string) => {
    setBusy('overdue')
    setMessage(null)
    const done: Array<{ id: string; version: number }> = []
    let failure: string | null = null
    try {
      for (const item of items) {
        // A thrown call is a refusal too: what went through before it keeps its 元に戻す (independent review).
        const r = await actOnTask(companyId, item.id, { ...step, expectedVersion: item.version }).catch(() => ({ success: false as const, error: 'できませんでした。' }))
        if (r.success) { if (r.entryVersion !== undefined) done.push({ id: item.id, version: r.entryVersion }) } else failure = failure ?? r.error
      }
    } finally {
      setBusy(null)
      list.reload()
    }
    if (failure) setMessage(failure)
    if (done.length === 0) { setOverdueDone(null); return }
    setOverdueDone({
      text: words(done.length),
      undo: () => void (async () => {
        setBusy('overdue')
        let undoFailure: string | null = null
        try {
          for (const d of done) {
            const r = await undoTaskAction(companyId, d.id, d.version, d.version).catch(() => ({ success: false as const, error: 'できませんでした。' }))
            if (!r.success) undoFailure = undoFailure ?? r.error
          }
        } finally {
          setBusy(null)
          list.reload()
        }
        // Put back: the list shows it; a failure is said where the list's messages are.
        setOverdueDone(null)
        if (undoFailure) setMessage(undoFailure)
      })(),
    })
  }
  const moveOverdue = (items: readonly TaskListItem[], due: string | null) =>
    void fixOverdue(items, { action: 'set_due', args: { due } }, n => (due ? `${n} 件の期限を ${dueText(due, now)}にしました` : `${n} 件の期限を外しました（「いつか」へ）`))
  const dropOverdue = (item: TaskListItem) =>
    void fixOverdue([item], { action: 'cancel', note: '期限切れのため、やめました' }, () => `「${item.title}」をやめました（アーカイブ）`)
  const add = async (input: TaskCreateInput): Promise<string | null> => {
    // Asked of someone: shown to a department, never to 全社 by default (a 案件 chosen gives its own place).
    let asked = input
    if (input.assignee && !input.bundleId) {
      if (askPlace.kind === 'loading') return ASK_PLACE_WAITING
      // A company with no department at all: the company itself (no folder), known — not 所属 unread.
      const folder = askPlace.kind === 'department' ? askPlace.folder : askPlace.kind === 'company' ? null : input.folder
      if (askPlace.kind === 'company') asked = { ...input, folder: undefined }
      else if (!folder) return ASK_PLACE_MISSING
      else asked = { ...input, folder }
    } else if (input.assignee && askFolder) asked = { ...input, folder: askFolder }
    const r = await createTask(companyId, asked)
    if (!r.success) return r.error
    list.reload()
    return null
  }

  // What a drop on a row said, right under that row (a refusal fades after a few seconds).
  const dropNotice = (id: string) => linkDrop.notice && linkDrop.target === id
    ? <div key={`drop:${id}`} className="ml-7 mr-2 mb-1"><LinkDropNotice notice={linkDrop.notice} busy={linkDrop.busy} /></div>
    : null
  const row = (i: TaskListItem) => {
    const ai = i.turn === 'ai' ? aiOf(i.id) : null
    const extra: Array<{ label: string; run: () => void }> = []
    if (i.needsBundle) {
      // 「『…』の会議ですか？」: はい links the suggested one (the same link as choosing by hand).
      const s = i.suggestedBundle
      if (s) extra.push({ label: 'はい', run: () => void yesBundle(i, s.id) })
      extra.push({ label: s ? 'ちがう／選ぶ' : meetingWords.choose, run: () => setChoosing(i) })
      extra.push({ label: meetingWords.none, run: () => void noBundle(i) })
    }
    if (i.type === 'meeting' && i.turn === 'ai' && i.state === 'received' && meetingActions && ai?.state !== 'running') {
      extra.push({ label: '自分で読み取る', run: () => meetingActions.read(i.id) })
      extra.push({ label: '今は読まない', run: () => void meetingActions.skip(i.id).then(e => { setMessage(e); list.reload() }) })
    }
    // A 来た連絡 of the member's own the AI stopped on: ended here (［対応済みにする］), in place of 「人に渡す」, which left it listed.
    const endable = i.type === 'interaction' && i.personal && i.state === 'received' && (ai?.state === 'failed' || ai?.state === 'handed') && ai.canRetry
    if (endable) extra.push({ label: NEXT_STEP.handleMessage, run: () => end(i, 'handle') })
    return (
      <Fragment key={i.id}>
      <TaskRow
        item={i.needsBundle && !i.suggestedBundle ? { ...i, waitingFor: meetingWords.ask } : i} now={now} active={activeRecordId === i.id} ai={ai} busy={busy === i.id}
        onOpen={onOpen}
        onFinish={i.check ? () => press(i) : null}
        onAccept={i.turn === 'acceptance' && i.type === 'task' ? () => void run(i, [{ action: 'accept' }]) : null}
        onRetry={ai?.canRetry ? () => aiTurns?.retry(i.id) : null}
        onHand={ai?.canHand && !endable ? () => aiTurns?.handOver(i.id) : null}
        onDrop={i.type === 'task' && i.turn !== 'done' ? e => { setMessage(null); return linkDrop.drop(i.id, e) } : null}
        onConsult={i.type === 'task' && onConsult ? () => onConsult({ id: i.id, title: i.title }) : null}
        extra={extra}
        line={lines ? { mark: marks?.get(i.id) } : undefined}
      />
      {dropNotice(i.id)}
      </Fragment>
    )
  }
  // 「まとまりを選ぶ会議 n件」: one row for the meetings of one 相手 or series, opened to show each.
  const listRow = (r: ListRow) => {
    if (r.kind === 'item') return row(r.item)
    const open = unfolded[`group:${r.key}`] === true
    return (
      <div key={`group:${r.key}`} data-testid="bundle-group">
        <button type="button" aria-expanded={open} onClick={() => setUnfolded(u => ({ ...u, [`group:${r.key}`]: !open }))}
          className="flex w-full items-start gap-2 rounded-control px-2.5 py-1.5 text-left hover:bg-gray-100 dark:hover:bg-zinc-800">
          <Briefcase size={15} className="mt-[2px] shrink-0 text-gray-400" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body text-gray-800 dark:text-zinc-200">{meetingWords.group(r.items.length)}</span>
            <span className="block truncate text-caption font-normal text-gray-500 dark:text-zinc-400">{r.label}</span>
          </span>
          {open ? <CaretDown size={10} className="mt-1.5" /> : <CaretRight size={10} className="mt-1.5" />}
        </button>
        {open && <div className="ml-4 space-y-0.5">{r.items.map(row)}</div>}
      </div>
    )
  }
  const section = (s: ListSection) => {
    if (s.overdue) return <OverdueFix key={s.key} items={s.items} now={now} nextMonday={nextMondayDue(now)} busy={busy !== null} done={overdueDone} onOpen={onOpen} onMove={moveOverdue} onDrop={dropOverdue} />
    const open = !s.foldable || unfolded[s.key] === true
    const header = <>
      {s.foldable && (open ? <CaretDown size={10} /> : <CaretRight size={10} />)}{s.bundle && <ThingIcon kind="bundle" typeLabel={s.bundle.typeLabel} size={12} />}{s.title}
      <span className="font-normal">{s.items.length + s.events.length}</span>
      {s.note && <span className="ml-auto truncate text-[10px] font-normal text-gray-400">{s.note}</span>}
    </>
    return (
      <section key={s.key} aria-label={s.title}>
        {s.foldable ? (
          <button type="button" aria-expanded={open} onClick={() => setUnfolded(u => ({ ...u, [s.key]: !open }))} className={HEADER}>{header}</button>
        ) : s.bundle ? (
          // 〇〇ごと: the bundle's name opens it, like its chip on a row.
          <h3><button type="button" data-bundle-head={s.bundle.id} onClick={() => onOpen(s.bundle!.id)} className={`${HEADER} text-gray-700 hover:text-link dark:text-zinc-200`}>{header}</button></h3>
        ) : <h3 className={HEADER}>{header}</h3>}
        {open && <div className="space-y-0.5">{s.events.map(e => <EventRow key={e.event.id} e={e} />)}{listRows(s.items).map(listRow)}</div>}
      </section>
    )
  }

  // The new 受け箱's 番ごと: each part's heading over its sections; 終わった folded under its own heading.
  const grouped = (): ReactNode[] => {
    const out: ReactNode[] = []
    let last: ListGroup | undefined
    for (const s of sections) {
      const g = s.group ?? 'mine'
      if (g !== last) {
        last = g
        const count = sections.filter(x => (x.group ?? 'mine') === g).reduce((n, x) => n + x.items.length + x.events.length, 0)
        const rule = out.length > 0 ? 'border-t border-[color:var(--color-border)] pt-2' : 'pt-1'
        if (g === 'done') {
          const open = unfolded[s.key] === true
          out.push(<button key="group-done" type="button" data-list-group="done" aria-expanded={open} onClick={() => setUnfolded(u => ({ ...u, [s.key]: !open }))}
            className={`${GROUP_HEAD} ${rule} text-text-muted`}>{open ? <CaretDown size={10} /> : <CaretRight size={10} />}{GROUP_TITLE.done}<span className="font-normal">{count}</span></button>)
          if (open) out.push(<div key="done-rows" className="space-y-0.5">{s.events.map(e => <EventRow key={e.event.id} e={e} />)}{listRows(s.items).map(listRow)}</div>)
          continue
        }
        out.push(<h3 key={`group-${g}`} data-list-group={g} className={`${GROUP_HEAD} ${rule}`}>{GROUP_TITLE[g]}<span className="font-normal text-text-muted">{count}</span></h3>)
      }
      // 待っている is one part: its rows right under its heading.
      if (g === 'waiting') { out.push(<div key="waiting-rows" className="space-y-0.5">{listRows(s.items).map(listRow)}</div>); continue }
      out.push(section(s))
    }
    if (sections.length > 0 && !sections.some(s => s.group === 'mine')) out.unshift(<p key="mine-empty" className="px-2.5 py-2 text-small text-text-muted">自分の番のやることはありません</p>)
    return out
  }

  const listPane = (
    <>
      {choosing && (
        <BundleChooser
          companyId={companyId} meetingId={choosing.id} meetingTitle={choosing.title} word={deptKind?.name ?? 'プロジェクト'}
          onChoose={async b => {
            const r = await linkMeetingBundle(companyId, choosing.id, b.id)
            list.reload()
            if (r?.success) onMeetingLinked?.(choosing.id)
            return r?.success ? null : (r?.error ?? 'できませんでした。')
          }}
          onNoBundle={async () => {
            const r = await declineMeetingBundle(companyId, choosing.id)
            list.reload()
            return r.success ? null : r.error
          }}
          onClose={() => setChoosing(null)}
        />
      )}
      <section aria-label="やることの一覧" className="flex h-full w-full flex-col bg-white dark:bg-zinc-900">
        <div className="flex min-h-10 flex-shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-gray-200 px-3 py-1 dark:border-zinc-800">
          <span role="group" aria-label="並べ方" className="inline-flex overflow-hidden rounded-md border border-gray-200 text-caption font-normal dark:border-zinc-700">
            {(['turn', 'bundle', 'date'] as const).map(m => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}
                className={`px-2 py-0.5 whitespace-nowrap ${mode === m ? 'bg-primary text-on-primary' : 'text-gray-600 hover:bg-gray-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}>
                {m === 'turn' ? '番ごと' : m === 'bundle' ? `${bundleWord}ごと` : '日付ごと'}
              </button>
            ))}
          </span>
          {onShowTable && (
            <button type="button" onClick={onShowTable} title="やることや決めたことを表で見る（並べ替え・絞り込み）"
              className="ml-auto inline-flex h-control-sm flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-control border border-border-control px-control-sm-x text-small text-text-muted hover:bg-surface-sunken hover:text-text">
              <Table size={13} aria-hidden />表で見る
            </button>
          )}
        </div>
        <QuickAdd companyId={companyId} now={now} tagsInUse={tags.map(t => t.tag)} me={list.data?.me} members={list.data?.members} bundleWord={deptKind?.name ?? bundleWord} bundleType={askFolder ? deptKind?.type : undefined}
          {...(askPlace.kind === 'ask' ? { askChoices: askPlace.choices } : {})} onAdd={add} />
        {tags.length > 0 && (
          <div role="group" aria-label="タグで絞る" className="flex flex-shrink-0 flex-wrap items-center gap-1 px-3 py-1.5 text-caption font-normal">
            <button type="button" aria-pressed={shownTag === null} onClick={() => setTag(null)} className={`rounded-full px-2 py-px ${shownTag === null ? 'bg-gray-800 text-white dark:bg-zinc-100 dark:text-zinc-900' : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-zinc-800'}`}>すべて</button>
            {tags.map(({ tag: t, count }) => (
              <button key={t} type="button" aria-pressed={shownTag === t} onClick={() => setTag(shownTag === t ? null : t)}
                className={`rounded-full px-2 py-px ${shownTag === t ? 'bg-primary text-on-primary' : 'text-gray-500 hover:bg-gray-100 dark:text-zinc-400 dark:hover:bg-zinc-800'}`}>
                #{t}<span className="ml-0.5 opacity-60">{count}</span>
              </button>
            ))}
          </div>
        )}
        {(message || list.error) && <p role="alert" className="mx-3 my-1 rounded-small bg-amber-50 px-2 py-1 text-caption font-normal text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">{message ?? list.error}</p>}
        <WorkThroughNotice listKey={TASK_LIST_WORK_KEY} />
        <div ref={workListRef(TASK_LIST_WORK_KEY, order)} data-work-list={TASK_LIST_WORK_KEY} {...commandArea('list', TASK_LIST_WORK_KEY)} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-1.5 pb-2 pt-1">
          {list.data === null && !list.error && <p className="px-2.5 py-2 text-small text-gray-400">{CALM.loading}</p>}
          {list.data && sections.length === 0 && (
            <p className="px-2.5 py-4 text-small leading-relaxed text-gray-500 dark:text-zinc-400">
              {shownTag ? `#${shownTag} のやることはありません。` : `${CALM.emptyTasks}。上の1行で自分のやることを足せます。`}
            </p>
          )}
          {/* Every overdue one fixed: the block is gone, what was done (and its 元に戻す) stays said (Codex review). */}
          {overdueDone && !sections.some(s => s.overdue) && (
            <p role="status" data-overdue-done className="mx-1 flex flex-wrap items-center gap-2 rounded-control border border-[color:var(--color-border)] px-2.5 py-1.5 text-small text-text">
              {overdueDone.text}
              {overdueDone.undo && <button type="button" disabled={busy !== null} onClick={overdueDone.undo} className="text-small text-link hover:text-link-hover">元に戻す</button>}
            </p>
          )}
          {lines ? grouped() : sections.map(section)}
          {list.data?.available && <ArchiveSection companyId={companyId} activeRecordId={activeRecordId} onOpen={onOpen} />}
          {calendar?.reason === 'not-connected' && shownTag === null && (
            <p className="px-2.5 text-caption font-normal text-gray-400">設定で Google の予定を読む許可をすると、今日の予定もここに並びます。</p>
          )}
        </div>
      </section>
    </>
  )
  return listPane
}
