'use client'

// 「業務」 (管理画面の整理, owner decisions D1・D7 2026-12-04): the company's business plugins, each on a
// page of its own — apart from 「つなぎ先」, which keeps the outside services only. Owners and admins
// only (the server answers anyone else 403; the page then loads nothing). A connector's id opened
// here goes to its page on 「つなぎ先」.
import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Briefcase } from '@phosphor-icons/react'

import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { BusinessDetail, ConnectionStatus, businessDescription } from '@/components/business/business-detail'
import { DetailTitle, OwnersOnly, StatusBadge, isBusiness, labelOf, memberName, packageOf } from '@/components/plugins/plugin-parts'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { companiesApi, pluginsApi, type PluginListItem } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { PROBLEM_TEXT, CONNECTOR_PROBLEMS } from '@/lib/integrations'
import { useQuery } from '@/lib/use-query'

export const BUSINESS_TITLE = '業務'

const businessPath = (companyId: string, pluginId?: string) =>
  `/companies/${encodeURIComponent(companyId)}/business${pluginId ? `/${encodeURIComponent(pluginId)}` : ''}`

export function BusinessListPage() {
  const { companyId, role, isAdmin } = useCompany()
  const list = useQuery(isAdmin ? `plugins:${companyId}` : null, () => pluginsApi.list(companyId))

  if (role !== null && !isAdmin) return <OwnersOnly title={BUSINESS_TITLE} />
  const items = (list.data?.plugins ?? []).filter(isBusiness)

  return (
    <>
      <PageHeader title={BUSINESS_TITLE} />
      <div className="-mt-2 mb-6 max-w-3xl space-y-2 text-body text-muted-foreground">
        <p>
          会社で使う仕事のまとまり（法人営業など）です。それぞれ、役割・手順・記録の読み替え表を決めます。
          外のサービス（HubSpot など）とのつながりと鍵は「つなぎ先」にあります。
        </p>
      </div>
      {role === null || list.loading ? (
        <ListSkeleton rows={3} />
      ) : list.error && !list.data ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : items.length === 0 ? (
        <EmptyState icon={Briefcase} title="使える業務はまだありません" description="運用担当者が用意すると、ここに表示されます。" />
      ) : (
        <div className="space-y-4 pb-4">
          {items.map((item) => <BusinessSummary key={item.id} item={item} href={businessPath(companyId, item.id)} />)}
        </div>
      )}
    </>
  )
}

function BusinessSummary({ item, href }: { item: PluginListItem; href: string }) {
  const pkg = packageOf(item)
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <Briefcase size={16} />
            {labelOf(item)}
            <StatusBadge item={item} />
          </CardTitle>
          <CardDescription>{businessDescription(pkg, pkg?.connector ?? null)}</CardDescription>
          {item.install?.problem && !CONNECTOR_PROBLEMS.includes(item.install.problem) && <CardDescription>{PROBLEM_TEXT[item.install.problem]}</CardDescription>}
          <ConnectionStatus item={item} pkg={pkg} />
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href={href} aria-label={`${labelOf(item)} を${item.install ? '開く' : '使い始める'}`}>{item.install ? '開く' : '使い始める'}</Link>
        </Button>
      </CardHeader>
    </Card>
  )
}

export function BusinessDetailPage({ pluginId }: { pluginId: string }) {
  const { companyId, role, isAdmin } = useCompany()
  const router = useRouter()
  const list = useQuery(isAdmin ? `plugins:${companyId}` : null, () => pluginsApi.list(companyId))
  const members = useQuery(isAdmin ? `members:${companyId}` : null, () => companiesApi.getMembers(companyId))
  const item = list.data?.plugins.find((p) => p.id === pluginId) ?? null
  // A connector opened here (an old link): its own page on 「つなぎ先」.
  const elsewhere = item !== null && !isBusiness(item)
  useEffect(() => {
    if (elsewhere) router.replace(`/companies/${encodeURIComponent(companyId)}/integrations/${encodeURIComponent(pluginId)}`)
  }, [elsewhere, router, companyId, pluginId])

  if (role !== null && !isAdmin) return <OwnersOnly title={BUSINESS_TITLE} />

  return (
    <>
      <DetailTitle place={BUSINESS_TITLE} href={businessPath(companyId)} label={item ? labelOf(item) : pluginId} />
      <PageHeader title={item ? labelOf(item) : BUSINESS_TITLE} />
      {role === null || list.loading || elsewhere ? (
        <ListSkeleton rows={3} />
      ) : list.error && !list.data ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : !item ? (
        <EmptyState icon={Briefcase} title="この業務は見つかりません" description="「業務」の一覧から選んでください。" />
      ) : (
        <div className="pb-6">
          <BusinessDetail item={item} nameOf={memberName(members.data)} onChanged={list.reload} members={members.data ?? []} />
        </div>
      )}
    </>
  )
}
