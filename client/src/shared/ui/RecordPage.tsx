// ACB foundation: the page every record opens in, used by the records and tasks features (the task
// card and the other record screens), which may not import each other.
import { useState, type ReactNode } from 'react'
import { CaretDown, CaretRight, ClockCounterClockwise, ListBullets } from '@phosphor-icons/react'
import type { RecordCardField, RecordCardHistoryLine } from '../../../shared/record-views'
import { useIsNarrowerThan } from '../hooks/useIsNarrowerThan'
import type { ThingKind } from '../../../shared/thing-words'
import { ThingIcon } from './ThingIcon'
import { InlineText, type InlineTextProps } from './InlineText'
import { PRIMARY_ACTION } from './buttonStyles'
import { StatusBadge, type StatusBadgeVariant } from './primitives'

/**
 * The one layout every record opens in (新しい画面のデモ A–C): the kind and its state as small
 * chips, the big title with the one main action and 「…」 beside it, where it came from, the body,
 * fields and 経緯 folded at the bottom, and 「つながっているもの」 on the right (below when narrow).
 */
export function RecordPage({ testId, kind, name, chips, seenBy, top, title, titleEdit, titleNote, actions, from, children, bottom, bottomLast, links }: {
  testId?: string
  kind: ThingKind
  /** The kind's plain name (`typeLabel`: 会議の記録, 案件…). */
  name: string
  /** State, whose turn, people — short words only. */
  chips?: ReactNode
  /** Who can see it (top right). */
  seenBy?: ReactNode
  /** Above the header: a conflict notice, the AI working, the 案件 it belongs to. */
  top?: ReactNode
  title: string
  /**
   * When the member may correct the title: pressing it turns it into a field in the same place (`InlineText`).
   * Absent, the title is plain text.
   */
  titleEdit?: Pick<InlineTextProps, 'onSave' | 'busy' | 'note' | 'maxLength'>
  /** Said beside the title, quieter (a やること's meeting name, read now: never part of the title). */
  titleNote?: string | null
  actions?: ReactNode
  from?: ReactNode
  children?: ReactNode
  bottom?: ReactNode
  /** When narrow, 「つながっているもの」 comes before `bottom` (a meeting's order). */
  bottomLast?: boolean
  links: ReactNode
}) {
  const [ref, narrow] = useIsNarrowerThan<HTMLDivElement>(720)
  const folds = bottom && <div className="min-w-0 space-y-3">{bottom}</div>
  const foldsLast = narrow && bottomLast
  return (
    <div ref={ref} data-testid={testId}
      className={`grid gap-x-5 gap-y-6 p-5 text-gray-900 dark:text-zinc-100 ${narrow ? 'grid-cols-1' : 'grid-cols-[minmax(0,1fr)_240px]'}`}>
      <article className="min-w-0 space-y-5">
        {top}
        <header className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Chip><ThingIcon kind={kind} typeLabel={name} label="" size={12} />{name}</Chip>
            {chips}
            {seenBy && <span className="ml-auto">{seenBy}</span>}
          </div>
          {/* In a narrow middle the actions go under the title (it keeps `basis-56`) rather than squeeze it to a character a line. */}
          <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
            <h1 className="min-w-0 grow basis-56 text-[22px] font-bold leading-snug">
              {titleEdit ? <InlineText value={title} label="件名を直す" fieldLabel="件名" {...titleEdit}>{title}</InlineText> : title}
              {titleNote && <span data-title-note className="ml-1 text-title font-normal text-text-muted">{titleNote}</span>}</h1>
            {actions && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 pt-1">{actions}</div>}
          </div>
          {from}
        </header>
        {children}
        {!foldsLast && folds}
      </article>
      <div className={narrow ? 'border-t border-gray-100 pt-4 dark:border-zinc-800' : 'border-l border-gray-100 pl-5 dark:border-zinc-800'}>{links}</div>
      {foldsLast && folds}
    </div>
  )
}

// A record's status mark (not pressable): the status badge, by meaning (design-system.md P2b).
const CHIP = { gray: 'neutral', accent: 'selected', amber: 'warning', green: 'success' } as const satisfies Record<string, StatusBadgeVariant>
export function Chip({ children, tone = 'gray' }: { children: ReactNode; tone?: keyof typeof CHIP }) {
  return <StatusBadge variant={CHIP[tone]} icon={null}>{children}</StatusBadge>
}

export const MAIN_BUTTON = `inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-small font-medium ${PRIMARY_ACTION}`
export const SMALL_BUTTON = 'inline-flex shrink-0 items-center gap-1 rounded-md border border-gray-300 bg-white px-2 py-0.5 text-small text-gray-700 hover:border-primary hover:text-link disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200'

/** A section folded until opened (details on demand). */
export function Fold({ title, icon, count, children, open: shown, onToggle }: {
  title: string; icon?: ReactNode; count?: number; children: ReactNode
  /** Controlled by the screen (「経緯で見る」 opens 経緯); otherwise the fold keeps its own state. */
  open?: boolean; onToggle?: (open: boolean) => void
}) {
  const [own, setOwn] = useState(false)
  const open = shown ?? own
  const setOpen = (next: (o: boolean) => boolean) => { const v = next(open); setOwn(v); onToggle?.(v) }
  return (
    <section aria-label={title} className="border-t border-gray-100 pt-3 dark:border-zinc-800">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="flex w-full items-center gap-1.5 text-small font-semibold text-gray-700 hover:text-link dark:text-zinc-200">
        {open ? <CaretDown size={12} /> : <CaretRight size={12} />}{icon}{title}
        {count !== undefined && <span className="font-normal text-gray-400">（{count}）</span>}
      </button>
      {open && <div className="pt-2.5">{children}</div>}
    </section>
  )
}

function when(at: string): string {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function HistoryFold({ lines, open, onToggle }: { lines: RecordCardHistoryLine[]; open?: boolean; onToggle?: (open: boolean) => void }) {
  if (lines.length === 0) return null
  return (
    <Fold title="経緯" icon={<ClockCounterClockwise size={13} className="text-gray-400" />} count={lines.length} open={open} onToggle={onToggle}>
      <ol className="ml-1.5 space-y-2 border-l border-gray-200 pl-4 dark:border-zinc-700">
        {lines.map((h, i) => <li key={i} className="text-small"><span className="mr-2 text-caption font-normal tabular-nums text-gray-400">{when(h.at)}</span>{h.text}</li>)}
      </ol>
    </Fold>
  )
}

/** `valueOf`: a field's value drawn by the feature (a service-owned field's ［…に保存］); null → the plain text. */
export function FieldsFold({ fields, valueOf }: { fields: RecordCardField[]; valueOf?: (field: RecordCardField) => ReactNode | null }) {
  if (fields.length === 0) return null
  return (
    <Fold title="ほかの項目" icon={<ListBullets size={13} className="text-gray-400" />} count={fields.length}>
      <dl className="grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-2">
        {fields.map(f => (
          <div key={f.label} className="rounded-md border border-gray-200 px-2.5 py-1.5 dark:border-zinc-800">
            <dt className="text-caption font-normal text-gray-500">{f.label}</dt>
            {valueOf?.(f) ?? <dd className="whitespace-pre-wrap break-words text-small">{f.value}</dd>}
          </div>
        ))}
      </dl>
    </Fold>
  )
}
