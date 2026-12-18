'use client'

import { ChartBar, ShieldSlash } from '@phosphor-icons/react'

import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { AdvancedCrumb } from '@/components/advanced/crumb'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { insightCountsApi } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { useQuery } from '@/lib/use-query'
import { INSIGHT_KIND_NAMES } from '../../../../../../../../shared/core/insight-words'
import { INSIGHT_COUNTS_DAYS, isInsightKind } from '../../../../../../../../shared/core/insights'
import { SMALL_GROUP_FLOOR } from '../../../../../../../../shared/core/small-group-floor'

const TITLE = '気づきの数'

/** A figure from fewer than `minMembers` members (none included) comes as null. */
const figure = (n: number | null, minMembers: number) => (n === null ? <span className="text-muted-foreground">{minMembers}人未満</span> : n)

const dayLabel = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`

/**
 * 「気づきの数」 (notifications.md "気づき", design §8, D9): per kind and company day, how many insights the app put
 * at the head and what was pressed — totals only. The server answers each figure only from 5 members (else null,
 * shown 「5人未満」, alike for none) and never who; this page shows what it is given. Owners and admins only.
 */
export default function InsightCountsPage() {
  const { companyId, role, isAdmin } = useCompany()
  const view = useQuery(isAdmin ? `insight-counts:${companyId}` : null, () => insightCountsApi.get(companyId))

  if (role !== null && !isAdmin) {
    return (
      <>
        <AdvancedCrumb />
        <PageHeader title={TITLE} />
        <EmptyState icon={ShieldSlash} title="このページはオーナーと管理者だけが使えます" />
      </>
    )
  }

  const minMembers = view.data?.minMembers ?? SMALL_GROUP_FLOOR
  const rows = (view.data?.rows ?? []).filter((r) => isInsightKind(r.kind))

  return (
    <>
      <AdvancedCrumb />
      <PageHeader
        title={TITLE}
        description={`アプリの「気づき」が、どの種類をどれだけ出し、どう扱われたかの合計です（昨日までの${INSIGHT_COUNTS_DAYS}日）。だれが押したかは、だれにも見えません。`}
      />
      <p className="mb-4 text-body text-muted-foreground">
        一人ひとりの動きが分からないように、どの数も、その日に{minMembers}人以上の分が集まったときだけ出します。それより少ないとき（0人のときも）は「{minMembers}人未満」と出します。
      </p>
      {view.loading || (!view.data && !view.error) ? (
        <ListSkeleton rows={3} />
      ) : view.error && !view.data ? (
        <ErrorState error={view.error} onRetry={view.reload} />
      ) : rows.length === 0 ? (
        <EmptyState icon={ChartBar} title="まだ出せる数はありません" description={`${minMembers}人以上の分が集まった日から、ここに数が出ます。`} />
      ) : (
        <Card className="gap-0 overflow-hidden py-0">
          <Table aria-label={TITLE}>
            <TableHeader>
              <TableRow>
                <TableHead>日付</TableHead>
                <TableHead>種類</TableHead>
                <TableHead className="text-right">出した</TableHead>
                <TableHead className="text-right">ボタンを押した</TableHead>
                <TableHead className="text-right">後回し</TableHead>
                <TableHead className="text-right">要らない</TableHead>
                <TableHead className="text-right">確認した</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...rows].reverse().map((r) => (
                <TableRow key={`${r.day}:${r.kind}`}>
                  <TableCell>{dayLabel(r.day)}</TableCell>
                  <TableCell>{isInsightKind(r.kind) ? INSIGHT_KIND_NAMES[r.kind] : r.kind}</TableCell>
                  <TableCell className="text-right tabular-nums">{figure(r.surfaced, minMembers)}</TableCell>
                  <TableCell className="text-right tabular-nums">{figure(r.acted, minMembers)}</TableCell>
                  <TableCell className="text-right tabular-nums">{figure(r.snoozed, minMembers)}</TableCell>
                  <TableCell className="text-right tabular-nums">{figure(r.dismissed, minMembers)}</TableCell>
                  <TableCell className="text-right tabular-nums">{figure(r.checked ?? null, minMembers)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </>
  )
}
