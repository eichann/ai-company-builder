'use client'

// A business's works that start from an outside event, on its page (管理画面の整理 段3, owner decision D2): who each kind
// goes to (its responsible member, the next ones, the day's cap, on / off), how they ended these two weeks, and the
// works themselves — this business's only (narrowed by the server, `?pluginId=`, and again here for an older server
// that answers the whole company). Ids, states and times only, never a body.
import { useState } from 'react'
import { toast } from 'sonner'

import { ErrorState, ListSkeleton } from '@/components/app/states'
import { OutcomeCounts } from '@/components/outside/outcome-counts'
import { RouteRow, nameOf } from '@/components/outside/outside-page'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { InfoCard } from '@/components/plugins/detail-shell'
import { outsideApi, type Member, type OutsideWorkView, type PluginPackageView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'

export function BusinessWorksSection({ pluginId, declared, members }: {
  pluginId: string
  /** The version's declared kinds of work (undefined: an older server; then only the server's routes say). */
  declared: PluginPackageView['works']
  members: Member[]
}) {
  const { companyId } = useCompany()
  const routes = useQuery(`outside-routes:${companyId}`, () => outsideApi.routes(companyId))
  const works = useQuery(`outside-works:${companyId}:${pluginId}`, () => outsideApi.works(companyId, { pluginId }))
  const [older, setOlder] = useState<{ works: OutsideWorkView[]; next: string | null } | null>(null)

  const mine = (routes.data?.routes ?? []).filter((r) => r.pluginId === pluginId)
  const startable = (declared ?? []).filter((w) => w.startOn.length > 0)
  // Nothing of this kind here: no section (a business whose works only a person starts, or none).
  if (mine.length === 0 && startable.length === 0 && !routes.loading && !routes.error) return null

  const list = [...(works.data?.works ?? []), ...(older?.works ?? [])].filter((w) => w.pluginId === pluginId)
  const next = older ? older.next : works.data?.nextBefore ?? null
  const more = async () => {
    if (!next) return
    try {
      const page = await outsideApi.works(companyId, { pluginId, before: next })
      setOlder((o) => ({ works: [...(o?.works ?? []), ...page.works], next: page.nextBefore ?? null }))
    } catch (err) {
      toast.error('読み込めませんでした', { description: describeError(err) })
    }
  }

  return (
    <>
      {routes.error ? <ErrorState error={routes.error} onRetry={routes.reload} />
        : routes.loading ? <ListSkeleton rows={2} />
        : mine.length === 0
          ? <p className="text-body text-muted-foreground">この業務を使い始めてオンにすると、ここで担当者を決められます（{startable.map((w) => w.label).join('・')}）。</p>
          : mine.map((r) => (
            <RouteRow key={`${r.pluginId}:${r.work}:${r.responsibleUserId}:${r.enabled}:${r.dailyCap}:${(r.backupUserIds ?? []).join(',')}:${r.handoverMinutes}`}
              route={r} members={members} onSaved={(nextRoutes) => routes.setData(() => nextRoutes)} />
          ))}
      <InfoCard title="この2週間の結末" label="仕事の結末">
        <OutcomeCounts companyId={companyId} pluginId={pluginId} />
      </InfoCard>
      <InfoCard title="仕事の一覧" label="仕事" action={<span className="text-small text-muted-foreground">新しい順・この業務の分だけ</span>}>
        {works.error ? <ErrorState error={works.error} onRetry={works.reload} /> : list.length === 0 ? <p className="text-body text-muted-foreground">まだ仕事はありません。</p> : (
          <Table aria-label="仕事の一覧">
            <TableHeader>
              <TableRow><TableHead>始まった時刻</TableHead><TableHead>仕事</TableHead><TableHead>担当者</TableHead><TableHead>状態</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {list.map((w) => (
                <TableRow key={w.id}>
                  <TableCell className="text-body">{formatDateTime(w.createdAt)}</TableCell>
                  <TableCell className="text-body">{w.label} <span className="font-mono text-small text-muted-foreground">{w.subject}</span></TableCell>
                  <TableCell className="text-body">
                    {w.handover && !w.takenRank ? `まだだれも拾っていません（1番目：${nameOf(members, w.responsibleUserId)}）` : nameOf(members, w.responsibleUserId)}
                    {w.handover && w.takenRank && w.takenAt
                      && <span className="block text-small text-muted-foreground">{w.takenRank}番目の人が{Math.max(0, Math.round((Date.parse(w.takenAt) - Date.parse(w.createdAt)) / 60_000))}分後に拾いました</span>}
                  </TableCell>
                  <TableCell className="text-body text-muted-foreground">{w.status}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {next && <Button variant="ghost" size="sm" onClick={() => void more()}>さらに前を見る</Button>}
      </InfoCard>
    </>
  )
}
