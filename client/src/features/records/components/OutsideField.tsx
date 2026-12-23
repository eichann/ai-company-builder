import { useState } from 'react'
import type { RecordCardField, RecordCardView } from '../../../../shared/record-views'
import { outsideInputValue } from '../../../../shared/record-views'
import { saveResultView, type SaveResultView } from '../../../../shared/plugin-operations'
import { BUTTON_SIZE, PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'
import { SMALL_BUTTON } from '../../../shared/ui/RecordPage'
import { saveOutsideField, type OutsideFieldSaves } from '../api'

const TONE: Record<SaveResultView['tone'], string> = {
  ok: 'text-text-muted',
  warn: 'text-warning-text',
  error: 'text-danger-text',
}

/**
 * A field its connected service owns (design 「確かめて1回押す」 §0): never changed in ACB alone. One the person can
 * write there is changed in place — press the value, change it, ［<service>に保存］ (the service first, then ACB; on
 * failure the typed text stays and nothing changed). One only the service changes says where to change it.
 */
export function OutsideField({ companyId, recordId, version, field, outside, onSaved, saves }: {
  companyId: string
  recordId: string
  version: number
  field: RecordCardField
  outside: NonNullable<RecordCardView['outside']>
  /** The card reads again (ACB now holds what the service took). */
  onSaved: () => void
  saves?: OutsideFieldSaves
}) {
  const edit = field.outside
  const [text, setText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<SaveResultView | null>(null)
  if (!edit) return null
  const service = outside.service
  const value = <dd className="whitespace-pre-wrap break-words text-small">{field.value || '未入力'}</dd>
  if (edit.rule === 'read-only' || edit.kind === 'other' || outside.update === null) {
    const where = outside.unreadable ? 'つなぎ方の設定が読めないため、いまは直せません。管理者に相談してください' : `${service}で直してください`
    return <>{value}<dd className="text-caption font-normal text-text-muted">{where}</dd></>
  }
  const update = outside.update
  if (text === null) {
    return (
      <>
        <dd>
          <button type="button" onClick={() => { setSaid(null); setText(edit.raw === null ? '' : String(edit.raw)) }} title={`押すと直せます（${service}に保存します）`}
            className="w-full whitespace-pre-wrap break-words rounded-small text-left text-small hover:bg-surface-sunken">
            {field.value || <span className="text-text-muted">未入力（押して入れる）</span>}
          </button>
        </dd>
        {said && <dd role="status" className={`text-caption font-normal ${TONE[said.tone]}`}>{said.message}</dd>}
      </>
    )
  }
  const save = async () => {
    const parsed = outsideInputValue(edit, text)
    if (!parsed.ok) { setSaid({ keep: true, tone: 'error', message: parsed.error }); return }
    setBusy(true)
    const result = await saveOutsideField(companyId, { pluginId: outside.pluginId, update }, recordId, version, edit.name, parsed.value, saves)
      .catch(() => ({ success: false as const, offline: true, code: null, error: `${service}に届いたか分かりません。記録を開き直して確かめてください。` }))
    setBusy(false)
    const view = saveResultView(service, result)
    setSaid(view)
    if (!view.keep) { setText(null); onSaved() }
  }
  const input = 'w-full rounded-control border border-border bg-surface-raised px-2 py-1 text-small'
  return (
    <dd className="space-y-1.5">
      {edit.kind === 'choice'
        ? (
          <select aria-label={field.label} value={text} disabled={busy} onChange={e => setText(e.target.value)} className={input}>
            <option value="">（空にする）</option>
            {edit.options?.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        )
        : (
          <input autoFocus aria-label={field.label} value={text} disabled={busy}
            type={edit.kind === 'date' ? 'date' : edit.kind === 'datetime' ? 'datetime-local' : 'text'}
            inputMode={edit.kind === 'number' ? 'decimal' : undefined}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void save() }
              if (e.key === 'Escape') setText(null)
            }}
            className={input} />
        )}
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" disabled={busy} onClick={() => void save()} className={`${PRIMARY_ACTION} ${BUTTON_SIZE.sm} rounded-control`}>
          {busy ? `${service}に保存しています…` : `${service}に保存`}
        </button>
        <button type="button" disabled={busy} onClick={() => { setText(null); setSaid(null) }} className={SMALL_BUTTON}>やめる</button>
      </div>
      {said && <p role="status" className={`text-caption font-normal ${TONE[said.tone]}`}>{said.message}</p>}
    </dd>
  )
}
