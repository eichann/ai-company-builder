// The new 受け箱's list column (owner-approved demo 第3.1版): two tabs, 「決めること」 (the server's list, one line a row) and
// 「お知らせ」 (today's 受け箱's news, handed in — nothing of it is lost or redrawn), and とまり's area (気づき, the box, 頼んだこと)
// once under the tabs, the same in both. Presentational: the slot decides what a row opens and hands the rows in order.
import { useState, type ReactNode } from 'react'
import { startupMarkAfterPaint } from '../../../shared/lib/startupTimeline'
import { Check, WarningOctagon } from '@phosphor-icons/react'
import type { DecideItemView } from '../../../../../shared/types/decide-list'
import { decideLine, dueWords, type DecideRow, type DecideState } from '../../../../shared/decide-inbox'
import type { ThingKind } from '../../../../shared/thing-words'
import { ThingIcon } from '../../../shared/ui/ThingIcon'
import { commandArea } from '../../../shared/commands/commands'
import { awayWords, questionsAway, RUN_QUESTION_WORDS } from '../../../../shared/run-questions'
import { SubHeading } from '../../../shared/ui/primitives'
import { workListRef } from '../../../shared/lib/workThrough'
import { shortWhen } from '../../../shared/lib/shortWhen'

export type DecideTab = 'decide' | 'notices'

const THING: Record<DecideItemView['kind'], ThingKind> = {
  reply_needed: 'reply_request', unsorted: 'incoming', asked: 'task', approval: 'approval', minutes_proposals: 'minutes_check', came_back: 'task',
}

const CHIP = 'inline-flex h-control-sm items-center gap-1 rounded-full border px-control-sm-x text-small'
const chipLook = (on: boolean) => (on ? 'border-selected-border bg-selected-bg text-selected-text' : 'border-border-control text-text-muted hover:bg-surface-sunken hover:text-text')

interface Props {
  title: string
  tab: DecideTab
  onTab: (tab: DecideTab) => void
  state: DecideState
  /** Today's 受け箱's two counts (新着・あなた待ち), beside 「お知らせ」. */
  noticesMark?: ReactNode
  /** Today's 受け箱, drawn as it is under 「お知らせ」. */
  notices: () => ReactNode
  /** とまり's area (気づき, 「とまりに話しかける」, 頼んだこと), handed in by today's 受け箱: drawn once, above whichever tab. */
  top?: ReactNode
  listKey: string
  currentKey: string | null
  onOpen: (item: DecideRow) => void
  /** The work whose question a colleague has now (listed under the rows, never counted). */
  onOpenAway: (recordId: string) => void
  /** What another feature shows under 決めること's list, before 「AI が済ませたもの」 (the member's outside works). */
  below?: ReactNode
  /** 「AI が済ませたもの」 at the bottom of 決めること (absent: not shown). */
  aiDone?: ReactNode
  /** The member turned やること off and it is left out of the screen: no row names it (⑦'s 「やること」 tag goes). */
  tasksHidden?: boolean
  /**
   * What a row's meeting asks, with its answers, under the row (AppShell hands it in). `open`: the server says it still
   * asks; false: it did while the row was on screen, so what was answered can still be said.
   */
  meetingQuestion?: (meetingId: string, open: boolean) => ReactNode
}

function Row({ item, current, onOpen, tasksHidden, meetingQuestion }: { item: DecideRow; current: boolean; onOpen: () => void } & Pick<Props, 'tasksHidden' | 'meetingQuestion'>) {
  const [asked, setAsked] = useState(item.askMeetingId)
  if (item.askMeetingId && item.askMeetingId !== asked) setAsked(item.askMeetingId)
  const stopped = item.kind === 'came_back' && item.back === 'stopped'
  // A 頼まれごと says its 期限 on its row (design §4: a member with やること off sees it nowhere else).
  const due = item.detail === 'handed' ? dueWords(item.due) : null
  return (
    <li data-decide-row={item.key} className={`border-b border-[color:var(--color-border)] ${current ? 'bg-selected-bg' : ''}`}>
      <button type="button" data-work-row={item.key} aria-current={current ? 'true' : undefined} onClick={onOpen}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
        <span className="flex shrink-0 text-text-subtle">
          {stopped ? <WarningOctagon size={14} weight="fill" className="text-failed-icon" aria-label="止まりました" /> : <ThingIcon kind={THING[item.set ? 'approval' : item.kind]} size={14} />}
        </span>
        <span className="min-w-0 shrink truncate text-body text-text">{item.title}</span>
        {/* A request's title says who and which site, at its start: what to do next is never the part cut. */}
        <span className={`${item.accessRequestId || item.question ? 'ml-auto shrink-0' : 'min-w-0 flex-1 truncate'} text-small ${stopped ? 'text-failed-text' : item.kind === 'came_back' || item.set ? 'text-link' : 'text-text-muted'}`}>{decideLine(item)}</span>
        {/* A job to press (`set`) is no やること coming back, whatever row the server gave it. */}
        {item.kind === 'came_back' && !item.set && !tasksHidden && <span data-decide-tasks-tag className="shrink-0 rounded-small bg-surface-sunken px-1 text-caption text-text-muted">やること</span>}
        {due && <span data-decide-due className="shrink-0 text-caption tabular-nums text-text-muted">{due}</span>}
        <span className="w-9 shrink-0 text-right text-caption tabular-nums text-text-subtle">{shortWhen(item.at)}</span>
      </button>
      {asked && <div data-decide-question className="px-3 pb-2 empty:hidden">{meetingQuestion?.(asked, !!item.askMeetingId)}</div>}
    </li>
  )
}

