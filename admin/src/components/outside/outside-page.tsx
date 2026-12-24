'use client'

// 外から届く知らせ's parts (owners and admins; .claude/rules/webhooks.md, outside-works.md): an endpoint an outside service
// sends to (its URL, a normal rotation, an emergency revocation, on / off) and who a kind of work an event starts goes to
// (its responsible member, on / off, the day's cap). Since 管理画面の整理 段3 they sit on a connector's page
// (`connector-intake.tsx`) and a business's page (`business-works.tsx`); `/outside` leads to 「業務」. Every rule is the
// server's; these only show and ask.
import { useState } from 'react'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { SELECT_CLASS, SettingRow, SettingsCard } from '@/components/plugins/detail-shell'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { outsideApi, type Member, type OutsideWorkRouteView, type WebhookEndpointView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { OUTSIDE_WORK_DAILY_CAP_MAX } from '../../../../shared/core/ai-runs'
import { OUTSIDE_WORK_CANDIDATES_MAX, OUTSIDE_WORK_HANDOVER_DEFAULT_MINUTES, OUTSIDE_WORK_HANDOVER_MAX_MINUTES, OUTSIDE_WORK_HANDOVER_MIN_MINUTES } from '../../../../shared/core/outside-work-handover'

export const ENDPOINT_PROBLEM_TEXT: Record<string, string> = {
  off: '止めています', 'connector-missing': 'つなぎ先が入っていません', 'connector-off': 'つなぎ先が止まっています',
  'connector-stopped': '運用担当者が止めています', 'package-changed': 'つなぎ先の版が変わりました', 'no-signature': 'このつなぎ先は受け口を使えません',
  'connection-changed': 'つなぎ先のアカウントが変わりました。秘密を作り直してください', 'secret-unreadable': '秘密が読めません。作り直してください', 'vault-off': '鍵の金庫が使えません',
  'vault-unavailable': 'いま、鍵の金庫につながりません。秘密は作り直さなくて大丈夫です。続くときは、運用担当者に確かめてください',
}
export const ROUTE_PROBLEM_TEXT: Record<string, string> = {
  'not-set': '担当者が決まっていません', off: '止めています', 'plugin-not-running': 'この業務が動いていません（業務とつなぎ先がオンか、確かめてください）',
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

export const nameOf = (members: Member[] | undefined, id: string) => {
  const m = members?.find(x => x.userId === id)
  return m ? m.name || m.email || '名前未設定' : 'もういない人'
}

/** An endpoint, as rows of the connector's 「受け取り方」 card: its state and switch, its URL, its secret. */
export function EndpointRow({ endpoint: e, run }: {
  endpoint: WebhookEndpointView
  run: (what: string, act: () => Promise<{ endpoint: WebhookEndpointView; secret: string } | WebhookEndpointView>) => Promise<void>
}) {
  const { companyId } = useCompany()
  const [revoking, setRevoking] = useState(false)
  return (
    <div className="space-y-2" aria-label="受け口">
      <div className="flex flex-wrap items-center gap-3">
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
    </div>
  )
}

/** A kind of work an event starts, as its own settings card (the approved mock): who, the next ones, the wait, the cap. */
export function RouteRow({ route: r, members, onSaved }: { route: OutsideWorkRouteView; members: Member[]; onSaved: (next: { routes: OutsideWorkRouteView[] }) => void }) {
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
  const people = members.map(m => <option key={m.userId} value={m.userId}>{m.name || m.email || '名前未設定'}</option>)
  return (
    <SettingsCard title={`知らせから始まる仕事：${r.label}`} label={r.label}
      description="届いた知らせで、担当者の PC の AI が仕事を始めます（やり方は業務の手順書のとおり）。"
      action={<div className="flex items-center gap-3">
        <Badge variant={r.problem ? 'warning' : 'success'}>{r.problem ? ROUTE_PROBLEM_TEXT[r.problem] ?? '動いていません' : '動いています'}</Badge>
        <span className="flex items-center gap-2 text-small">使う<Switch checked={r.enabled} disabled={busy || !valid} aria-label={`「${r.label}」を使う`} onClick={() => void save(!r.enabled)} /></span>
      </div>}
      footer={<>
        <span className="text-small text-muted-foreground">今日：{r.madeToday} / {r.dailyCap}件・待っている知らせ {r.waiting}件</span>
        <Button size="sm" disabled={busy || !valid} onClick={() => void save(r.enabled)}>保存</Button>
      </>}>
      <SettingRow label="担当者" help="この人の PC の AI が下書きを作ります">
        <select aria-label="担当者" className={SELECT_CLASS} value={who} onChange={(ev) => setWho(ev.target.value)}>
          <option value="">選んでください</option>
          {people}
        </select>
      </SettingRow>
      {backups.map((b, i) => (
        <SettingRow key={i} label={`${i + 2}番目`} help="前の人がだれも拾わないとき">
          <select aria-label={`${i + 2}番目`} className={SELECT_CLASS} value={b}
            onChange={(ev) => setBackups(prev => prev.map((x, j) => j === i ? ev.target.value : x))}>
            <option value="">なし</option>
            {people}
          </select>
        </SettingRow>
      ))}
      <SettingRow label="次の人に回すまで" help="拾われないまま、この時間がたったら次の人へ">
        <Input className="w-24" inputMode="numeric" aria-label="次の人に回すまで（分）" value={wait} onChange={(ev) => setWait(ev.target.value)} aria-invalid={!waitValid} />
        <span className="text-small text-muted-foreground">分</span>
      </SettingRow>
      <SettingRow label="1日の上限" help="1日に始める仕事の数。超えた知らせは翌日に回ります">
        <Input className="w-24" inputMode="numeric" aria-label="1日の上限（仕事の数）" value={cap} onChange={(ev) => setCap(ev.target.value)} aria-invalid={!capValid} />
        <span className="text-small text-muted-foreground">件</span>
      </SettingRow>
      {(!capValid || !listValid || !waitValid || chosen.length > 0) && (
        <div className="space-y-2 px-5 py-3">
          {!capValid && <Callout variant="danger">1日の上限は 1〜{OUTSIDE_WORK_DAILY_CAP_MAX} の整数です。</Callout>}
          {!listValid && <Callout variant="danger">同じ人を2回は選べません。</Callout>}
          {!waitValid && <Callout variant="danger">次の人に回すまでの時間は {OUTSIDE_WORK_HANDOVER_MIN_MINUTES}〜{OUTSIDE_WORK_HANDOVER_MAX_MINUTES} 分の整数です。</Callout>}
          {chosen.length > 0 && (
            <p className="text-small text-muted-foreground">
              担当者の PC の AI が拾わないまま {waitNumber || '?'} 分たつと、次の人の PC の AI も拾えるようになります（今日休みの人は飛ばします）。
              問い合わせの中身は、候補のいずれかの PC の AI が読みます。
            </p>
          )}
        </div>
      )}
    </SettingsCard>
  )
}
