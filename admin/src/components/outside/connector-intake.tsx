'use client'

// A connector's 「知らせ」 tab (管理画面の整理 段3, owner decision D2; the approved mock): how its events reach ACB — the lists
// ACB reads and how often, and its endpoint (made only when the server says the connector takes one: `intake.webhook`;
// 「要りません」 for one that only reads its list) — and the events that came from it, narrowed by the server (`?pluginId=`)
// and again here, so an older server's whole list never shows another connector's. Ids, states and times, never a body.
import { useState } from 'react'
import { toast } from 'sonner'
import { Circle, RadioButton } from '@phosphor-icons/react'

import { ErrorState, ListSkeleton } from '@/components/app/states'
import { EndpointRow, EVENT_STATE_TEXT } from '@/components/outside/outside-page'
import { SecretOnce } from '@/components/outside/secret-once'
import { InfoCard, SettingsCard } from '@/components/plugins/detail-shell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { outsideApi, type OutsideEventView, type PluginPackageView, type WebhookEndpointView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { everyWords } from '@/lib/integrations'
import { useQuery } from '@/lib/use-query'

/** One way of receiving, as a row of the card: chosen (the connector's own way), or not used, or one to set up. */
function Way({ on, title, badge, help, children }: { on: boolean; title: string; badge?: string; help: string; children?: React.ReactNode }) {
  const Icon = on ? RadioButton : Circle
  return (
    <div className="flex gap-3 px-5 py-3" data-way={title}>
      <Icon size={18} weight={on ? 'fill' : 'regular'} className={on ? 'mt-0.5 shrink-0 text-primary' : 'mt-0.5 shrink-0 text-muted-foreground'} aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={on ? 'text-body font-medium' : 'text-body text-muted-foreground'}>{title}</span>
          {badge && <Badge variant="neutral">{badge}</Badge>}
        </div>
        <p className="text-small text-muted-foreground">{help}</p>
        {children}
      </div>
    </div>
  )
}

export function ConnectorIntakeSection({ pluginId, label, intake, usedBy }: {
  pluginId: string
  label: string
  /** From the server's answer; undefined = an older server (not known). */
  intake: PluginPackageView['intake']
  /** The businesses using this connector, by name (an event's 「使った業務」 when it became a work). */
  usedBy: string[]
}) {
  const { companyId } = useCompany()
  const view = useQuery(`outside:${companyId}:${pluginId}`, () => outsideApi.endpoints(companyId, undefined, pluginId))
  const [secret, setSecret] = useState<{ url: string; secret: string } | null>(null)
  const [older, setOlder] = useState<{ events: OutsideEventView[]; next: string | null } | null>(null)

  const run = async (what: string, act: () => Promise<{ endpoint: WebhookEndpointView; secret: string } | WebhookEndpointView>) => {
    try {
      const answer = await act()
      if ('secret' in answer) setSecret({ url: answer.endpoint.url, secret: answer.secret })
      view.reload()
    } catch (err) {
      toast.error(what, { description: describeError(err) })
    }
  }

  const endpoints = (view.data?.endpoints ?? []).filter((e) => e.pluginId === pluginId)
  const events = [...(view.data?.events ?? []), ...(older?.events ?? [])].filter((e) => e.pluginId === pluginId)
  const next = older ? older.next : view.data?.nextBefore ?? null
  const more = async () => {
    if (!next) return
    try {
      const page = await outsideApi.endpoints(companyId, next, pluginId)
      setOlder((o) => ({ events: [...(o?.events ?? []), ...page.events], next: page.nextBefore }))
    } catch (err) {
      toast.error('読み込めませんでした', { description: describeError(err) })
    }
  }
  const polls = intake?.polls ?? []
  // Not offered when the server says the declaration takes none; an older server does not say: offered as before (its
  // refusal says why when it cannot).
  const noEndpoint = intake?.webhook === false && endpoints.length === 0

  return (
    <>
      {secret && <SecretOnce url={secret.url} secret={secret.secret} onDone={() => setSecret(null)} />}
      <SettingsCard title="受け取り方" description="知らせの受け取り方は、つなぎ先ごとに決まっています。">
        {polls.map((p) => (
          <Way key={p.name} on title={`${everyWords(p.every)}ごとに読みにいく`} badge="このつなぎ先の受け取り方"
            help="使う業務の「知らせから始まる仕事」がオンのときだけ読みにいきます。読めなかったことは業務の「仕事」に出ます。" />
        ))}
        {noEndpoint ? (
          <Way on={false} title="受け口で受け取る" badge="要りません"
            help="外のサービスから送ってもらう受け口です。このつなぎ先は受け口を使わないので、作る必要はありません。" />
        ) : (
          <Way on={endpoints.length > 0} title="受け口で受け取る" badge={endpoints.length > 0 ? 'このつなぎ先の受け取り方' : polls.length > 0 ? 'おすすめ（すぐ届きます）' : undefined}
            help="外のサービスから送ってもらう受け口です。URL と秘密を、外のサービスの側に入れます。">
            {view.error ? <ErrorState error={view.error} onRetry={view.reload} /> : view.loading ? <ListSkeleton rows={1} /> : (
              endpoints.length > 0 ? endpoints.map((e) => <EndpointRow key={e.id} endpoint={e} run={run} />) : (
                <Button variant="outline" size="sm" onClick={() => void run('受け口を作れませんでした', () => outsideApi.createEndpoint(companyId, pluginId))}>
                  「{label}」の受け口を作る
                </Button>
              )
            )}
          </Way>
        )}
      </SettingsCard>

      <InfoCard title="届いた知らせ" label="届いた知らせ" action={<span className="text-small text-muted-foreground">新しい順・このつなぎ先の分だけ</span>}>
        {view.error ? <ErrorState error={view.error} onRetry={view.reload} /> : view.loading ? <ListSkeleton rows={2} /> : events.length === 0 ? <p className="text-body text-muted-foreground">まだ届いていません。</p> : (
          <Table aria-label="届いた知らせの一覧">
            <TableHeader>
              <TableRow><TableHead>届いた時刻</TableHead><TableHead>知らせ</TableHead><TableHead>状態</TableHead><TableHead>使った業務</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {events.map((ev) => (
                <TableRow key={ev.id}>
                  <TableCell className="text-body">{formatDateTime(ev.receivedAt)}</TableCell>
                  <TableCell><span className="font-mono text-small">{ev.type}</span> <span className="font-mono text-small text-muted-foreground">{ev.externalId}</span></TableCell>
                  <TableCell>
                    <Badge variant={ev.test ? 'neutral' : ev.state === 'received' ? 'warning' : ev.state === 'routed' ? 'success' : ev.state === 'unroutable' ? 'danger' : 'neutral'}>
                      {ev.test ? '試し' : EVENT_STATE_TEXT[ev.state ?? ''] ?? '受け取りました'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-body">{ev.routedWorkId && usedBy.length === 1 ? usedBy[0] : ev.routedWorkId ? '仕事あり' : '—'}</TableCell>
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
