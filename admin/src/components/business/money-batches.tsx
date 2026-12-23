'use client'

// 「金額をまとめて承認する」 of one business (owner decisions 2026-12-17 / 12-20; shared/core/money-batch.ts): お金の欄は
// いつも承認が要る。そのうえで、決めた金額より小さい見込みの変更だけは、承認する人ごとに1日（または1週間）分を1枚にまとめて
// 承認できる。設定のない欄は、これまでどおり1件ずつ。The server decides every rule (owner / admin, a money field, whole yen).
import { useState } from 'react'
import { toast } from 'sonner'
import { Coins } from '@phosphor-icons/react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { pluginsApi, type PluginMoneyBatchesView } from '@/lib/api'
import { useCompany } from '@/lib/company-context'
import { describeError } from '@/lib/errors'
import { formatDateTime } from '@/lib/format'
import { useQuery } from '@/lib/use-query'

type Field = PluginMoneyBatchesView['fields'][number]
type Window = 'day' | 'week'

const WINDOW_LABELS: Record<Window, string> = { day: '1日ごと', week: '1週間ごと（月曜から）' }

/** Digits typed by a person (commas and full-width digits allowed) → whole yen, or null. */
export function yenTyped(text: string): number | null {
  const t = text.trim().replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[,，]/g, '').replace(/円$/, '')
  if (!/^\d{1,13}$/.test(t)) return null
  const n = Number(t)
  return Number.isSafeInteger(n) && n >= 1 ? n : null
}

export function MoneyBatchesSection({ pluginId, nameOf }: { pluginId: string; nameOf: (id: string) => string }) {
  const { companyId } = useCompany()
  const batches = useQuery(`plugin-money-batches:${companyId}:${pluginId}`, () => pluginsApi.moneyBatches(companyId, pluginId))
  const view = batches.data
  if (!view || view.fields.length === 0) return null
  return (
    <section className="space-y-3" aria-label="金額をまとめて承認する">
      <h3 className="flex items-center gap-2 text-body font-medium"><Coins size={14} />金額をまとめて承認する</h3>
      <p className="text-small text-muted-foreground">
        金額の変更は、いつも承認する人の承認が要ります。決めた金額より小さい見込みの変更だけは、承認する人ごとに1日（または1週間）分を1枚にまとめて、1回で承認できます。
        決めた金額以上の変更や、変更の前の金額が決めた金額以上のものは、これまでどおり1件ずつ承認します。承認するまで、外のサービスには書き戻しません。
      </p>
      {view.fields.map((f) => (
        <FieldBatch key={`${f.field}:${f.updatedAt ?? ''}`} pluginId={pluginId} field={f} nameOf={nameOf}
          onSaved={(next) => batches.setData(() => next)} />
      ))}
    </section>
  )
}

function FieldBatch({ pluginId, field, nameOf, onSaved }: {
  pluginId: string
  field: Field
  nameOf: (id: string) => string
  onSaved: (view: PluginMoneyBatchesView) => void
}) {
  const { companyId } = useCompany()
  const [amount, setAmount] = useState(field.setting ? String(field.setting.thresholdYen) : '')
  const [window, setWindow] = useState<Window>(field.setting?.window ?? 'day')
  const [busy, setBusy] = useState(false)
  const yen = yenTyped(amount)
  const changed = !field.setting || field.setting.thresholdYen !== yen || field.setting.window !== window
  const save = async (setting: { thresholdYen: number; window: Window } | null) => {
    setBusy(true)
    try {
      onSaved(await pluginsApi.setMoneyBatch(companyId, pluginId, field.field, setting))
      toast.success(setting ? `「${field.typeLabel}の${field.label}」をまとめて承認するようにしました` : `「${field.typeLabel}の${field.label}」を1件ずつ承認するようにしました`)
    } catch (err) {
      toast.error('保存できませんでした', { description: describeError(err) })
    } finally {
      setBusy(false)
    }
  }
  const inputId = `money-batch-${field.field}`
  return (
    <fieldset className="space-y-2 rounded-control border p-3" aria-label={`${field.typeLabel}の${field.label}`}>
      <legend className="px-1 text-body">{field.typeLabel}の{field.label}</legend>
      <p role="status" className="text-small text-muted-foreground">
        {field.setting
          ? `いまは ${field.setting.thresholdYen.toLocaleString('ja-JP')}円より小さい変更を、${WINDOW_LABELS[field.setting.window]}にまとめて承認します。`
          : 'いまは1件ずつ承認します。'}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-body">
        <label htmlFor={inputId}>この金額より小さい変更をまとめる</label>
        <Input id={inputId} inputMode="numeric" className="w-40" value={amount}
          placeholder="例：1000000" onChange={(e) => setAmount(e.target.value)} />
        <span>円</span>
        <label className="flex items-center gap-1">
          まとめる単位
          <select className="h-9 rounded-control border bg-transparent px-2 text-body" value={window} onChange={(e) => setWindow(e.target.value as Window)}>
            {(Object.keys(WINDOW_LABELS) as Window[]).map((w) => <option key={w} value={w}>{WINDOW_LABELS[w]}</option>)}
          </select>
        </label>
      </div>
      {amount.trim() !== '' && yen === null && <p role="alert" className="text-small text-danger-text">1円以上の金額を、数字で入れてください（例：1000000）。</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || yen === null || !changed} onClick={() => yen !== null && save({ thresholdYen: yen, window })}>保存</Button>
        {field.setting && <Button size="sm" variant="outline" disabled={busy} onClick={() => save(null)}>1件ずつ承認に戻す</Button>}
      </div>
      {field.updatedAt && field.updatedBy && (
        <p className="text-small text-muted-foreground">{formatDateTime(field.updatedAt)} に {nameOf(field.updatedBy)} さんが変えました</p>
      )}
    </fieldset>
  )
}
