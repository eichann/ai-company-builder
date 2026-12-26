'use client'

// One connector (つなぎ先, a connector plugin; plugins.md "Two roles"), on its page with tabs (the approved mock):
// 概要 (its state and the businesses using it, by name), 鍵と接続 (which version and which company key — named by id,
// shown by its name and last four characters, never a value; 「鍵を登録する」 with the service and host fixed; the key in
// use replaced or stopped; on / off), 読める人 (only when the server says its service goes through the relay,
// `requiresReadScope`; a contract-3 connector has none) and 履歴. It knows no business setting: those are on 「業務」.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Key, PlugsConnected } from '@phosphor-icons/react'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { DetailShell, InfoCard, SELECT_CLASS, SettingRow, SettingsCard, useTab, type DetailTab } from '@/components/plugins/detail-shell'
import { OwnersOnly, PluginHistory, StatusBadge, explain, isBusiness, labelOf, memberName, packageOf } from '@/components/plugins/plugin-parts'
import { KeyForm, createBody, type KeyFormValues } from '@/components/key-broker/key-form'
import { ReplaceForm } from '@/components/key-broker/replace-form'
import { ConnectorIntakeSection } from '@/components/outside/connector-intake'
import { SetupCard } from '@/components/business/setup-section'
import { connectorRows } from '@/lib/setup-path'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { companiesApi, departmentsApi, keyBrokerApi, pluginsApi, type BrokerView, type Department, type Member, type PluginDetail, type PluginListItem } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { KEY_REFUSED_WORD, PROBLEM_TEXT } from '@/lib/integrations'
import { keyRefusedNext } from '../../../../../../shared/core/outside-words'
import { CHECK_RESULT_TEXT } from '@/lib/key-broker'
import { useQuery } from '@/lib/use-query'
import { ReadScopeSection } from './read-scope'

export const INTEGRATIONS_TITLE = 'つなぎ先'

export const CONNECTOR_TABS: DetailTab[] = [
  { key: 'overview', label: '概要' },
  { key: 'key', label: '鍵と接続' },
  { key: 'events', label: '知らせ' },
  { key: 'readers', label: '読める人' },
  { key: 'history', label: '履歴' },
]

