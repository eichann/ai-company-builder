'use client'

// 外から届く知らせ (owners and admins; .claude/rules/webhooks.md, outside-works.md): the endpoint an outside service sends
// to (its URL, its secret shown once, a normal rotation, an emergency revocation, on / off), who each kind of work an
// event starts goes to (its responsible member, on / off, the day's cap), and what came: events and works by id, state
// and time only — never a body. Every rule is the server's; this page only shows and asks.
import { useState } from 'react'
import { toast } from 'sonner'
import { ShieldSlash, Tray } from '@phosphor-icons/react'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { companiesApi, outsideApi, pluginsApi, type Member, type OutsideWorkRouteView, type WebhookEndpointView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'
import { OUTSIDE_WORK_DAILY_CAP_MAX } from '../../../../shared/core/ai-runs'
import { OUTSIDE_WORK_CANDIDATES_MAX, OUTSIDE_WORK_HANDOVER_DEFAULT_MINUTES, OUTSIDE_WORK_HANDOVER_MAX_MINUTES, OUTSIDE_WORK_HANDOVER_MIN_MINUTES } from '../../../../shared/core/outside-work-handover'
import { OutcomeCounts } from './outcome-counts'
import { SecretOnce } from './secret-once'

export const ENDPOINT_PROBLEM_TEXT: Record<string, string> = {
  off: '止めています', 'connector-missing': 'つなぎ先が入っていません', 'connector-off': 'つなぎ先が止まっています',
  'connector-stopped': '運用担当者が止めています', 'package-changed': 'つなぎ先の版が変わりました', 'no-signature': 'このつなぎ先は知らせの署名を宣言していません',
  'connection-changed': 'つなぎ先のアカウントが変わりました。秘密を作り直してください', 'secret-unreadable': '秘密が読めません。作り直してください', 'vault-off': '鍵の金庫が使えません',
}
export const ROUTE_PROBLEM_TEXT: Record<string, string> = {
  'not-set': '担当者が決まっていません', off: '止めています', 'plugin-not-running': '業務のプラグインが動いていません',
  'responsible-not-allowed': '担当者がこの仕事の問い合わせを読めません（役割を割り当ててください）',
  'backup-not-allowed': '代わりに拾う人のだれかが、この仕事の問い合わせを読めません（その人は飛ばします。役割を割り当ててください）',
  'auto-run-company-off': '会社の「AI に押さなくても仕事を進めさせる」が切れています。仕事は担当者に届きますが、AI は進めません（詳しい設定 › 仕事の進め方で入れられます）',
  'auto-run-member-off': '担当者が自分の「AI が自動で進める」を切っています。仕事は担当者に届きますが、AI は進めません（担当者のアプリの「設定 › AI に任せること」で入れられます）',
  'daily-cap-reached': '今日の上限に達しました。残りの知らせは明日まで待ちます（上限を上げると、すぐに仕事になります）',
  'poll-failed': 'つなぎ先の知らせの一覧を読めませんでした。つなぎ先の様子を確かめてください（読めるようになると、自動で続きから読みます）',
}
export const EVENT_STATE_TEXT: Record<string, string> = {
  received: '待っています', routed: '仕事になりました', unroutable: '仕事にできませんでした', 'before-start': '始める前に起きた知らせです（仕事にしません）',
}

export function OutsidePage() {
  const { companyId, isAdmin } = useCompany()
  const view = useQuery(isAdmin ? `outside:${companyId}` : null, () => outsideApi.endpoints(companyId))
  const routes = useQuery(isAdmin ? `outside-routes:${companyId}` : null, () => outsideApi.routes(companyId))
  const works = useQuery(isAdmin ? `outside-works:${companyId}` : null, () => outsideApi.works(companyId))
  const plugins = useQuery(isAdmin ? `plugins:${companyId}` : null, () => pluginsApi.list(companyId))
  const members = useQuery(isAdmin ? `members:${companyId}` : null, () => companiesApi.getMembers(companyId))
  const [secret, setSecret] = useState<{ url: string; secret: string } | null>(null)

  if (!isAdmin) return <EmptyState icon={ShieldSlash} title="このページはオーナーと管理者だけが使えます" />
  if (view.error) return <ErrorState error={view.error} onRetry={view.reload} />
  if (view.loading || !view.data) return <ListSkeleton />

  const endpoints = view.data.endpoints
  const installed = (plugins.data?.plugins ?? []).filter(p => p.install && !endpoints.some(e => e.pluginId === p.id))
  const run = async (what: string, act: () => Promise<{ endpoint: WebhookEndpointView; secret: string } | WebhookEndpointView>) => {
    try {
      const answer = await act()
      if ('secret' in answer) setSecret({ url: answer.endpoint.url, secret: answer.secret })
      view.reload()
    } catch (err) {
      toast.error(what, { description: describeError(err) })
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="外から届く知らせ" description="外のサービスから届く知らせの受け口と、知らせから始まる仕事の担当者です。中身（本文）はここには出ません。" />
      {secret && <SecretOnce url={secret.url} secret={secret.secret} onDone={() => setSecret(null)} />}

      <section className="space-y-3" aria-label="受け口">
        <h2 className="text-title">受け口</h2>
        {endpoints.length === 0 && <p className="text-body text-muted-foreground">まだ受け口はありません。</p>}
        {endpoints.map(e => <EndpointRow key={e.id} endpoint={e} run={run} />)}
        {installed.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {installed.map(p => (
              <Button key={p.id} variant="outline" onClick={() => void run('受け口を作れませんでした', () => outsideApi.createEndpoint(companyId, p.id))}>
                「{p.versions.at(-1)?.label ?? p.id}」の受け口を作る
              </Button>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3" aria-label="仕事の担当者">
        <h2 className="text-title">知らせから始まる仕事</h2>
        {routes.error ? <ErrorState error={routes.error} onRetry={routes.reload} />
          : (routes.data?.routes ?? []).length === 0 ? <p className="text-body text-muted-foreground">知らせから始まる仕事を宣言した業務のプラグインはありません。</p>
            : routes.data!.routes.map(r => (
              <RouteRow key={`${r.pluginId}:${r.work}:${r.responsibleUserId}:${r.enabled}:${r.dailyCap}:${(r.backupUserIds ?? []).join(',')}:${r.handoverMinutes}`} route={r} members={members.data ?? []}
                onSaved={(next) => routes.setData(() => next)} />
            ))}
      </section>

      <section className="space-y-2" aria-label="仕事の結末">
        <h2 className="text-title">この2週間の結末</h2>
        <OutcomeCounts companyId={companyId} />
      </section>

      <section className="space-y-2" aria-label="届いた知らせ">
        <h2 className="text-title">届いた知らせ（新しい順）</h2>
        {view.data.events.length === 0 ? <EmptyState icon={Tray} title="まだ届いていません" /> : (
          <Card className="divide-y">
            {view.data.events.map(ev => (
              <div key={ev.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-body">
                <span className="font-mono text-small">{ev.type}</span>
                <Badge variant={ev.test ? 'neutral' : ev.state === 'received' ? 'warning' : ev.state === 'unroutable' ? 'danger' : 'neutral'}>{ev.test ? '試し' : EVENT_STATE_TEXT[ev.state ?? ''] ?? '受け取りました'}</Badge>
                <span className="text-muted-foreground">{formatDateTime(ev.receivedAt)}</span>
                <span className="font-mono text-small text-muted-foreground">{ev.externalId}</span>
              </div>
            ))}
          </Card>
        )}
      </section>

      <section className="space-y-2" aria-label="仕事">
        <h2 className="text-title">仕事（新しい順）</h2>
        {(works.data?.works ?? []).length === 0 ? <p className="text-body text-muted-foreground">まだ仕事はありません。</p> : (
          <Card className="divide-y">
            {works.data!.works.map(w => (
              <div key={w.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-body">
                <span>{w.label}</span>
                <span className="font-mono text-small text-muted-foreground">{w.subject}</span>
                <span className="text-muted-foreground">{w.status}</span>
                <span className="text-muted-foreground">{formatDateTime(w.updatedAt)}</span>
                {w.handover && !w.takenRank
                  ? <span className="text-muted-foreground">まだだれも拾っていません（1番目：{nameOf(members.data, w.responsibleUserId)}）</span>
                  : <span className="text-muted-foreground">担当：{nameOf(members.data, w.responsibleUserId)}</span>}
                {w.handover && w.takenRank && w.takenAt
                  && <span className="text-muted-foreground">{w.takenRank}番目の人が{Math.max(0, Math.round((Date.parse(w.takenAt) - Date.parse(w.createdAt)) / 60_000))}分後に拾いました</span>}
              </div>
            ))}
          </Card>
        )}
      </section>
    </div>
  )
}

const nameOf = (members: Member[] | undefined, id: string) => {
  const m = members?.find(x => x.userId === id)
  return m ? m.name || m.email || '名前未設定' : 'もういない人'
}

function EndpointRow({ endpoint: e, run }: {
  endpoint: WebhookEndpointView
  run: (what: string, act: () => Promise<{ endpoint: WebhookEndpointView; secret: string } | WebhookEndpointView>) => Promise<void>
}) {
  const { companyId } = useCompany()
  const [revoking, setRevoking] = useState(false)
  return (
    <Card className="space-y-2 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-body font-medium">{e.label}</span>
        <Badge variant={e.problem ? 'warning' : 'success'}>{e.problem ? ENDPOINT_PROBLEM_TEXT[e.problem] ?? '使えません' : '受け取れます'}</Badge>
        <span className="ml-auto flex items-center gap-2 text-small">
          受け取る
          <Switch checked={e.enabled} aria-label={`「${e.label}」の受け口を使う`}
            onClick={() => void run(e.enabled ? '止められませんでした' : '使えるようにできませんでした', () => outsideApi.setEndpointEnabled(companyId, e.id, !e.enabled))} />
        </span>
      </div>
      <div className="font-mono text-small break-all">{e.url}</div>
      <div className="text-small text-muted-foreground">
        最後に受け取った時刻：{e.lastReceivedAt ? formatDateTime(e.lastReceivedAt) : 'まだありません'}
        {e.previousValidUntil && `・前の秘密は ${formatDateTime(e.previousValidUntil)} まで使えます`}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => void run('秘密を作り直せませんでした', () => outsideApi.rotateSecret(companyId, e.id, e.secretVersion))}>秘密を作り直す（前の秘密もしばらく使えます）</Button>
        <Button variant="destructive" size="sm" onClick={() => setRevoking(true)}>今すぐ秘密を無効にする</Button>
      </div>
      <ConfirmDialog open={revoking} onOpenChange={setRevoking} title="今の秘密を今すぐ無効にしますか？"
        description="漏れたかもしれないときに使います。新しい秘密を作り、今の秘密はすぐに使えなくなります。外のサービスに新しい秘密を入れるまで、知らせは届きません。"
        confirmLabel="今すぐ無効にする" onConfirm={() => run('無効にできませんでした', () => outsideApi.revokeSecret(companyId, e.id, e.secretVersion))} />
    </Card>
  )
}

function RouteRow({ route: r, members, onSaved }: { route: OutsideWorkRouteView; members: Member[]; onSaved: (next: { routes: OutsideWorkRouteView[] }) => void }) {
  const { companyId } = useCompany()
  const [who, setWho] = useState(r.responsibleUserId ?? '')
  const [cap, setCap] = useState(String(r.dailyCap))
  const [backups, setBackups] = useState<string[]>(() => {
    const b = [...(r.backupUserIds ?? [])]
    while (b.length < OUTSIDE_WORK_CANDIDATES_MAX - 1) b.push('')
    return b
  })
  const [wait, setWait] = useState(String(r.handoverMinutes ?? OUTSIDE_WORK_HANDOVER_DEFAULT_MINUTES))
  const [busy, setBusy] = useState(false)
  const capNumber = Number(cap)
  const capValid = Number.isInteger(capNumber) && capNumber >= 1 && capNumber <= OUTSIDE_WORK_DAILY_CAP_MAX
  const chosen = backups.filter(Boolean)
  const listValid = !chosen.includes(who) && new Set(chosen).size === chosen.length
  const waitNumber = Number(wait)
  const waitValid = Number.isInteger(waitNumber) && waitNumber >= OUTSIDE_WORK_HANDOVER_MIN_MINUTES && waitNumber <= OUTSIDE_WORK_HANDOVER_MAX_MINUTES
  const valid = !!who && capValid && listValid && waitValid
  const save = async (enabled: boolean) => {
    if (!valid) return
    setBusy(true)
    try {
      onSaved(await outsideApi.setRoute(companyId, r.pluginId, r.work, { responsibleUserId: who, enabled, dailyCap: capNumber, backupUserIds: chosen, handoverMinutes: waitNumber }))
      toast.success(`「${r.label}」を保存しました`)
    } catch (err) {
      toast.error('保存できませんでした', { description: describeError(err) })
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-body font-medium">{r.label}</span>
        <Badge variant={r.problem ? 'warning' : 'success'}>{r.problem ? ROUTE_PROBLEM_TEXT[r.problem] ?? '動いていません' : '動いています'}</Badge>
        <span className="ml-auto flex items-center gap-2 text-small">
          使う
          <Switch checked={r.enabled} disabled={busy || !valid} aria-label={`「${r.label}」を使う`} onClick={() => void save(!r.enabled)} />
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <label className="space-y-1 text-small">
          <span className="block">担当者（この人の PC の AI が下書きを作ります）</span>
          <select className="h-control rounded-control border border-input bg-background px-2 text-body" value={who} onChange={(ev) => setWho(ev.target.value)}>
            <option value="">選んでください</option>
            {members.map(m => <option key={m.userId} value={m.userId}>{m.name || m.email || '名前未設定'}</option>)}
          </select>
        </label>
        {backups.map((b, i) => (
          <label key={i} className="space-y-1 text-small">
            <span className="block">{i + 2}番目（前の人がだれも拾わないとき）</span>
            <select className="h-control rounded-control border border-input bg-background px-2 text-body" value={b}
              onChange={(ev) => setBackups(prev => prev.map((x, j) => j === i ? ev.target.value : x))}>
              <option value="">なし</option>
              {members.map(m => <option key={m.userId} value={m.userId}>{m.name || m.email || '名前未設定'}</option>)}
            </select>
          </label>
        ))}
        <label className="space-y-1 text-small">
          <span className="block">次の人に回すまで（分）</span>
          <Input className="w-20" inputMode="numeric" value={wait} onChange={(ev) => setWait(ev.target.value)} aria-invalid={!waitValid} />
        </label>
        <label className="space-y-1 text-small">
          <span className="block">1日の上限（仕事の数）</span>
          <Input className="w-28" inputMode="numeric" value={cap} onChange={(ev) => setCap(ev.target.value)} aria-invalid={!capValid} />
        </label>
        <Button size="sm" disabled={busy || !valid} onClick={() => void save(r.enabled)}>保存</Button>
      </div>
      {!capValid && <Callout variant="danger">1日の上限は 1〜{OUTSIDE_WORK_DAILY_CAP_MAX} の整数です。</Callout>}
      {!listValid && <Callout variant="danger">同じ人を2回は選べません。</Callout>}
      {!waitValid && <Callout variant="danger">次の人に回すまでの時間は {OUTSIDE_WORK_HANDOVER_MIN_MINUTES}〜{OUTSIDE_WORK_HANDOVER_MAX_MINUTES} 分の整数です。</Callout>}
      {chosen.length > 0 && (
        <p className="text-small text-muted-foreground">
          担当者の PC の AI が拾わないまま {waitNumber || '?'} 分たつと、次の人の PC の AI も拾えるようになります（今日休みの人は飛ばします）。
          問い合わせの中身は、候補のいずれかの PC の AI が読みます。
        </p>
      )}
      <div className="text-small text-muted-foreground">
        今日：{r.madeToday} / {r.dailyCap} 件の仕事・待っている知らせ {r.waiting} 件
      </div>
    </Card>
  )
}
