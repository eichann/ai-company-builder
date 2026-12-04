'use client'

// One business (業務, a business plugin; plugins.md "Two roles"): its version and on / off, whether its
// use of the connector runs now (named by the connector's label), its roles, its steps, and — when its
// use has records — its 読み替え表 and import, then the history. A business has no key or readers of its
// own: those are its connector's, on 「つなぎ先」 (the dependency points one way: business → connector).
import { useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowsClockwise, Briefcase } from '@phosphor-icons/react'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { ErrorState } from '@/components/app/states'
import { AcknowledgeDialog, ImportReportView, MappingEditor, type AckRequest } from '@/components/business/mapping-editor'
import { RolesSection } from '@/components/business/roles'
import { StepRunsSection } from '@/components/business/step-runs'
import { StepSkillsSection } from '@/components/business/step-skills'
import { PluginHistory, StatusBadge, explain, labelOf } from '@/components/plugins/plugin-parts'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ApiError, pluginsApi, type ImportReport, type Member, type PluginListItem, type PluginPackageView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { CONNECTOR_PROBLEMS, IMPORT_STATUS_TEXT, PROBLEM_TEXT, connectionLineTone, connectionStopped } from '@/lib/integrations'
import { useQuery } from '@/lib/use-query'

/**
 * Whether a business's use of its connector imports and writes back records
 * (a mapping and an import), or only reads through calls (contract 3). An
 * older server says nothing: records, as before.
 */
export const exchangesRecords = (connector: { records?: boolean }) => connector.records !== false

/** The line under a business's name: its own description, else what it does with the outside service. */
export function businessDescription(pkg: PluginPackageView | undefined, uses: PluginPackageView['connector']) {
  if (pkg?.description) return pkg.description
  if (!uses) return '案件や顧客などの記録を扱う業務です（外のサービスにはつなぎません）'
  return exchangesRecords(uses)
    ? `案件や顧客などの記録を扱う業務です（外のサービスとは「${uses.label}」でつなぎます）`
    : `外のサービス「${uses.label}」を使う業務です`
}

/**
 * A business that uses a connector (owner decision 2026-11-01): which one, and
 * whether the exchange with it runs now (「HubSpot との行き来は止まっています」).
 */
export function ConnectionStatus({ item, pkg }: { item: PluginListItem; pkg: PluginPackageView | undefined }) {
  const connector = pkg?.connector
  if (!connector) return null
  const problem = item.install?.problem ?? null
  if (!item.install) {
    return (
      <p className="text-body text-muted-foreground">
        {exchangesRecords(connector)
          ? `使い始めると、すぐに案件や顧客などの記録が使えます。${connector.label} との行き来（取り込みと書き戻し）には、「${connector.label}」（${connector.minVersion} 以上）も使い始めて、オンにしてください。`
          : `${connector.label} を読むには、「${connector.label}」（${connector.minVersion} 以上）も使い始めて、オンにしてください。`}
      </p>
    )
  }
  if (problem === null) return <p role="status" className="text-body">{connector.label} とつながっています。</p>
  if (!CONNECTOR_PROBLEMS.includes(problem)) return null
  return (
    <p role="status" data-connection-stopped={problem} className={`text-body ${connectionLineTone(problem)}`}>
      {connectionStopped(connector.label)}：{PROBLEM_TEXT[problem]}。記録はそのまま使えます。
    </p>
  )
}

type Change = AckRequest['change']