export function ConnectorDetail({ item, usedBy = [], broker, onBrokerChanged, nameOf, onChanged, departments, members }: {
  item: PluginListItem
  /** The businesses whose version uses this connector: their names only (their settings are on 「業務」). */
  usedBy?: PluginListItem[]
  broker: BrokerView | null
  /** The key broker's whole view after a key was registered, replaced, stopped or resumed here. */
  onBrokerChanged: (view: BrokerView) => void
  nameOf: (id: string) => string
  onChanged: () => void
  departments: Department[]
  members: Member[]
}) {
  const { companyId } = useCompany()
  const detail = useQuery(`plugin:${companyId}:${item.id}`, () => pluginsApi.get(companyId, item.id))
  const [busy, setBusy] = useState(false)
  const [confirmOff, setConfirmOff] = useState(false)
  const tab = useTab(CONNECTOR_TABS)

  const d = detail.data
  const current = d?.plugin ?? item
  const install = current.install
  const latest = current.versions[current.versions.length - 1]
  const pkg = current.versions.find((v) => v.version === install?.version) ?? latest
  const service = broker?.services.find((s) => s.service === pkg?.service)
  const keys = broker?.keys.filter((k) => k.scope === 'company' && k.service === pkg?.service) ?? []
  // The server's rule as it says it (`closesRelay`); an older server does not say: shown, as before.
  const readers = pkg?.requiresReadScope !== false
  const [version, setVersion] = useState<string>(install?.version ?? latest?.version ?? '')
  const [keyId, setKeyId] = useState<string>(install?.keyId ?? '')
  const [keyDialog, setKeyDialog] = useState<'create' | 'replace' | null>(null)
  /** The key registered here just now (by the answer's `createdKeyId`, never guessed from the list). */
  const [registered, setRegistered] = useState<string | null>(null)
  // The one key this connector uses (`install.keyId`), even when the service has others.
  const inUse = install?.keyId ? broker?.keys.find((k) => k.id === install.keyId) ?? null : null
  const base = `/companies/${encodeURIComponent(companyId)}`
  // 「使えるまでの準備」 (段4): this connector's own rows, from its install, the key broker and its readers.
  const setupRows = connectorRows(current, broker?.keys ?? null, d?.readScope ?? null, labelOf(current))
  const tabs = CONNECTOR_TABS.map((t) => ({ ...t, count: setupRows.filter((r) => r.state === 'todo' && r.place.page === 'connector' && r.place.tab === t.key).length || undefined }))

  /** Run a change whose answer is the whole detail. Resolves whether it was saved. */
  const run = async (label: string, fn: () => Promise<PluginDetail>): Promise<boolean> => {
    setBusy(true)
    try {
      const next = await fn()
      detail.setData(() => next)
      onChanged()
      toast.success(label)
      return true
    } catch (err) {
      toast.error('保存できませんでした', { description: explain(err) })
      return false
    } finally {
      setBusy(false)
    }
  }

  /** A change of the company's keys made here; the answer is the key broker's whole view. */
  const runKey = async (label: string, fn: () => Promise<BrokerView>): Promise<BrokerView | null> => {
    setBusy(true)
    try {
      const next = await fn()
      onBrokerChanged(next)
      if (next.check && next.check.result !== 'valid') toast.warning(label, { description: CHECK_RESULT_TEXT[next.check.result] })
      else toast.success(label)
      setKeyDialog(null)
      // A stopped or resumed key changes whether the connector can run: read its state again.
      detail.reload()
      onChanged()
      return next
    } catch (err) {
      toast.error('保存できませんでした', { description: explain(err) })
      return null
    } finally {
      setBusy(false)
    }
  }

  const registerKey = async (values: KeyFormValues) => {
    const next = await runKey('鍵を登録しました', () => keyBrokerApi.create(companyId, createBody(values)))
    // Chosen, not saved: 「保存」 stays the person's (an older server answers no id: nothing is chosen).
    if (next?.createdKeyId) {
      setKeyId(next.createdKeyId)
      setRegistered(next.createdKeyId)
    }
  }

  const onOff = install && (
    <SettingsCard title="オン・オフ">
      <SettingRow label="このつなぎ先を使う"
        help={install.problem && install.problem !== 'off'
          ? `いまは動いていません：${PROBLEM_TEXT[install.problem]}`
          : 'オンにすると、この送り先へは決められた書き戻しだけが届きます（オフにしても、自由な書き込みには戻りません）。オフにすると、このつなぎ先を使うすべての業務の取り込みと書き戻しが、次の1回から止まります'}>
        <Switch checked={install.enabled} disabled={busy} aria-label="このつなぎ先を使う"
          onClick={() => install.enabled ? setConfirmOff(true) : void run('オンにしました', () => pluginsApi.setEnabled(companyId, item.id, true))} />
      </SettingRow>
    </SettingsCard>
  )

  return (
    <DetailShell place={INTEGRATIONS_TITLE} placeHref={`${base}/integrations`} title={labelOf(current)}
      badges={<>
        <StatusBadge item={current} />
        {install && !install.keyId && <Badge variant="warning" icon={Key}>鍵がありません</Badge>}
      </>}
      description={<>送り先：<span className="font-mono">{pkg?.host || '—'}</span>{install ? `・版 ${install.version}` : ''}{install?.accountId ? `・つないでいるアカウント：${install.accountId}` : ''}</>}
      tabs={tabs} current={tab}
      actions={usedBy.length > 0
        ? <Button asChild variant="outline" size="sm"><Link href={usedBy.length === 1 ? `${base}/business/${encodeURIComponent(usedBy[0].id)}` : `${base}/business`}>業務を開く</Link></Button>
        : undefined}>
      {service?.practice && (
        <Callout variant="warning" role="status" title={`練習用の ${service.label} につながっています（このサーバーは検証用です。本物の ${service.label} には届きません）`} />
      )}
      {pkg?.stopped && <Callout variant="paused" role="status">運用担当者が全社で止めています。止めている間は何も送りません。</Callout>}

      {install?.keyRefused && install.problem === null && (
        <Callout variant="warning" role="status" title={`${labelOf(current)} の${KEY_REFUSED_WORD}`}>{keyRefusedNext('「鍵と接続」')}</Callout>
      )}

      {tab === 'overview' && (
        <>
          {!broker || !d ? <ListSkeleton rows={3} /> : <SetupCard title="使えるまでの準備" description="鍵を選んでオンにすると、使っている業務がこのサービスを読めるようになります。" rows={setupRows}
            notNeededTitle="このつなぎ先には要らない準備" hrefOf={(row) => `${base}/integrations/${encodeURIComponent(item.id)}?tab=${row.place.tab}`} />}
          {onOff}
          <InfoCard title="使っている業務" label="使っている業務">
            {usedBy.length === 0 ? <p className="text-body text-muted-foreground">このつなぎ先を使う業務は、まだありません。</p> : (
              <ul className="space-y-2">
                {usedBy.map((b) => (
                  <li key={b.id} className="flex flex-wrap items-center gap-3 text-body">
                    <span className="font-medium">{labelOf(b)}</span>
                    <StatusBadge item={b} />
                    <Button asChild variant="outline" size="sm" className="ml-auto">
                      <Link href={`${base}/business/${encodeURIComponent(b.id)}`} aria-label={`${labelOf(b)} を開く`}>開く</Link>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-3 text-small text-muted-foreground">業務の役割・担当者・手順は、業務の画面で決めます。</p>
          </InfoCard>
        </>
      )}

      {tab === 'key' && (
        <>
          <SettingsCard title="使う版と鍵" description="このつなぎ先が使う鍵は 1 本です。鍵の中身は、登録したあと誰にも表示されません。"
            footer={<>
              <Link href={`${base}/advanced/ai-safety/keys`} className="text-small text-muted-foreground underline underline-offset-4">ほかの鍵の設定は「詳しい設定 › API キー」</Link>
              <Button size="sm" disabled={busy || !version}
                onClick={() => run(install ? '版と鍵を保存しました' : '使い始めました', () => pluginsApi.install(companyId, item.id, version, keyId || null))}>
                {install ? '保存' : '使い始める'}
              </Button>
            </>}>
            <SettingRow label="版" help="つなぎ先の版">
              <select aria-label="版" className={SELECT_CLASS} value={version} onChange={(e) => setVersion(e.target.value)}>
                {current.versions.map((v) => <option key={v.version} value={v.version}>{v.version}{v.stopped ? '（止められています）' : ''}</option>)}
              </select>
            </SettingRow>
            <SettingRow label="鍵" help={<>送り先 <span className="font-mono">{pkg?.host}</span> の会社の鍵{keys.length === 0 ? '。まだありません。ここで登録できます' : ''}</>}>
              <select aria-label="鍵" className={SELECT_CLASS} value={keyId} onChange={(e) => setKeyId(e.target.value)}>
                <option value="">選んでいません</option>
                {keys.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.displayName}（末尾 {k.last4}）{k.status === 'active' ? '' : '・止められています'}
                  </option>
                ))}
              </select>
              {pkg?.service && (
                <Button variant="outline" size="sm" disabled={busy || !broker?.status.enabled} onClick={() => setKeyDialog('create')}><Key size={14} />鍵を登録する</Button>
              )}
            </SettingRow>
            {registered !== null && keyId === registered && install?.keyId !== registered && (
              <p role="status" className="px-5 py-2 text-body">登録した鍵を選びました。［{install ? '保存' : '使い始める'}］を押すと、このつなぎ先で使います。</p>
            )}
            {inUse && (
              <SettingRow label="使っている鍵" help={`${inUse.displayName}（末尾 ${inUse.last4}）${inUse.status === 'active' ? '' : '・止めています'}`}>
                <div className="flex flex-wrap gap-2" aria-label="使っている鍵">
                  <Button variant="outline" size="sm" disabled={busy || !broker?.status.enabled} onClick={() => setKeyDialog('replace')}>鍵の中身を入れ替える</Button>
                  <Button variant="outline" size="sm" disabled={busy}
                    onClick={() => runKey(inUse.status === 'active' ? '鍵を止めました' : '鍵を再開しました',
                      () => keyBrokerApi.update(companyId, inUse.id, { status: inUse.status === 'active' ? 'disabled' : 'active' }))}>
                    {inUse.status === 'active' ? '鍵を止める' : '鍵を再開する'}
                  </Button>
                </div>
              </SettingRow>
            )}
          </SettingsCard>
          {onOff}
        </>
      )}

      {/* Also when not installed: an endpoint left from before stays one to switch off or revoke. */}
      {tab === 'events' && <ConnectorIntakeSection pluginId={item.id} label={labelOf(current)} intake={pkg?.intake} usedBy={usedBy.map(labelOf)} />}

      {tab === 'readers' && (
        !readers ? (
          <InfoCard title="このつなぎ先には要りません">
            <p className="text-body text-muted-foreground">{labelOf(current)} は会社の中継を通らずにつなぐため、読める人を決める必要はありません。中継を通るつなぎ先では、ここで読める人を決めます。</p>
          </InfoCard>
        ) : install && d ? (
          <ReadScopeSection
            key={`${install.connectionId}:${JSON.stringify(d.readScope)}`}
            system={labelOf(current)}
            scope={d.readScope}
            departments={departments}
            members={members}
            enabled={install.enabled}
            busy={busy}
            onSave={(scope) => run('読める人を保存しました', () => pluginsApi.setReadScope(companyId, item.id, scope))}
          />
        ) : <p className="text-body text-muted-foreground">使い始めると、ここで読める人を決められます。</p>
      )}

      {tab === 'history' && (d ? <PluginHistory detail={d} nameOf={nameOf} /> : null)}
      {detail.error && !d ? <ErrorState error={detail.error} onRetry={detail.reload} /> : null}

      <Dialog open={keyDialog === 'create'} onOpenChange={(o) => !o && setKeyDialog(null)}>
        <DialogContent size="lg">
          {keyDialog === 'create' && broker && pkg && (
            <KeyForm view={broker} members={members} busy={busy} onSubmit={registerKey} onCancel={() => setKeyDialog(null)}
              fixedService={{ service: pkg.service, label: labelOf(current), host: pkg.host }} />
          )}
        </DialogContent>
      </Dialog>
      <Dialog open={keyDialog === 'replace'} onOpenChange={(o) => !o && setKeyDialog(null)}>
        <DialogContent>
          {keyDialog === 'replace' && inUse && (
            <ReplaceForm k={inUse} busy={busy} onCancel={() => setKeyDialog(null)}
              onSubmit={(secret) => runKey('鍵の中身を入れ替えました', () => keyBrokerApi.replaceSecret(companyId, inUse.id, secret))} />
          )}
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title="止めますか？"
        description="このつなぎ先を使うすべての業務の取り込みと書き戻しが、次の1回から止まります。読み替え表と記録はそのまま残ります。"
        confirmLabel="止める"
        onConfirm={async () => {
          if (await run('止めました', () => pluginsApi.setEnabled(companyId, item.id, false))) setConfirmOff(false)
        }}
      />
    </DetailShell>
  )
}

/** `/integrations/[pluginId]`: one connector. A business opened here (an old link) goes to its page on 「業務」. */
export function ConnectorDetailPage({ pluginId }: { pluginId: string }) {
  const { companyId, role, isAdmin } = useCompany()
  const router = useRouter()
  const list = useQuery(isAdmin ? `plugins:${companyId}` : null, () => pluginsApi.list(companyId))
  const broker = useQuery(isAdmin ? `broker:${companyId}` : null, () => keyBrokerApi.get(companyId))
  const members = useQuery(isAdmin ? `members:${companyId}` : null, () => companiesApi.getMembers(companyId))
  const departments = useQuery(isAdmin ? `departments:${companyId}` : null, () => departmentsApi.list(companyId))
  const item = list.data?.plugins.find((p) => p.id === pluginId) ?? null
  const elsewhere = item !== null && isBusiness(item)
  useEffect(() => {
    if (elsewhere) router.replace(`/companies/${encodeURIComponent(companyId)}/business/${encodeURIComponent(pluginId)}`)
  }, [elsewhere, router, companyId, pluginId])

  if (role !== null && !isAdmin) return <OwnersOnly title={INTEGRATIONS_TITLE} />
  if (role === null || list.loading || elsewhere) return <ListSkeleton rows={3} />
  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.reload} />
  if (!item) {
    return (
      <>
        <PageHeader title={INTEGRATIONS_TITLE} />
        <EmptyState icon={PlugsConnected} title="このつなぎ先は見つかりません" description="「つなぎ先」の一覧から選んでください。" />
      </>
    )
  }
  return (
    <ConnectorDetail item={item} usedBy={(list.data?.plugins ?? []).filter((p) => isBusiness(p) && packageOf(p)?.connector?.id === item.id)}
      broker={broker.data ?? null} onBrokerChanged={(v) => broker.setData(() => v)} nameOf={memberName(members.data)} onChanged={list.reload}
      departments={departments.data ?? []} members={members.data ?? []} />
  )
}