/** What the member's works wait for from colleagues: nothing to decide, but never out of sight however long it takes. */
function Away({ state, onOpen }: { state: DecideState; onOpen: (recordId: string) => void }) {
  const away = state.status === 'ready' ? questionsAway(state.answer.questions) : []
  if (away.length === 0) return null
  return (
    <section aria-label={RUN_QUESTION_WORDS.awayTitle} data-questions-away className="border-t border-border py-3">
      <div className="px-3"><SubHeading>{RUN_QUESTION_WORDS.awayTitle}</SubHeading></div>
      <ul className="mt-1">
        {away.map(q => (
          <li key={q.id}>
            <button type="button" onClick={() => onOpen(q.recordId)}
              className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
              <span className="min-w-0 flex-1 truncate text-body text-text">{q.workTitle}</span>
              <span className="min-w-0 truncate text-small text-text-muted">{awayWords(q)}</span>
              <span className="w-9 shrink-0 text-right text-caption tabular-nums text-text-subtle">{shortWhen(q.sentAt ?? q.createdAt)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** What the 決めること tab shows for each state (the list, or one plain line). */
function DecideBody({ state, listKey, currentKey, onOpen, tasksHidden, meetingQuestion }: Pick<Props, 'state' | 'listKey' | 'currentKey' | 'onOpen' | 'tasksHidden' | 'meetingQuestion'>) {
  if (state.status === 'none') return <p className="px-3 py-4 text-small text-text-muted">読み込んでいます…</p>
  if (state.status === 'unreachable') return <p className="px-3 py-4 text-small text-text-muted">まだ読めていません。サーバーとつながると表示します。</p>
  if (state.status === 'denied') return <p role="status" className="px-3 py-4 text-small text-text-muted">この会社の決めることを読めませんでした。</p>
  if (state.status !== 'ready') return null
  const { items, total, coverage } = state.answer
  const checked = state.failed && (
    <p role="status" data-decide-stale className="border-b border-[color:var(--color-border)] bg-surface-sunken px-3 py-1.5 text-small text-text-muted">
      サーバーとつながっていません。{shortWhen(state.checkedAt)} に確かめたときのものです。
    </p>
  )
  if (items.length === 0) return (
    <>
      {checked}
      <div data-decide-empty className="flex flex-col items-center gap-2 px-6 py-12 text-center">
        <span className="flex size-10 items-center justify-center rounded-full bg-success-bg text-success-icon"><Check size={20} weight="bold" aria-hidden /></span>
        <p className="text-title font-strong text-text">決めることはありません</p>
      </div>
    </>
  )
  return (
    <>
      {checked}
      <ul ref={workListRef(listKey, items.map(i => i.key))} data-work-list={listKey} {...commandArea('list', listKey)}>
        {items.map(i => <Row key={i.key} item={i} current={currentKey === i.key} onOpen={() => onOpen(i)} tasksHidden={tasksHidden} meetingQuestion={meetingQuestion} />)}
      </ul>
      {coverage.includes('items_cap') && <p className="px-3 py-2 text-small text-text-muted">多いため {items.length} 件まで出しています（全部で {total} 件）。</p>}
    </>
  )
}

export function DecideInbox({ title, tab, onTab, state, noticesMark, notices, top, listKey, currentKey, onOpen, onOpenAway, below, aiDone, tasksHidden, meetingQuestion }: Props) {
  const count = state.status === 'ready' ? state.answer.total : 0
  if (state.status !== 'none') startupMarkAfterPaint('inbox.painted', count)
  return (
    <section aria-label={title} data-inbox-place="decide" className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-shrink-0 items-center gap-3 border-b border-[color:var(--color-border)] bg-bg px-3 py-1.5">
        <h2 className="text-small font-semibold text-text">{title}</h2>
        <div role="tablist" aria-label={title} className="flex items-center gap-1.5">
          <button type="button" role="tab" aria-selected={tab === 'decide'} data-decide-tab="decide" onClick={() => onTab('decide')} className={`${CHIP} ${chipLook(tab === 'decide')}`}>
            決めること{count > 0 && <span className="tabular-nums">{count > 99 ? '99+' : count}</span>}
          </button>
          <button type="button" role="tab" aria-selected={tab === 'notices'} data-decide-tab="notices" onClick={() => onTab('notices')} className={`${CHIP} ${chipLook(tab === 'notices')}`}>
            お知らせ{noticesMark}
          </button>
        </div>
      </div>
      {/* とまり scrolls on its own past 45 % of the column, so the tab's list always keeps the rest of it. */}
      {/* design-lint-allow arbitrary-value -- a share of the column, no size token fits it */}
      {top && <div data-decide-top className="max-h-[45%] flex-shrink-0 overflow-auto border-b border-[color:var(--color-border)]">{top}</div>}
      {tab === 'decide'
        ? <div role="tabpanel" aria-label="決めること" className="min-h-0 flex-1 overflow-auto"><DecideBody state={state} listKey={listKey} currentKey={currentKey} onOpen={onOpen} tasksHidden={tasksHidden} meetingQuestion={meetingQuestion} /><Away state={state} onOpen={onOpenAway} />{below}{aiDone}</div>
        : <div role="tabpanel" aria-label="お知らせ" className="flex min-h-0 flex-1 flex-col">{notices()}</div>}
    </section>
  )
}
