'use client'

// 「業務」 (管理画面の整理, owner decisions D1・D7 2026-12-04; the approved mock): the company's business plugins as a table
// (名前 · 状態 · 最後に動いた · ›), each on a page of its own with tabs — apart from 「つなぎ先」, which keeps the outside
// services only. Owners and admins only (the server answers anyone else 403; the page then loads nothing). A connector's
// id opened here goes to its page on 「つなぎ先」.
import { useEffect, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Briefcase, CaretRight } from '@phosphor-icons/react'

import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { BusinessDetail, businessDescription } from '@/components/business/business-detail'
import { OwnersOnly, StatusBadge, isBusiness, labelOf, memberName, packageOf } from '@/components/plugins/plugin-parts'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { companiesApi, keyBrokerApi, outsideApi, pluginsApi, type PluginListItem } from '@/lib/api'
import { leftToDo, setupPath, type SetupRow } from '@/lib/setup-path'
import { ProgressPill } from '@/components/business/setup-section'
import { useCompany } from '@/lib/company-context'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'

export const BUSINESS_TITLE = '業務'

export const businessPath = (companyId: string, pluginId?: string) =>
  `/companies/${encodeURIComponent(companyId)}/business${pluginId ? `/${encodeURIComponent(pluginId)}` : ''}`

/** A business's connector as the list shows it (null: it uses none, or the connector is not on the shelf). */
export const connectorOf = (all: PluginListItem[], business: PluginListItem) => {
  const id = packageOf(business)?.connector?.id
  return id ? all.find((p) => p.id === id && !isBusiness(p)) ?? null : null
}

/** The rows of a list of packages: name and line, state, the extra cells, and the whole row leading to its page. */
export function PackageRow({ item, href, line, cells }: { item: PluginListItem; href: string; line: ReactNode; cells: ReactNode }) {
  return (
    <TableRow>
      <TableCell className="py-3">
        <Link href={href} className="font-medium underline-offset-4 hover:underline" aria-label={`${labelOf(item)} を開く`}>{labelOf(item)}</Link>
        <div className="text-small text-muted-foreground">{line}</div>
      </TableCell>
      <TableCell><StatusBadge item={item} /></TableCell>
      {cells}
      <TableCell className="w-8 text-muted-foreground"><Link href={href} tabIndex={-1} aria-hidden><CaretRight size={14} /></Link></TableCell>
    </TableRow>
  )
}

/**
 * Each business's setup rows as the list answers tell them (its connector, its key, its switch, its kinds of work): the
 * readers, the roles and who sees the records need the detail and are said on its page (`readScope`, `roles`, `audienceChosen` unknown here).
 */
export function useListSetup(enabled: boolean) {
  const { companyId } = useCompany()
  const list = useQuery(enabled ? `plugins:${companyId}` : null, () => pluginsApi.list(companyId))
  const broker = useQuery(enabled ? `broker:${companyId}` : null, () => keyBrokerApi.get(companyId))
  const routes = useQuery(enabled ? `outside-routes:${companyId}` : null, () => outsideApi.routes(companyId))
  const all = list.data?.plugins ?? []
  const rowsOf = (business: PluginListItem): SetupRow[] => setupPath({
    business, connector: connectorOf(all, business), keys: broker.data?.keys ?? null, readScope: null, roles: null, audienceChosen: null, stepJobs: null,
    routes: (routes.data?.routes ?? []).filter((r) => r.pluginId === business.id), endpoints: [],
  }).filter((r) => r.id !== 'connector-readers' && r.id !== 'endpoint')
  return { list, broker, rowsOf, ready: !!list.data && !!broker.data }
}

