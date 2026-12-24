'use client'

// A business's 読み替え表 (plugins.md "The mapping" and "The admin pages 「業務」 and 「つなぎ先」"): as a table or as
// YAML, its versions and 「この版に戻す」, 「<service> に聞いて確かめる」 on the text being edited, the
// acknowledgement an automatic field needs (the server refuses without it), and the import's report.
// The outside system is named by the connector's label, never a fixed 「HubSpot」.
import { useState } from 'react'
import { toast } from 'sonner'

import { explain } from '@/components/plugins/plugin-parts'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, pluginsApi, type ImportReport, type PluginDetail, type PluginMappingCheck } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { formatDateTime } from '@/lib/format'
import {
  IMPORT_STATUS_TEXT,
  UNATTENDED_LABELS,
  WRITE_CHOICE_LABELS,
  autoUnavailable,
  changeMappingField,
  changeUnattended,
  unattendedOf,
  type UnattendedChoice,
  closingNote,
  describeReason,
  mappingRows,
  type WriteChoice,
} from '@/lib/integrations'

export function ImportReportView({ report, system }: { report: ImportReport; system: string }) {
  return (
    <div className="rounded-card border px-4 py-3 text-body" role="status">
      <p className="font-medium">{IMPORT_STATUS_TEXT[report.status]}{report.reason ? `（${describeReason(report.reason)}）` : ''}</p>
      <ul className="mt-1 text-muted-foreground">
        {Object.entries(report.objects).map(([name, o]) => (
          <li key={name}>
            {name}：見た {o.seen} 件／新しく {o.created} 件／更新 {o.updated} 件／変わらず {o.unchanged} 件
            {Object.keys(o.problems).length > 0 && `／読み替えられなかった欄：${Object.keys(o.problems).join('、')}`}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-small text-muted-foreground">ここに出ていない案件が {system} にない、という意味ではありません（範囲と件数の上限は読み替え表で決まります）。</p>
    </div>
  )
}

export function MappingEditor({ pluginId, system, detail, busy, nameOf, onSave, onRestore }: {
  pluginId: string
  /** The outside system's name (the connector's label). */
  system: string
  detail: PluginDetail
  busy: boolean
  nameOf: (id: string) => string
  onSave: (text: string) => Promise<boolean>
  onRestore: (version: number) => Promise<boolean>
}) {
  const { companyId } = useCompany()
  const saved = detail.mapping?.text ?? ''
  const [draft, setDraft] = useState(saved)
  const [base, setBase] = useState(saved)
  const [mode, setMode] = useState<'table' | 'yaml'>('table')
  const [check, setCheck] = useState<PluginMappingCheck | null>(null)
  const [checkErrors, setCheckErrors] = useState<string[]>([])
  const [checking, setChecking] = useState(false)
  // A new version arrived from the server (saved / restored): start from it.
  if (saved !== base) {
    setBase(saved)
    setDraft(saved)
  }
  const table = mappingRows(draft, detail.policies)
  const unattendedNow = unattendedOf(draft)
  const dirty = draft !== saved

  const askOutside = async () => {
    setChecking(true)
    setCheck(null)
    setCheckErrors([])
    try {
      setCheck(await pluginsApi.checkMapping(companyId, pluginId, draft))
    } catch (err) {
      if (err instanceof ApiError && err.code === 'MAPPING_INVALID' && Array.isArray(err.body?.errors)) setCheckErrors(err.body.errors as string[])
      else toast.error('確かめられませんでした', { description: explain(err) })
    } finally {
      setChecking(false)
    }
  }

  const setField = (object: string, field: string, change: { from?: string; choice?: WriteChoice }) =>
    setDraft((t) => changeMappingField(t, object, field, change))

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body font-medium">
          読み替え表{detail.mapping ? `（版 ${detail.mapping.version}）` : ''}
        </h3>
        <div className="flex gap-1">
          <Button size="sm" variant={mode === 'table' ? 'secondary' : 'ghost'} onClick={() => setMode('table')}>表で直す</Button>
          <Button size="sm" variant={mode === 'yaml' ? 'secondary' : 'ghost'} onClick={() => setMode('yaml')}>文字で直す（詳しい人向け）</Button>
        </div>
      </div>
      <p className="text-small text-muted-foreground">
        ACB の欄と {system} の項目の対応、取り込む範囲、欄ごとの書き戻し方を決めます。保存すると新しい版になり、前の版に戻せます。
      </p>
      {detail.mappingErrors.length > 0 && (
        <Callout variant="danger" title="いま使っている読み替え表に直すところがあります">
          <ul className="list-disc pl-5">{detail.mappingErrors.map((e) => <li key={e}>{e}</li>)}</ul>
        </Callout>
      )}

      {mode === 'table' ? (
        table.ok ? (
          <div className="overflow-x-auto">
            <table className="w-full text-body">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-1 pr-3 font-normal">ACB の欄</th>
                  <th className="py-1 pr-3 font-normal">{system} の項目</th>
                  <th className="py-1 font-normal">書き戻し</th>
                </tr>
              </thead>
              <tbody>
                {table.rows.map((r) => (
                  <tr key={`${r.object}.${r.field}`} className="border-t">
                    <td className="py-1.5 pr-3">
                      {detail.labels?.[r.object]?.label ?? r.object}・{detail.labels?.[r.object]?.fields[r.field] ?? r.field}
                      <span className="ml-1 text-small text-muted-foreground">{r.object}.{r.field}</span>
                    </td>
                    <td className="py-1.5 pr-3">
                      <Input aria-label={`${r.field} の ${system} の項目`} className="h-8" value={r.from}
                        onChange={(e) => setField(r.object, r.field, { from: e.target.value })} />
                    </td>
                    <td className="py-1.5">
                      <select aria-label={`${r.field} の書き戻し`} className="h-8 rounded-control border bg-transparent px-2 text-body" value={r.choice}
                        onChange={(e) => setField(r.object, r.field, { choice: e.target.value as WriteChoice })}>
                        {(Object.keys(WRITE_CHOICE_LABELS) as WriteChoice[]).filter((c) => !(autoUnavailable(r) && c === 'auto'))
                          .map((c) => <option key={c} value={c}>{WRITE_CHOICE_LABELS[c]}</option>)}
                      </select>
                      {r.aiAsks && r.choice === 'auto' && <p className="mt-1 text-small text-muted-foreground">AI が書くときは、頼んだ本人が確かめて押してから書き戻します。</p>}
                      {closingNote(r) && <p className="mt-1 text-small text-muted-foreground">{closingNote(r)}</p>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <fieldset className="mt-3 space-y-1">
              <legend className="text-body font-medium">AI がひとりで動くとき（人がいない回）</legend>
              {(Object.keys(UNATTENDED_LABELS) as UnattendedChoice[]).map((c) => (
                <label key={c} className="flex items-center gap-2 text-body">
                  <input type="radio" name={`unattended-${pluginId}`} checked={unattendedNow === c}
                    onChange={() => setDraft((t) => changeUnattended(t, c))} />
                  {UNATTENDED_LABELS[c]}
                </label>
              ))}
              {typeof unattendedNow === 'object' && (
                <label className="flex items-center gap-2 text-body">
                  <input type="radio" name={`unattended-${pluginId}`} checked readOnly />
                  {`選んだ欄だけ、人がいなくても書き戻す：${unattendedNow.listed.join('・') || 'なし'}（欄を変えるのは「文字で直す」から）`}
                </label>
              )}
              <p className="text-small text-muted-foreground">「承認してから書き戻す」の欄は、どれを選んでも承認のお願いになります。</p>
              <p className="text-small text-muted-foreground">保存すると、この業務でまだ承認されていないお願いは使えなくなり、お願いし直しになります。</p>
            </fieldset>
            <p className="mt-2 text-small text-muted-foreground">
              「自動で書き戻す」にした欄は、保存するときに「その欄の変更をきっかけに動く {system} のワークフローがないか」の確認をお願いします。
              表で保存すると、文字の中のコメント（# の行）は残りません。
            </p>
          </div>
        ) : (
          <p role="alert" className="text-body text-destructive">表にできません（{table.error}）。「文字で直す」で直してください。</p>
        )
      ) : (
        <Textarea aria-label="読み替え表（文字）" className="min-h-72 font-mono text-small" value={draft} onChange={(e) => setDraft(e.target.value)} />
      )}

      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || !dirty} onClick={() => onSave(draft)}>保存（新しい版にする）</Button>
        <Button size="sm" variant="outline" disabled={busy || checking} onClick={askOutside}>
          {checking ? '確かめています…' : `${system} に聞いて確かめる`}
        </Button>
        {dirty && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(saved)}>変更を取り消す</Button>}
      </div>

      {checkErrors.length > 0 && (
        <Callout variant="danger" title="読み替え表の書き方に直すところがあります">
          <ul className="list-disc pl-5">{checkErrors.map((e) => <li key={e}>{e}</li>)}</ul>
        </Callout>
      )}
      {check && <CheckResult check={check} system={system} />}

      {detail.mappingVersions.length > 1 && (
        <div className="space-y-1">
          <h4 className="text-small font-medium text-muted-foreground">これまでの版</h4>
          <ul className="divide-y text-body">
            {detail.mappingVersions.map((v) => (
              <li key={v.version} className="flex flex-wrap items-center gap-x-3 py-1.5">
                <span>版 {v.version}</span>
                <span className="text-muted-foreground">{formatDateTime(v.createdAt)}・{nameOf(v.createdBy)}</span>
                {v.version === detail.mapping?.version ? (
                  <Badge variant="outline">いま使っている版</Badge>
                ) : (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRestore(v.version)}>この版に戻す</Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

function CheckResult({ check, system }: { check: PluginMappingCheck; system: string }) {
  if (!check.reachable) {
    return (
      <Callout variant="warning" role="status">
        {system} に聞けませんでした：{describeReason(check.reason)}。保存はできますが、項目名が合っているかは確かめられていません。
      </Callout>
    )
  }
  const entries = Object.entries(check.objects)
  const errors = entries.flatMap(([, o]) => o.errors)
  const warnings = entries.flatMap(([, o]) => o.warnings)
  return (
    <div role="status" className="space-y-1 rounded-card border px-4 py-2 text-body">
      {errors.length === 0 && warnings.length === 0 && <p className="font-medium">{system} の項目と合っています。</p>}
      {errors.length > 0 && (
        <>
          <p className="font-medium text-destructive">{system} と合わないところがあります</p>
          <ul className="list-disc pl-5">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </>
      )}
      {warnings.length > 0 && (
        <>
          <p className="font-medium">気をつけるところ</p>
          <ul className="list-disc pl-5">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </>
      )}
    </div>
  )
}

/** An automatic field the server asked to be acknowledged, and the change to send again with it. */
export type AckRequest = { fields: string[]; acknowledgement: string; label: string; change: (acknowledgeAuto: string[]) => Promise<PluginDetail> }

export function AcknowledgeDialog({ request, system, busy, onCancel, onConfirm }: {
  request: AckRequest | null
  system: string
  busy: boolean
  onCancel: () => void
  onConfirm: (fields: string[]) => Promise<void>
}) {
  const [checked, setChecked] = useState(false)
  return (
    <Dialog open={request !== null} onOpenChange={(o) => { if (!o) { setChecked(false); onCancel() } }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>自動で書き戻す欄の確認</DialogTitle>
          <DialogDescription>
            次の欄は、AI の変更がすぐ {system} に書き込まれます。{system} 側で、その欄の変更をきっかけにメールや通知などが動く設定（ワークフロー）がないかを確かめてください。
            あとで ACB から前の値を書き戻しても、{system} 側で動いたことは元に戻りません。
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc pl-5 text-body">{request?.fields.map((f) => <li key={f}>{f}</li>)}</ul>
        <label className="flex items-start gap-2 text-body">
          <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          <span>{request?.acknowledgement || `この欄の変更をきっかけに動く ${system} のワークフローがないか確かめました`}</span>
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={() => { setChecked(false); onCancel() }}>やめる</Button>
          <Button disabled={!checked || busy} onClick={async () => { const f = request?.fields ?? []; setChecked(false); await onConfirm(f) }}>
            確認して保存する
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