export function BusinessDetail({ item, nameOf, onChanged, members }: {
  item: PluginListItem
  nameOf: (id: string) => string
  onChanged: () => void
  members: Member[]
}) {
  const { companyId } = useCompany()
  const detail = useQuery(`plugin:${companyId}:${item.id}`, () => pluginsApi.get(companyId, item.id))
  const [busy, setBusy] = useState(false)
  const [ack, setAck] = useState<AckRequest | null>(null)
  const [confirmOff, setConfirmOff] = useState(false)
  const [confirmRenew, setConfirmRenew] = useState(false)
  const [report, setReport] = useState<ImportReport | null>(null)
  const [accountChanged, setAccountChanged] = useState(false)

  const d = detail.data
  const current = d?.plugin ?? item
  const install = current.install
  const latest = current.versions[current.versions.length - 1]
  const pkg = current.versions.find((v) => v.version === install?.version) ?? latest
  const uses = pkg?.connector ?? null
  // Only a use with records has a mapping and an import; a use of calls alone only reads (no 取り込み・書き戻し).
  const mapped = uses !== null && exchangesRecords(uses)
  const [version, setVersion] = useState<string>(install?.version ?? latest?.version ?? '')

  /** Run a change whose answer is the whole detail. Resolves whether it was saved. */
  const run = async (label: string, fn: Change, acknowledgeAuto: string[] = []): Promise<boolean> => {
    setBusy(true)
    try {
      const next = await fn(acknowledgeAuto)
      detail.setData(() => next)
      onChanged()
      toast.success(label)
      return true
    } catch (err) {
      if (err instanceof ApiError && err.code === 'AUTO_NEEDS_ACKNOWLEDGEMENT' && Array.isArray(err.body?.fields)) {
        setAck({ fields: err.body.fields as string[], acknowledgement: String(err.body.acknowledgement ?? ''), label, change: fn })
        return false
      }
      if (err instanceof ApiError && err.code === 'MAPPING_INVALID' && Array.isArray(err.body?.errors)) {
        toast.error('読み替え表を保存できませんでした', { description: (err.body.errors as string[]).join('\n') })
        return false
      }
      toast.error('保存できませんでした', { description: explain(err) })
      return false
    } finally {
      setBusy(false)
    }
  }

  const runImport = async () => {
    setBusy(true)
    setAccountChanged(false)
    try {
      const r = await pluginsApi.import(companyId, item.id)
      setReport(r)
      toast.success(IMPORT_STATUS_TEXT[r.status])
      detail.reload()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ACCOUNT_CHANGED') setAccountChanged(true)
      toast.error('取り込めませんでした', { description: explain(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle className="flex items-center gap-2">
          <Briefcase size={16} />
          {labelOf(current)}
          <StatusBadge item={current} />
        </CardTitle>
        <CardDescription>{businessDescription(pkg, uses)}</CardDescription>
      </CardHeader>
      <div className="space-y-6 border-t px-5 py-4">
        <ConnectionStatus item={current} pkg={pkg} />
        {uses && install?.problem !== 'connector-missing' && (
          <p className="text-body">
            <Link href={`/companies/${encodeURIComponent(companyId)}/integrations/${encodeURIComponent(uses.id)}`} className="font-medium underline underline-offset-4">
              つなぎ先「{uses.label}」を開く
            </Link>
          </p>
        )}
        {pkg?.stopped && (
          <Callout variant="paused" role="status">運用担当者が全社で止めています。止めている間は何も送りません。</Callout>
        )}

        <section className="space-y-3">
          <h3 className="text-body font-medium">使う版</h3>
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1 text-body">
              <span className="block text-muted-foreground">版</span>
              <select aria-label="版" className="h-9 rounded-control border bg-transparent px-2 text-body" value={version} onChange={(e) => setVersion(e.target.value)}>
                {current.versions.map((v) => <option key={v.version} value={v.version}>{v.version}{v.stopped ? '（止められています）' : ''}</option>)}
              </select>
            </label>
            <Button size="sm" disabled={busy || !version}
              onClick={() => run(install ? '版を保存しました' : '使い始めました', () => pluginsApi.install(companyId, item.id, version, null))}>
              {install ? '保存' : '使い始める'}
            </Button>
          </div>
        </section>

        {/* 役割 (plan C3): who holds the business's roles in this company. */}
        {install && <RolesSection pluginId={item.id} members={members} nameOf={nameOf} />}

        {/* 手順を会社のスキルで (plan C5): an overridable step run with one of the company's Skills. */}
        {install && <StepSkillsSection pluginId={item.id} />}
        {install && <StepRunsSection pluginId={item.id} />}

        {install && (
          <section className="space-y-2">
            <h3 className="text-body font-medium">オン・オフ</h3>
            {install.problem && install.problem !== 'off' && !CONNECTOR_PROBLEMS.includes(install.problem) && (
              <p className="text-body text-muted-foreground">いまは動いていません：{PROBLEM_TEXT[install.problem]}</p>
            )}
            {install.enabled ? (
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => setConfirmOff(true)}>止める（オフにする）</Button>
            ) : (
              <Button size="sm" disabled={busy} onClick={() => run('オンにしました', () => pluginsApi.setEnabled(companyId, item.id, true))}>オンにする</Button>
            )}
            <p className="text-small text-muted-foreground">
              {uses
                ? (mapped ? `オフにすると、この業務の ${uses.label} との取り込みと書き戻しも、次の1回から止まります。` : `オフにすると、この業務が ${uses.label} を読むことも、次の1回から止まります。`)
                : 'オフにしても、記録はそのまま残ります。'}
            </p>
          </section>
        )}

        {install && d && uses && mapped && (
          <MappingEditor
            pluginId={item.id}
            system={uses.label}
            detail={d}
            busy={busy}
            nameOf={nameOf}
            onSave={(text) => run('読み替え表を保存しました', (acks) => pluginsApi.saveMapping(companyId, item.id, text, acks))}
            onRestore={(v) => run(`版 ${v} に戻しました`, (acks) => pluginsApi.restoreMapping(companyId, item.id, v, acks))}
          />
        )}

        {install && uses && mapped && (
          <section className="space-y-2">
            <h3 className="text-body font-medium">取り込む</h3>
            <p className="text-small text-muted-foreground">読み替え表の範囲の案件を、会社の記録に取り込みます（ファイルは作りません）。</p>
            <Button size="sm" variant="outline" disabled={busy || install.problem !== null} onClick={runImport}>
              <ArrowsClockwise size={14} />
              取り込む
            </Button>
            {report && <ImportReportView report={report} system={uses.label} />}
            {accountChanged && (
              <Callout variant="warning" role="alert">
                <p>
                  鍵が、これまでとは別のアカウントのものになっています。意図して切り替えたときだけ、新しいつなぎ先として始めてください
                  （これまでに取り込んだ記録とは混ざりません）。
                </p>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmRenew(true)}>新しいつなぎ先として始める</Button>
              </Callout>
            )}
          </section>
        )}

        {d && <PluginHistory detail={d} nameOf={nameOf} />}
        {detail.error && !d ? <ErrorState error={detail.error} onRetry={detail.reload} /> : null}
      </div>

      <ConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title="止めますか？"
        description={uses
          ? (mapped ? `この業務の ${uses.label} との取り込みと書き戻しが、次の1回から止まります。記録はそのまま残ります。` : `この業務が ${uses.label} を読むことが、次の1回から止まります。記録はそのまま残ります。`)
          : '記録はそのまま残ります。'}
        confirmLabel="止める"
        onConfirm={async () => {
          if (await run('止めました', () => pluginsApi.setEnabled(companyId, item.id, false))) setConfirmOff(false)
        }}
      />
      <ConfirmDialog
        open={confirmRenew}
        onOpenChange={setConfirmRenew}
        title="新しいつなぎ先として始めますか？"
        description="これまでのアカウントの記録には、もう書き戻しません。次の取り込みから、いまの鍵のアカウントにつなぎます。"
        confirmLabel="新しく始める"
        onConfirm={async () => {
          try {
            // The connection is the connector's (the business shows the import that found the other account).
            await pluginsApi.renewConnection(companyId, uses?.id ?? item.id)
            setAccountChanged(false)
            setConfirmRenew(false)
            detail.reload()
            toast.success('新しいつなぎ先として始めました')
          } catch (err) {
            toast.error('できませんでした', { description: explain(err) })
            throw err
          }
        }}
      />
      <AcknowledgeDialog
        request={ack}
        system={uses?.label ?? labelOf(current)}
        busy={busy}
        onCancel={() => setAck(null)}
        onConfirm={async (fields) => {
          const r = ack
          setAck(null)
          if (r) await run(r.label, r.change, fields)
        }}
      />
    </Card>
  )
}