/** ホーム's line (段4): the businesses in use with setup left, each to its page. Owners and admins only. */
export function BusinessesLeftCard() {
  const { companyId, isAdmin } = useCompany()
  const { list, rowsOf, ready } = useListSetup(isAdmin)
  if (!isAdmin || !ready) return null
  const waiting = (list.data?.plugins ?? []).filter((p) => isBusiness(p) && p.install)
    .map((p) => ({ p, left: leftToDo(rowsOf(p)) })).filter((x) => x.left.length > 0)
  if (waiting.length === 0) return null
  return (
    <section aria-label="準備が残っている業務" className="overflow-hidden rounded-card border bg-card">
      <div className="border-b px-5 py-3">
        <h2 className="flex items-center gap-2 text-title"><Briefcase size={16} />準備が残っている業務</h2>
        <p className="text-small text-muted-foreground">使い始めた業務で、動くまでにまだやることがあります。</p>
      </div>
      <ul className="divide-y">
        {waiting.map(({ p, left }) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-body">
            <span className="font-medium">{labelOf(p)}</span>
            <span className="min-w-0 flex-1 text-muted-foreground">次にやること：{left[0].label}</span>
            <Link href={businessPath(companyId, p.id)} className="text-small underline underline-offset-4" aria-label={`${labelOf(p)} を開く`}>開く</Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function BusinessListPage() {
  const { companyId, role, isAdmin } = useCompany()
  const { list, rowsOf } = useListSetup(isAdmin)
  // 「最後に動いた」: the newest work of each business (the company's newest 100; a quiet business shows —).
  const works = useQuery(isAdmin ? `outside-works:${companyId}` : null, () => outsideApi.works(companyId))

  if (role !== null && !isAdmin) return <OwnersOnly title={BUSINESS_TITLE} />
  const items = (list.data?.plugins ?? []).filter(isBusiness)
  const lastMoved = (id: string) => works.data?.works.filter((w) => w.pluginId === id).map((w) => w.updatedAt).sort().at(-1) ?? null

  return (
    <div className="mx-auto w-full max-w-5xl">
      <PageHeader title={BUSINESS_TITLE}
        description="会社で使う仕事のまとまりです。それぞれ、役割・手順・知らせから始まる仕事を決めます。外のサービスとのつながりと鍵は「つなぎ先」にあります。" />
      {/* 「外から届く知らせ」 moved (段3); its old address leads here. */}
      <Callout variant="info" role="status" className="mb-4"
        action={<Button asChild variant="outline" size="sm"><Link href={`/companies/${encodeURIComponent(companyId)}/integrations`}>つなぎ先を開く</Link></Button>}>
        「外から届く知らせ」は分かれました。知らせから始まる仕事の担当者と結末は各業務の「仕事」に、受け口と届いた知らせは各つなぎ先の「知らせ」にあります。
      </Callout>
      {role === null || list.loading ? (
        <ListSkeleton rows={3} />
      ) : list.error && !list.data ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : items.length === 0 ? (
        <EmptyState icon={Briefcase} title="使える業務はまだありません" description="運用担当者が用意すると、ここに表示されます。" />
      ) : (
        <div className="overflow-hidden rounded-card border bg-card">
          <Table aria-label="業務の一覧">
            <TableHeader>
              <TableRow>
                <TableHead>名前</TableHead>
                <TableHead>状態</TableHead>
                <TableHead>準備</TableHead>
                <TableHead>最後に動いた</TableHead>
                <TableHead><span className="sr-only">開く</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const pkg = packageOf(item)
                const at = lastMoved(item.id)
                return (
                  <PackageRow key={item.id} item={item} href={businessPath(companyId, item.id)}
                    line={pkg?.connector ? `つなぎ先「${pkg.connector.label}」を使う業務です` : businessDescription(pkg, null)}
                    cells={<>
                      <TableCell><ProgressPill rows={rowsOf(item)} /></TableCell>
                      <TableCell className="text-body text-muted-foreground">{at ? formatDateTime(at) : '—'}</TableCell>
                    </>} />
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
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
  if (role === null || list.loading || elsewhere) return <ListSkeleton rows={3} />
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.reload} />
  if (!item) {
    return (
      <>
        <PageHeader title={BUSINESS_TITLE} />
        <EmptyState icon={Briefcase} title="この業務は見つかりません" description="「業務」の一覧から選んでください。" />
      </>
    )
  }
  return <BusinessDetail item={item} connector={connectorOf(list.data?.plugins ?? [], item)} nameOf={memberName(members.data)} onChanged={list.reload} members={members.data ?? []} />
}
