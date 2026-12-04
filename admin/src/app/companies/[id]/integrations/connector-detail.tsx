'use client'

// One connector (つなぎ先, a connector plugin; plugins.md "Two roles"): which version and which company
// key (named by id; the page shows the key's name and last four characters from 「API キー」, never a
// value), who may read it through the relay — only when the server says its service goes through the
// relay (`requiresReadScope`; a contract-3 connector has no readers) —, on / off and the history. It
// knows no business: their settings are on 「業務」.
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { PlugsConnected } from '@phosphor-icons/react'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/app/states'
import { DetailTitle, OwnersOnly, PluginHistory, StatusBadge, explain, isBusiness, labelOf, memberName } from '@/components/plugins/plugin-parts'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { KeyForm, createBody, type KeyFormValues } from '@/components/key-broker/key-form'
import { ReplaceForm } from '@/components/key-broker/replace-form'
import { companiesApi, departmentsApi, keyBrokerApi, pluginsApi, type BrokerView, type Department, type Member, type PluginDetail, type PluginListItem } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { PROBLEM_TEXT } from '@/lib/integrations'
import { CHECK_RESULT_TEXT } from '@/lib/key-broker'
import { useQuery } from '@/lib/use-query'
import { ReadScopeSection } from './read-scope'

export const INTEGRATIONS_TITLE = 'つなぎ先'

export function ConnectorDetail({ item, broker, onBrokerChanged, nameOf, onChanged, departments, members }: {
  item: PluginListItem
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

  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle className="flex items-center gap-2">
          <PlugsConnected size={16} />
          {labelOf(current)}
          <StatusBadge item={current} />
        </CardTitle>
        <CardDescription>
          送り先：{pkg?.host ?? '—'}
          {install?.accountId ? `　つないでいるアカウント：${install.accountId}` : ''}
        </CardDescription>
      </CardHeader>
      <div className="space-y-6 border-t px-5 py-4">
        {service?.practice && (
          <Callout variant="warning" role="status" title={`練習用の ${service.label} につながっています（このサーバーは検証用です。本物の ${service.label} には届きません）`} />
        )}
        {pkg?.stopped && (
          <Callout variant="paused" role="status">運用担当者が全社で止めています。止めている間は何も送りません。</Callout>
        )}

        <section className="space-y-3">
          <h3 className="text-body font-medium">使う版と鍵</h3>
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1 text-body">
              <span className="block text-muted-foreground">版</span>
              <select aria-label="版" className="h-9 rounded-control border bg-transparent px-2 text-body" value={version} onChange={(e) => setVersion(e.target.value)}>
                {current.versions.map((v) => <option key={v.version} value={v.version}>{v.version}{v.stopped ? '（止められています）' : ''}</option>)}
              </select>
            </label>
            <label className="space-y-1 text-body">
              <span className="block text-muted-foreground">鍵（「API キー」で登録した会社の鍵）</span>
              <select aria-label="鍵" className="h-9 min-w-56 rounded-control border bg-transparent px-2 text-body" value={keyId} onChange={(e) => setKeyId(e.target.value)}>
                <option value="">選んでいません</option>
                {keys.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.displayName}（末尾 {k.last4}）{k.status === 'active' ? '' : '・止められています'}
                  </option>
                ))}
              </select>
            </label>
            <Button size="sm" disabled={busy || !version}
              onClick={() => run(install ? '版と鍵を保存しました' : '使い始めました', () => pluginsApi.install(companyId, item.id, version, keyId || null))}>
              {install ? '保存' : '使い始める'}
            </Button>
          </div>
          {registered !== null && keyId === registered && install?.keyId !== registered && (
            <p role="status" className="text-body">登録した鍵を選びました。［{install ? '保存' : '使い始める'}］を押すと、このつなぎ先で使います。</p>
          )}
          {keys.length === 0 && pkg && (
            <p className="text-small text-muted-foreground">この送り先の会社の鍵がまだありません。ここで登録できます（鍵の中身は、登録したあと誰にも表示されません）。</p>
          )}
          {inUse && (
            <div className="flex flex-wrap items-center gap-2 text-body" aria-label="使っている鍵">
              <span>使っている鍵：{inUse.displayName}（末尾 {inUse.last4}）{inUse.status === 'active' ? '' : '・止めています'}</span>
              <Button variant="outline" size="sm" disabled={busy || !broker?.status.enabled} onClick={() => setKeyDialog('replace')}>鍵の中身を入れ替える</Button>
              <Button variant="outline" size="sm" disabled={busy}
                onClick={() => runKey(inUse.status === 'active' ? '鍵を止めました' : '鍵を再開しました',
                  () => keyBrokerApi.update(companyId, inUse.id, { status: inUse.status === 'active' ? 'disabled' : 'active' }))}>
                {inUse.status === 'active' ? '鍵を止める' : '鍵を再開する'}
              </Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            {pkg?.service && (
              <Button variant="outline" size="sm" disabled={busy || !broker?.status.enabled} onClick={() => setKeyDialog('create')}>鍵を登録する</Button>
            )}
            <Link href={`/companies/${encodeURIComponent(companyId)}/advanced/ai-safety/keys`} className="text-small text-muted-foreground underline underline-offset-4">
              ほかの鍵の設定は「詳しい設定 › API キー」
            </Link>
          </div>
        </section>

        {install && d && readers && (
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
        )}

        {install && (
          <section className="space-y-2">
            <h3 className="text-body font-medium">オン・オフ</h3>
            {install.problem && install.problem !== 'off' && (
              <p className="text-body text-muted-foreground">いまは動いていません：{PROBLEM_TEXT[install.problem]}</p>
            )}
            {install.enabled ? (
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => setConfirmOff(true)}>止める（オフにする）</Button>
            ) : (
              <Button size="sm" disabled={busy} onClick={() => run('オンにしました', () => pluginsApi.setEnabled(companyId, item.id, true))}>オンにする</Button>
            )}
            <p className="text-small text-muted-foreground">
              オンにすると、この送り先へは決められた書き戻しだけが届くようになります（オフにしても、自由な書き込みには戻りません）。オフにすると、このつなぎ先を使うすべての業務の取り込みと書き戻しが、次の1回から止まります。
            </p>
          </section>
        )}

        {d && <PluginHistory detail={d} nameOf={nameOf} />}
        {detail.error && !d ? <ErrorState error={detail.error} onRetry={detail.reload} /> : null}
      </div>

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
    </Card>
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

  return (
    <>
      <DetailTitle place={INTEGRATIONS_TITLE} href={`/companies/${encodeURIComponent(companyId)}/integrations`} label={item ? labelOf(item) : pluginId} />
      <PageHeader title={item ? labelOf(item) : INTEGRATIONS_TITLE} />
      {role === null || list.loading || elsewhere ? (
        <ListSkeleton rows={3} />
      ) : list.error && !list.data ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : !item ? (
        <EmptyState icon={PlugsConnected} title="このつなぎ先は見つかりません" description="「つなぎ先」の一覧から選んでください。" />
      ) : (
        <div className="pb-6">
          <ConnectorDetail item={item} broker={broker.data ?? null} onBrokerChanged={(v) => broker.setData(() => v)} nameOf={memberName(members.data)} onChanged={list.reload}
            departments={departments.data ?? []} members={members.data ?? []} />
        </div>
      )}
    </>
  )
}
