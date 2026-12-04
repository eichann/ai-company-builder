'use client'

// 「つなぎ先」: connecting the company to outside services (connector plugins, milestone 3 P8,
// `.claude/rules/plugins.md`). Owner/admin only. The connectors the company may use as a table (名前 · 状態 · 使っている業務 ·
// 最後に動いた · ›), each with a page of its own (`[pluginId]`), then the services every company has (Google, Slack). The
// businesses that use them (法人営業…) are on 「業務」 (管理画面の整理, owner decision 2026-12-04).
import Link from 'next/link'
import { PlugsConnected } from '@phosphor-icons/react'

import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { PackageRow, businessPath } from '@/components/business/business-pages'
import { OwnersOnly, isBusiness, labelOf, memberName, packageOf } from '@/components/plugins/plugin-parts'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { companiesApi, keyBrokerApi, outsideApi, pluginsApi } from '@/lib/api'
import { connectorRows } from '@/lib/setup-path'
import { ProgressPill } from '@/components/business/setup-section'
import { useCompany } from '@/lib/company-context'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'
import { ConnectedServicesSection } from './connected-services'
import { INTEGRATIONS_TITLE } from './connector-detail'
import { GoogleSection } from './google'
import { SlackSection } from './slack'

export default function IntegrationsPage() {
  const { companyId, role, isAdmin } = useCompany()
  const list = useQuery(isAdmin ? `plugins:${companyId}` : null, () => pluginsApi.list(companyId))
  const members = useQuery(isAdmin ? `members:${companyId}` : null, () => companiesApi.getMembers(companyId))
  // 「最後に動いた」: the newest event that came from each connector (the company's newest page).
  const broker = useQuery(isAdmin ? `broker:${companyId}` : null, () => keyBrokerApi.get(companyId))
  const outside = useQuery(isAdmin ? `outside:${companyId}` : null, () => outsideApi.endpoints(companyId))

  if (role !== null && !isAdmin) return <OwnersOnly title={INTEGRATIONS_TITLE} />

  const nameOf = memberName(members.data)
  const all = list.data?.plugins ?? []
  const connectors = all.filter((p) => !isBusiness(p))
  const base = `/companies/${encodeURIComponent(companyId)}`
  const lastMoved = (id: string) => outside.data?.events.filter((e) => e.pluginId === id).map((e) => e.receivedAt).sort().at(-1) ?? null

  return (
    <div className="mx-auto w-full max-w-5xl">
      <PageHeader title={INTEGRATIONS_TITLE} description="会社で使う外のサービスとのつながりです。鍵の中身は誰にも表示されません。業務の設定は「業務」にあります。" />
      {all.some(isBusiness) && (
        <Callout variant="info" role="status" className="mb-4"
          action={<Button asChild variant="outline" size="sm"><Link href={`${base}/business`}>業務を開く</Link></Button>}>
          業務（法人営業など）の設定は「業務」に移りました。
        </Callout>
      )}
      {role === null || list.loading ? (
        <ListSkeleton rows={3} />
      ) : list.error && !list.data ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : connectors.length === 0 ? (
        <EmptyState icon={PlugsConnected} title="使えるつなぎ先はまだありません" description="運用担当者が用意すると、ここに表示されます。" />
      ) : (
        <div className="overflow-hidden rounded-card border bg-card">
          <Table aria-label="つなぎ先の一覧">
            <TableHeader>
              <TableRow>
                <TableHead>名前</TableHead>
                <TableHead>状態</TableHead>
                <TableHead>準備</TableHead>
                <TableHead>使っている業務</TableHead>
                <TableHead>最後に動いた</TableHead>
                <TableHead><span className="sr-only">開く</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {connectors.map((item) => {
                const pkg = packageOf(item)
                const users = all.filter((p) => isBusiness(p) && packageOf(p)?.connector?.id === item.id)
                const at = lastMoved(item.id)
                return (
                  <PackageRow key={item.id} item={item} href={`${base}/integrations/${encodeURIComponent(item.id)}`}
                    line={[item.install?.version ?? pkg?.version, pkg?.host].filter(Boolean).join('・')}
                    cells={<>
                      <TableCell><ProgressPill rows={connectorRows(item, broker.data?.keys ?? null, null, labelOf(item)).filter((r) => r.id !== 'connector-readers')} /></TableCell>
                      <TableCell className="text-body">
                        {users.length === 0 ? <span className="text-muted-foreground">—</span>
                          : users.map((u) => <Link key={u.id} href={businessPath(companyId, u.id)} className="mr-2 underline-offset-4 hover:underline">{labelOf(u)}</Link>)}
                      </TableCell>
                      <TableCell className="text-body text-muted-foreground">{at ? formatDateTime(at) : '—'}</TableCell>
                    </>} />
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {isAdmin && (
        <div className="space-y-4 pt-8 pb-6">
          <div>
            <h2 className="text-title">どの会社にもあるサービス</h2>
            <p className="text-small text-muted-foreground">入れなくても使えます。</p>
          </div>
          <ConnectedServicesSection companyId={companyId} />
          <GoogleSection companyId={companyId} nameOf={nameOf} />
          <SlackSection companyId={companyId} nameOf={nameOf} />
        </div>
      )}
    </div>
  )
}
