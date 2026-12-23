'use client'

// A business's 「概要」 (the approved mock): 「動くまでの準備」 with its next step, then 「いまの動き」 (today's works against the
// day's cap, the events waiting, the stops apart from the setup) and 「使うつなぎ先」 side by side. Every fact is the
// server's, read when the page opens; nothing is stored.
import type { ReactNode } from 'react'
import Link from 'next/link'

import { audienceKey } from '@/components/business/business-audience'
import { SetupCard, setupHref } from '@/components/business/setup-section'
import { ROUTE_PROBLEM_TEXT } from '@/components/outside/outside-page'
import { InfoCard } from '@/components/plugins/detail-shell'
import { Callout } from '@/components/ui/callout'
import { ErrorState, ListSkeleton } from '@/components/app/states'
import { keyBrokerApi, outsideApi, pluginsApi, type PluginListItem } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { PROBLEM_TEXT } from '@/lib/integrations'
import { runningIssues, setupPath, shownPackage } from '@/lib/setup-path'
import { useQuery } from '@/lib/use-query'

export function BusinessOverview({ business, connector, stopped, connectorCard }: {
  business: PluginListItem
  connector: PluginListItem | null
  /** The line that its exchange with the connector is stopped (said once, in the setup card). */
  stopped: ReactNode
  connectorCard: ReactNode
}) {
  const { companyId } = useCompany()
  const pkg = shownPackage(business)
  const uses = pkg?.connector ?? null
  const cPkg = connector ? shownPackage(connector) : undefined
  const broker = useQuery(uses ? `broker:${companyId}` : null, () => keyBrokerApi.get(companyId))
  const connectorDetail = useQuery(uses && connector?.install && cPkg?.requiresReadScope !== false ? `plugin:${companyId}:${connector.id}` : null,
    () => pluginsApi.get(companyId, connector!.id))
  const roles = useQuery(business.install ? `plugin-roles:${companyId}:${business.id}` : null, () => pluginsApi.roles(companyId, business.id))
  // The same key as the 「手順」 tab's list (step-jobs.tsx): one read, and a choice made there shows here at once.
  const stepJobs = useQuery(business.install ? `plugin-step-jobs:${companyId}:${business.id}` : null, () => pluginsApi.stepJobs(companyId, business.id))
  const audience = useQuery(audienceKey(companyId, business), () => pluginsApi.audience(companyId, business.id))
  const routes = useQuery(uses ? `outside-routes:${companyId}` : null, () => outsideApi.routes(companyId))
  const endpoints = useQuery(uses && cPkg?.intake?.webhook ? `outside:${companyId}:${uses.id}` : null, () => outsideApi.endpoints(companyId, undefined, uses!.id))

  // A fact not read (failed, or still coming) is never taken as 「not set」: the card waits, or says it could not read.
  const facts = [broker, connectorDetail, roles, audience, stepJobs, routes, endpoints]
  const failed = facts.find((q) => q.error && !q.data)
  const loading = facts.some((q) => q.loading)
  const mine = (routes.data?.routes ?? []).filter((r) => r.pluginId === business.id)
  const rows = setupPath({
    business, connector, keys: broker.data?.keys ?? null, readScope: connectorDetail.data?.readScope ?? null,
    roles: roles.data?.roles ?? null, audienceChosen: audience.data?.chosen ?? null, stepJobs: stepJobs.data?.steps ?? null, routes: mine, endpoints: (endpoints.data?.endpoints ?? []).filter((e) => e.pluginId === uses?.id),
  })
  const issues = runningIssues(business, uses ? connector : null, mine)
  const made = mine.reduce((n, r) => n + r.madeToday, 0)
  const cap = mine.reduce((n, r) => n + r.dailyCap, 0)
  const waiting = mine.reduce((n, r) => n + r.waiting, 0)
  const workHref = `/companies/${encodeURIComponent(companyId)}/business/${encodeURIComponent(business.id)}?tab=work`

  return (
    <>
      {failed ? <ErrorState error={failed.error} onRetry={() => facts.forEach((q) => q.error && q.reload())} />
        : loading ? <ListSkeleton rows={3} />
        : <SetupCard title="動くまでの準備" description="上から順に進めると、この業務が動き始めます。" rows={rows} notNeededTitle="この業務には要らない準備"
          hrefOf={(row) => setupHref(companyId, row, business.id, uses?.id ?? null)} stopped={stopped} />}
      <div className="grid gap-6 md:grid-cols-2">
        <InfoCard title="いまの動き" label="いまの動き" action={mine.length > 0 ? <Link href={workHref} className="text-small underline underline-offset-4">仕事を見る</Link> : undefined}>
          {mine.length === 0 ? <p className="text-body text-muted-foreground">知らせから始まる仕事は、まだ動いていません。</p> : (
            <dl className="grid grid-cols-2 gap-4">
              <div><dt className="text-small text-muted-foreground">今日の仕事</dt><dd className="text-title">{made} <span className="text-small text-muted-foreground">/ {cap}件</span></dd></div>
              <div><dt className="text-small text-muted-foreground">待っている知らせ</dt><dd className="text-title">{waiting} <span className="text-small text-muted-foreground">件</span></dd></div>
            </dl>
          )}
          {issues.length > 0 && (
            <div className="mt-3 space-y-2">
              {issues.map((i) => (
                <Callout key={i.id} variant={i.problem === 'stopped' ? 'paused' : 'warning'} role="status">
                  {i.label}：{i.kind === 'plugin' ? PROBLEM_TEXT[i.problem as keyof typeof PROBLEM_TEXT] : ROUTE_PROBLEM_TEXT[i.problem] ?? i.problem}
                </Callout>
              ))}
            </div>
          )}
        </InfoCard>
        {connectorCard}
      </div>
    </>
  )
}
