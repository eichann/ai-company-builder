'use client'

// What 「業務」 and 「つなぎ先」 both show of a package (plugins.md "The admin pages 「業務」 and 「つなぎ先」"):
// its name, its state, the version shown, the history, and a failed request in plain words.
// Neither page decides a rule here; the server's answer is shown as it is.
import Link from 'next/link'
import { ClockCounterClockwise, ShieldSlash, WarningCircle } from '@phosphor-icons/react'

import { EmptyState, PageHeader } from '@/components/app/states'
import { Badge } from '@/components/ui/badge'
import { ApiError, type Member, type PluginDetail, type PluginListItem } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { HISTORY_LABELS, PROBLEM_TEXT, integrationRefusal, problemBadge } from '@/lib/integrations'

/** Japanese sentence for a failed request on these pages. */
export function explain(err: unknown): string {
  if (err instanceof ApiError) return integrationRefusal(err.code, err.body) ?? describeError(err)
  return describeError(err)
}

/** The version shown: the installed one, else the newest. */
export function packageOf(item: PluginListItem) {
  return item.versions.find((v) => v.version === item.install?.version) ?? item.versions[item.versions.length - 1]
}

export function labelOf(item: PluginListItem) {
  return packageOf(item)?.label ?? item.id
}

/** A business (業務) or a connector (つなぎ先): the shelf's role of the version shown. */
export const isBusiness = (item: PluginListItem) => packageOf(item)?.role === 'business'

/** A member's name for the history and the lists (「自動」 for the connector's own changes). */
export function memberName(members: readonly Member[] | undefined) {
  return (id: string) => {
    const m = members?.find((x) => x.userId === id)
    return m?.name || m?.email || (id === 'connector' ? '自動' : '（メンバー）')
  }
}

export function StatusBadge({ item }: { item: PluginListItem }) {
  if (!item.install) return <Badge variant="outline">まだ使っていません</Badge>
  if (item.install.problem === null) return <Badge variant="success">動いています</Badge>
  // A business without its connector still works inside ACB: only the exchange with the outside service stops.
  if (item.install.enabled && packageOf(item)?.role === 'business') return <Badge variant="success">使っています</Badge>
  const problem = item.install.problem
  // 「止まっている」 by meaning (design-system.md P2b): grey by a person, red on a failure, amber when the admin has to act.
  const badge = problemBadge(problem)
  return (
    <Badge variant={badge.variant} title={problem === 'off' ? undefined : PROBLEM_TEXT[problem]} {...(badge.variant === 'warning' ? { icon: WarningCircle } : {})}>
      {badge.label}
    </Badge>
  )
}

/** Owners and admins only: anyone else sees the lock and the page loads nothing. */
export function OwnersOnly({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <EmptyState icon={ShieldSlash} title="このページはオーナーと管理者だけが使えます" />
    </>
  )
}

/** 「業務 › 法人営業」: the place, then the package. */
export function DetailTitle({ place, href, label }: { place: string; href: string; label: string }) {
  return (
    <nav aria-label="いまの場所" className="-mt-2 mb-2 text-body text-muted-foreground">
      <Link href={href} className="underline-offset-4 hover:underline">{place}</Link>
      <span aria-hidden="true"> › </span>
      <span>{label}</span>
    </nav>
  )
}

export function PluginHistory({ detail, nameOf }: { detail: PluginDetail; nameOf: (id: string) => string }) {
  if (detail.history.length === 0) return null
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-2 text-body font-medium"><ClockCounterClockwise size={14} />履歴</h3>
      <ul className="divide-y text-body">
        {detail.history.map((h, i) => (
          <li key={`${h.at}-${i}`} className="flex flex-wrap gap-x-3 py-1.5">
            <span className="text-muted-foreground">{formatDateTime(h.at)}</span>
            <span>{HISTORY_LABELS[h.action] ?? h.action}</span>
            <span className="text-muted-foreground">{nameOf(h.by)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
