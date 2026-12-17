import { StatusBadge, type StatusBadgeVariant } from '../../../shared/ui/primitives'
import type { TomariReport, TomariReportState } from '../../../../shared/tomari-report'
import { TOMARI_REPORT_WORDS as W, tomariReportLine } from '../../../../shared/tomari-report-words'

const VARIANT: Readonly<Record<TomariReportState, StatusBadgeVariant>> = { finished: 'success', stopped: 'paused', needsYou: 'awaiting' }

/**
 * How a handed consultation ended (owner decision 2026-12-17 B), from the app's own facts (`tomariReportOf`): the state
 * as a badge, what needs the member as links into the consultation where it waits, and how many things it made (named,
 * with their links, in 「作ったもの」 right below). `compact`: the badge alone, the rest in its title (the list's tag).
 */
export function TomariReportLine({ report, onOpen, compact = false }: { report: TomariReport; onOpen?: () => void; compact?: boolean }) {
  const line = tomariReportLine(report)
  const badge = (
    <StatusBadge variant={VARIANT[report.state]} compact icon={null} title={`${W.label}：${line}`}>{W.state[report.state]}</StatusBadge>
  )
  if (compact) return <span data-tomari-report={report.state} aria-label={`${W.label}：${line}`}>{badge}</span>
  return (
    <div data-tomari-report={report.state} aria-label={`${W.label}：${line}`} className="flex min-w-0 flex-wrap items-center gap-1.5">
      {badge}
      {report.needs.map(need => (
        onOpen
          ? <button key={need.kind} type="button" data-report-need={need.kind} onClick={onOpen}
              className="shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised">{W.need[need.kind](need.count)}</button>
          : <span key={need.kind} data-report-need={need.kind} className="text-small text-text">{W.need[need.kind](need.count)}</span>
      ))}
      {(report.outputs.count > 0 || report.outputs.more) && (
        <span data-report-outputs className="text-caption font-normal text-text-muted">{W.outputs(report.outputs.count, report.outputs.more)}</span>
      )}
    </div>
  )
}
