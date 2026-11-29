// 「会議の記録」's list column (the destination frame, UX stage 5 S3): the member's recent meetings, newest first;
// a row opens the meeting in a tab in the middle, ［表で見る］ opens 「記録の一覧」 of meetings for older ones.
import { Table, UsersThree } from '@phosphor-icons/react'
import type { MeetingRecordRow } from '../model'

interface Props {
  rows: readonly MeetingRecordRow[]
  /** The first answer has not come yet. */
  loading: boolean
  activeRecordId: string | null
  onOpen: (recordId: string) => void
  onShowTable: () => void
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')

export function MeetingRecordsList({ rows, loading, activeRecordId, onOpen, onShowTable }: Props) {
  return (
    <section aria-label="会議の記録" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1">
        <p className="min-w-0 flex-1 truncate text-body font-medium text-text">会議の記録</p>
        <button type="button" onClick={onShowTable}
          className="inline-flex flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-control px-1.5 py-1 text-small text-link hover:bg-surface-sunken hover:text-link-hover">
          <Table size={14} aria-hidden />表で見る
        </button>
      </div>
      <p className="px-3 pb-1 text-caption text-text-subtle">あなたが出た、この3日間の会議です。前の会議は［表で見る］から探せます。</p>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {loading && rows.length === 0 && <p className="px-1.5 py-3 text-small text-text-muted">読み込んでいます…</p>}
        {!loading && rows.length === 0 && <p className="px-1.5 py-3 text-small text-text-muted">この3日間に、あなたが出た会議の記録はまだありません。</p>}
        {rows.map(row => (
          <button key={row.recordId} type="button" data-meeting-record={row.recordId} aria-current={row.recordId === activeRecordId ? 'true' : undefined}
            onClick={() => onOpen(row.recordId)}
            className={`flex w-full items-start gap-2 rounded-control px-1.5 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${row.recordId === activeRecordId ? 'bg-selected-bg' : 'hover:bg-surface-sunken'}`}>
            <UsersThree size={14} className="mt-0.5 flex-shrink-0 text-text-subtle" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body text-text">{row.title}</span>
              <span className="mt-0.5 block truncate text-caption text-text-subtle">{[when(row.meetingAt), row.state].filter(Boolean).join('・')}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  )
}
