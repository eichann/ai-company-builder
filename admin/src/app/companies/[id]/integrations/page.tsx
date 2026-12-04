'use client'

// 「つなぎ先」: connecting the company to outside services (connector plugins, milestone 3 P8,
// `.claude/rules/plugins.md`). Owner/admin only. The connectors the company may use, each with its
// state and a page of its own (`[pluginId]`: version, key, who may read it, on / off, history), then
// the services every company has (Google, Slack). The businesses that use them (法人営業…) are on
// 「業務」 (管理画面の整理 段1, owner decision 2026-12-04): this page names none of their settings.
import Link from 'next/link'
import { PlugsConnected } from '@phosphor-icons/react'

import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { OwnersOnly, StatusBadge, isBusiness, labelOf, memberName, packageOf } from '@/components/plugins/plugin-parts'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { companiesApi, pluginsApi, type PluginListItem } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { PROBLEM_TEXT } from '@/lib/integrations'
import { useQuery } from '@/lib/use-query'
import { ConnectedServicesSection } from './connected-services'
import { INTEGRATIONS_TITLE } from './connector-detail'
import { GoogleSection } from './google'
import { SlackSection } from './slack'

export default function IntegrationsPage() {
  const { companyId, role, isAdmin } = useCompany()
  const list = useQuery(isAdmin ? `plugins:${companyId}` : null, () => pluginsApi.list(companyId))
  const members = useQuery(isAdmin ? `members:${companyId}` : null, () => companiesApi.getMembers(companyId))

  if (role !== null && !isAdmin) return <OwnersOnly title={INTEGRATIONS_TITLE} />

  const nameOf = memberName(members.data)
  const all = list.data?.plugins ?? []
  const connectors = all.filter((p) => !isBusiness(p))
  const base = `/companies/${encodeURIComponent(companyId)}`

  return (
    <>
      <PageHeader title={INTEGRATIONS_TITLE} />
      <div className="-mt-2 mb-6 max-w-3xl space-y-2 text-body text-muted-foreground">
        <p>
          会社で使っている外のサービス（HubSpot など）とのつながりです。版・鍵・読める人・オン／オフをここで決めます。
          鍵の中身は誰にも表示されません。
        </p>
      </div>
      {all.some(isBusiness) && (
        <Callout variant="info" role="status" className="mb-4 max-w-3xl"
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
        <div className="space-y-4 pb-4">
          {connectors.map((item) => <ConnectorSummary key={item.id} item={item} href={`${base}/integrations/${encodeURIComponent(item.id)}`} />)}
        </div>
      )}
      {isAdmin && (
        <div className="space-y-4 pb-6">
          <ConnectedServicesSection companyId={companyId} />
          <GoogleSection companyId={companyId} nameOf={nameOf} />
          <SlackSection companyId={companyId} nameOf={nameOf} />
        </div>
      )}
    </>
  )
}

function ConnectorSummary({ item, href }: { item: PluginListItem; href: string }) {
  const pkg = packageOf(item)
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <PlugsConnected size={16} />
            {labelOf(item)}
            {item.install && <span className="text-body font-normal text-muted-foreground">{item.install.version}</span>}
            <StatusBadge item={item} />
          </CardTitle>
          <CardDescription>送り先：{pkg?.host || '—'}</CardDescription>
          {item.install?.problem && item.install.problem !== 'off' && <CardDescription>{PROBLEM_TEXT[item.install.problem]}</CardDescription>}
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href={href} aria-label={`${labelOf(item)} を${item.install ? '開く' : '使い始める'}`}>{item.install ? '開く' : '使い始める'}</Link>
        </Button>
      </CardHeader>
    </Card>
  )
}
