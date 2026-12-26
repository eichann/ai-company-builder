'use client'

// One business (業務, a business plugin; plugins.md "Two roles"): its version and on / off, whether its
// use of the connector runs now (named by the connector's label), its roles, its steps, and — when its
// use has records — its 読み替え表 and import, then the history. A business has no key or readers of its
// own: those are its connector's, on 「つなぎ先」 (the dependency points one way: business → connector).
import { useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowsClockwise } from '@phosphor-icons/react'

import { ConfirmDialog } from '@/components/app/confirm-dialog'
import { ErrorState, ListSkeleton } from '@/components/app/states'
import { AcknowledgeDialog, ImportReportView, MappingEditor, type AckRequest } from '@/components/business/mapping-editor'
import { SheetCopiesSection } from '@/components/business/sheet-copies'
import { RolesSection } from '@/components/business/roles'
import { StepRunsSection } from '@/components/business/step-runs'
import { StepJobsSection } from '@/components/business/step-jobs'
import { StepSkillsSection } from '@/components/business/step-skills'
import { AudienceFields, AudienceSection, audienceKey, isChosen, subjectsOf, useReaderLookups } from '@/components/business/business-audience'
import { BusinessOverview } from '@/components/business/business-overview'
import { BusinessWorksSection } from '@/components/outside/business-works'
import { PluginHistory, StatusBadge, explain, labelOf, packageOf } from '@/components/plugins/plugin-parts'
import { DetailShell, InfoCard, SELECT_CLASS, SettingRow, SettingsCard, useTab, type DetailTab } from '@/components/plugins/detail-shell'
import { formatDateTime } from '@/lib/format'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { ApiError, pluginsApi, type ImportReport, type Member, type PluginListItem, type PluginPackageView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { CONNECTOR_PROBLEMS, IMPORT_STATUS_TEXT, PROBLEM_TEXT, connectionLineTone, connectionStopped } from '@/lib/integrations'
import { keyRefusedText } from '../../../../shared/core/outside-words'
import type { ReadersDraft } from '@/lib/place-readers'
import { useQuery } from '@/lib/use-query'
import { everyWords } from '@/lib/integrations'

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
  if (problem === null && item.install.keyRefused) {
    return (
      <p role="status" data-connection-stopped="key-refused" className="text-body text-warning-text">
        {keyRefusedText(connector.label, '「つなぎ先」')}。記録はそのまま使えます。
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

/** The tabs of a business's page (`?tab=`); 仕事 for one using a connector (its works from outside events), 見られる人 for one in use that keeps records, 読み替え表 only for a use with records. */
export function businessTabs(mapped: boolean, works = false, people = false): DetailTab[] {
  return [
    { key: 'overview', label: '概要' },
    ...(works ? [{ key: 'work', label: '仕事' }] : []),
    ...(people ? [{ key: 'people', label: '見られる人' }] : []),
    { key: 'roles', label: '役割' },
    { key: 'steps', label: '手順' },
    ...(mapped ? [{ key: 'mapping', label: '読み替え表' }] : []),
    { key: 'settings', label: '設定' },
    { key: 'history', label: '履歴' },
  ]
}

export function BusinessDetail({ item, connector, nameOf, onChanged, members }: {
  item: PluginListItem
  /** Its connector as the list shows it (null: none, or not on the shelf). */
  connector: PluginListItem | null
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
  const gone = (install?.mappingPeople ?? []).filter((p) => p.gone)
  const latest = current.versions[current.versions.length - 1]
  const pkg = current.versions.find((v) => v.version === install?.version) ?? latest
  const uses = pkg?.connector ?? null
  // Only a use with records has a mapping and an import; a use of calls alone only reads (no 取り込み・書き戻し).
  const mapped = uses !== null && exchangesRecords(uses)
  // A version no longer usable (not on the shelf) is not among current.versions: start from the newest usable one,
  // or the select shows that one while saving would send the unusable version back (12/20, 法人営業 0.4.1 → 0.4.3).
  const usableInstalled = install && current.versions.some((v) => v.version === install.version) ? install.version : undefined
  const [chosenVersion, setVersion] = useState<string>(usableInstalled ?? latest?.version ?? '')
  // What is shown is what is saved: a choice no longer among the versions falls back to a usable one.
  const version = current.versions.some((v) => v.version === chosenVersion) ? chosenVersion : (usableInstalled ?? latest?.version ?? '')
  // 仕事: a kind of work an event starts, as the version declares it (an older server does not say: shown when it uses a connector).
  const startsWorks = uses !== null && (pkg?.works === undefined || pkg.works.some((w) => w.startOn.length > 0))
  const tabs = businessTabs(mapped && !!install, startsWorks, audienceKey(companyId, current) !== null)
  const tab = useTab(tabs)
  const base = `/companies/${encodeURIComponent(companyId)}`
  const connectorHref = uses ? `${base}/integrations/${encodeURIComponent(uses.id)}` : ''

  // Starting a business that keeps records: who sees them is chosen first, never quietly the whole company.
  const choosing = !install && (current.versions.find((v) => v.version === version)?.types.length ?? 0) > 0
  const [audience, setAudience] = useState<ReadersDraft | null>(null)
  const readers = useReaderLookups(choosing)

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

  const start = () => run('使い始めました', async () => {
    const started = await pluginsApi.install(companyId, item.id, version, null)
    // The server takes the choice once the business is in use. One that fails here is said, and the page keeps asking.
    if (choosing && isChosen(audience)) {
      await pluginsApi.saveAudience(companyId, item.id, subjectsOf(audience), 0).catch((err: unknown) =>
        toast.error('見られる人を保存できませんでした。いまは全社に見えています。「見られる人」で選び直してください', { description: explain(err) }))
    }
    return started
  })

  const versionCard = (
    <SettingsCard title="使う版"
      footer={<>
        <span className="text-small text-muted-foreground">{install ? `最後に変えた人：${nameOf(install.updatedBy)}（${formatDateTime(install.updatedAt)}）` : 'まだ使っていません'}</span>
        <Button size="sm" disabled={busy || !version || (choosing && !isChosen(audience))}
          onClick={() => install ? run('版を保存しました', () => pluginsApi.install(companyId, item.id, version, null)) : start()}>
          {install ? '保存' : '使い始める'}
        </Button>
      </>}>
      <SettingRow label="業務の版" help="新しい版を選ぶと、次に始まる仕事から変わります">
        <select aria-label="版" className={SELECT_CLASS} value={version} onChange={(e) => setVersion(e.target.value)}>
          {current.versions.map((v) => (
            <option key={v.version} value={v.version}>{v.version}{v.version === install?.version ? '（いま使っている版）' : ''}{v.stopped ? '（止められています）' : ''}</option>
          ))}
        </select>
      </SettingRow>
      {choosing && (
        <div>
          <div className="px-5 pt-4">
            <div className="text-body font-medium">見られる人</div>
            <p className="text-small text-muted-foreground">この業務の記録を見られる人を選ぶと、使い始められます。あとから変えられます。</p>
          </div>
          {readers.lookups ? <AudienceFields draft={audience} lookups={readers.lookups} onChange={setAudience} />
            : readers.error ? <ErrorState error={readers.error} onRetry={readers.reload} /> : <ListSkeleton rows={3} />}
        </div>
      )}
    </SettingsCard>
  )

  const connectorCard = (
    <InfoCard title="使うつなぎ先" label="使うつなぎ先">
      {uses ? (
        <div className="flex flex-wrap items-center gap-3 text-body">
          <span className="font-medium">{connector ? labelOf(connector) : uses.label}</span>
          {connector?.install && <span className="text-small text-muted-foreground">{connector.install.version}</span>}
          {connector ? <StatusBadge item={connector} /> : <span className="text-small text-muted-foreground">まだ用意されていません</span>}
          {(connector ? packageOf(connector)?.intake?.polls ?? [] : []).map((p) => <span key={p.name} className="text-small text-muted-foreground">{everyWords(p.every)}ごとに読みにいく</span>)}
          {connector && install?.problem !== 'connector-missing' && (
            <Button asChild variant="outline" size="sm" className="ml-auto"><Link href={connectorHref}>開く</Link></Button>
          )}
          <p className="w-full text-small text-muted-foreground">つなぎ先の鍵・オン/オフ・届いた知らせは、つなぎ先の画面で決めます。</p>
        </div>
      ) : <p className="text-body text-muted-foreground">この業務は外のサービスにはつなぎません。</p>}
    </InfoCard>
  )

  return (
    <DetailShell place={BUSINESS_PLACE} placeHref={`${base}/business`} title={labelOf(current)} badges={<StatusBadge item={current} />}
      description={businessDescription(pkg, uses)} tabs={tabs} current={tab}
      actions={uses && connector && install?.problem !== 'connector-missing'
        ? <Button asChild variant="outline" size="sm"><Link href={connectorHref}>つなぎ先を開く</Link></Button> : undefined}>
      {pkg?.stopped && <Callout variant="paused" role="status">運用担当者が全社で止めています。止めている間は何も送りません。</Callout>}
      {/* What stops it beyond its connector (a changed package, a mapping no longer valid…), on every tab, enabled or not. */}
      {install?.problem && install.problem !== 'off' && !CONNECTOR_PROBLEMS.includes(install.problem) && (
        <Callout variant="warning" role="status" data-business-problem={install.problem}>いまは動いていません：{PROBLEM_TEXT[install.problem]}</Callout>
      )}

      {gone.length > 0 && (
        <Callout variant="warning" role="status">
          <p>担当者の対応表に、会社にいない人が {gone.length} 人います。その人の分は、担当者なしで取り込みます。</p>
          {tab === 'mapping'
            // The table names people by id only: these are the rows to give to someone else, or to take out.
            ? <p className="text-small">対応表の {gone.map((p) => p.id).join('、')} を、いまの担当者に直してください。</p>
            : <Link className="underline" href="?tab=mapping">対応表を直す</Link>}
        </Callout>
      )}

      {tab === 'overview' && (
        <>
          {!install && versionCard}
          <BusinessOverview business={current} connector={connector} stopped={<ConnectionStatus item={current} pkg={pkg} />} connectorCard={connectorCard} />
        </>
      )}

      {tab === 'work' && (install ? <BusinessWorksSection pluginId={item.id} declared={pkg?.works} members={members} /> : <NotYet />)}

      {tab === 'people' && <AudienceSection business={current} nameOf={nameOf} onChanged={detail.reload} />}

      {tab === 'roles' && (install ? (
        <RolesSection pluginId={item.id} members={members} nameOf={nameOf} />
      ) : <NotYet />)}

      {tab === 'steps' && (install ? (
        <>
          <StepJobsSection pluginId={item.id} members={members} nameOf={nameOf} />
          <StepSkillsSection pluginId={item.id} />
          <StepRunsSection pluginId={item.id} />
        </>
      ) : <NotYet />)}

      {tab === 'mapping' && install && d && uses && mapped && (
        <>
          <MappingEditor
            pluginId={item.id}
            system={uses.label}
            detail={d}
            busy={busy}
            nameOf={nameOf}
            onSave={(text) => run('読み替え表を保存しました', (acks) => pluginsApi.saveMapping(companyId, item.id, text, acks))}
            onRestore={(v) => run(`版 ${v} に戻しました`, (acks) => pluginsApi.restoreMapping(companyId, item.id, v, acks))}
          />
          <SettingsCard title="取り込む" description="読み替え表の範囲の案件を、会社の記録に取り込みます（ファイルは作りません）。"
            action={<Button size="sm" variant="outline" disabled={busy || install.problem !== null} onClick={runImport}><ArrowsClockwise size={14} />取り込む</Button>}>
            {(report || accountChanged) && (
              <div className="space-y-3 px-5 py-4">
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
              </div>
            )}
          </SettingsCard>
        </>
      )}

      {tab === 'settings' && (
        <>
          {versionCard}
          {connectorCard}
          {install && <SheetCopiesSection pluginId={item.id} nameOf={nameOf} members={members} />}
          {install && (
            install.enabled ? (
              <SettingsCard title="危険な操作" danger>
                <SettingRow label="この業務を止める" help={uses
                  ? (mapped ? `オフにすると、この業務の ${uses.label} との取り込みと書き戻しも、次の1回から止まります。記録は消えません` : `オフにすると、この業務が ${uses.label} を読むことも、次の1回から止まります。記録は消えません`)
                  : 'オフにしても、記録はそのまま残ります。'}>
                  <Button variant="destructive" size="sm" disabled={busy} onClick={() => setConfirmOff(true)}>止める（オフにする）</Button>
                </SettingRow>
              </SettingsCard>
            ) : (
              <SettingsCard title="オン・オフ">
                <SettingRow label="この業務を使う" help="オンにすると、この業務の記録と手順が使えるようになります">
                  <Button size="sm" disabled={busy} onClick={() => run('オンにしました', () => pluginsApi.setEnabled(companyId, item.id, true))}>オンにする</Button>
                </SettingRow>
              </SettingsCard>
            )
          )}
        </>
      )}

      {tab === 'history' && (d ? <PluginHistory detail={d} nameOf={nameOf} /> : null)}
      {detail.error && !d ? <ErrorState error={detail.error} onRetry={detail.reload} /> : null}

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
    </DetailShell>
  )
}

function NotYet() {
  return <p className="text-body text-muted-foreground">この業務を使い始めると、ここで決められます（「設定」で版を選んで［使い始める］）。</p>
}

const BUSINESS_PLACE = '業務'
