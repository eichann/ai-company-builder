'use client'

// 「動くまでの準備」 (a business) and 「使えるまでの準備」 (a connector) as the approved mock draws them (管理画面の整理 段4, owner
// decision D4): a progress of 「n / m 済み」, the one next step big with its button, and the rest folded — 残りの準備, 済みの準備,
// 要らない準備. The line that the exchange with the outside service is stopped is said once, inside. Nothing is stored:
// every row comes from the server's answers (`lib/setup-path.ts`), read again whenever the page opens.
import type { ReactNode } from 'react'
import Link from 'next/link'
import { ArrowRight } from '@phosphor-icons/react'

import { Button } from '@/components/ui/button'
import { useCompany } from '@/lib/company-context'
import { nextStep, progressOf, type SetupRow } from '@/lib/setup-path'

/** Where a row is filled in: a tab of this page or of the connector's. */
export function setupHref(companyId: string, row: SetupRow, businessId: string, connectorId: string | null): string {
  const base = `/companies/${encodeURIComponent(companyId)}`
  return row.place.page === 'business'
    ? `${base}/business/${encodeURIComponent(businessId)}?tab=${row.place.tab}`
    : `${base}/integrations/${encodeURIComponent(connectorId ?? '')}?tab=${row.place.tab}`
}

export function ProgressPill({ rows }: { rows: SetupRow[] }) {
  const { done, total } = progressOf(rows)
  if (total === 0) return null
  const left = done < total
  return (
    <span className={left ? 'inline-flex items-center gap-1.5 rounded-full bg-warning-bg px-2 py-0.5 text-small text-warning-text' : 'inline-flex items-center gap-1.5 rounded-full bg-success-bg px-2 py-0.5 text-small text-success-text'}
      aria-label={`準備 ${done} / ${total} 済み`}>
      {done} / {total}
      <span className="h-1 w-8 overflow-hidden rounded-full bg-surface-sunken" aria-hidden>
        <span className={left ? 'block h-full bg-warning-icon' : 'block h-full bg-success-icon'} style={{ width: `${Math.round((done / total) * 100)}%` }} />
      </span>
    </span>
  )
}

export function SetupCard({ title, description, rows, notNeededTitle, hrefOf, stopped }: {
  title: string
  description: string
  rows: SetupRow[]
  notNeededTitle: string
  hrefOf: (row: SetupRow) => string
  /** The one line that the exchange is stopped (said here only). */
  stopped?: ReactNode
}) {
  const { done, total } = progressOf(rows)
  const next = nextStep(rows)
  const rest = rows.filter((r) => r !== next && (r.state === 'todo' || r.state === 'waiting' || r.state === 'recommended'))
  const finished = rows.filter((r) => r.state === 'done')
  const notNeeded = rows.filter((r) => r.state === 'na')
  return (
    <section aria-label={title} className="overflow-hidden rounded-card border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-4">
        <div className="space-y-0.5">
          <h2 className="text-title">{title}</h2>
          <p className="text-small text-muted-foreground">{description}</p>
        </div>
        {total > 0 && (
          <div className="flex items-center gap-3" aria-label={`${done} / ${total} 済み`}>
            <span className="h-1.5 w-40 overflow-hidden rounded-full bg-surface-sunken" aria-hidden>
              <span className="block h-full bg-primary" style={{ width: `${Math.round((done / total) * 100)}%` }} />
            </span>
            <span className="text-body font-medium">{done} / {total}</span>
            <span className="text-small text-muted-foreground">済み</span>
          </div>
        )}
      </div>
      <div className="space-y-3 px-5 py-4">
        {stopped}
        {next ? (
          <div className="flex flex-wrap items-center gap-4 rounded-card border border-info-border bg-info-bg px-4 py-3" data-next-step={next.id}>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-small font-medium text-info-text">次にやること</div>
              <div className="text-title">{next.label}</div>
              {next.hint && <p className="text-small text-muted-foreground">{next.hint}</p>}
            </div>
            <Button asChild size="sm">
              <Link href={hrefOf(next)}>{next.place.page === 'connector' ? 'つなぎ先で決める' : 'ここで決める'}<ArrowRight size={14} /></Link>
            </Button>
          </div>
        ) : total > 0 && done === total ? (
          <p className="text-body text-success-text" role="status">準備は全部済んでいます。</p>
        ) : null}
        <Fold title="残りの準備" rows={rest} aside="前の準備が済むと進められます" hrefOf={hrefOf} />
        <Fold title="済みの準備" rows={finished} hrefOf={hrefOf} />
        <Fold title={notNeededTitle} rows={notNeeded} hrefOf={hrefOf} />
      </div>
    </section>
  )
}

function Fold({ title, rows, aside, hrefOf }: { title: string; rows: SetupRow[]; aside?: string; hrefOf: (row: SetupRow) => string }) {
  if (rows.length === 0) return null
  return (
    <details className="border-t pt-3" aria-label={title}>
      <summary className="flex cursor-pointer items-center justify-between gap-3 text-body font-medium">
        <span>{title} <span className="font-normal text-muted-foreground">{rows.length}</span></span>
        {aside && <span className="text-small font-normal text-muted-foreground">{aside}</span>}
      </summary>
      <ul className="mt-2 divide-y">
        {rows.map((r) => (
          <li key={r.id} data-setup-row={r.id} data-state={r.state} className="flex flex-wrap items-center gap-3 py-2 text-body">
            <span className="min-w-0 flex-1">{r.label}</span>
            {r.note && <span className="text-small text-muted-foreground">{r.note}</span>}
            {(r.state === 'todo' || r.state === 'recommended') && (
              <Link href={hrefOf(r)} className="text-small underline underline-offset-4">決める</Link>
            )}
          </li>
        ))}
      </ul>
    </details>
  )
}

/** Hidden rows stay findable by tests and screen readers: each row also carries its state. */
export function useSetupHref(businessId: string, connectorId: string | null) {
  const { companyId } = useCompany()
  return (row: SetupRow) => setupHref(companyId, row, businessId, connectorId)
}
