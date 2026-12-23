import { useId, useState } from 'react'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { Dialog, DialogCloseButton, DialogTitle } from '../../../shared/ui/Dialog'
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog'
import { Button } from '../../../shared/ui/primitives'
import type { OkRange } from '../../../../../shared/core/ok-waivers'
import type { OkWaiverList, OkWaiverUseView, OkWaiverView } from '../../../../../shared/types/ok-waivers'
import { endOkWaiver, getOkWaivers, grantOkWaiver, stopAllOkWaivers, undoWaivedWrite, type OkWaiverOutbound } from '../api'
import { rangeFits, rangeText } from '../okWaivers'
import { RangeEdit } from './OkWaiverParts'

const dayText = (iso: string) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}` }

/** A write's values in the range's fields (「割引 17」). */
const valuesText = (w: OkWaiverView, u: OkWaiverUseView) =>
  w.fields.map(f => (u.values[f.field] === undefined || u.values[f.field] === null ? null : `${f.label} ${typeof u.values[f.field] === 'number' && f.money ? `${(u.values[f.field] as number).toLocaleString('ja-JP')}円` : String(u.values[f.field])}`))
    .filter((x): x is string => x !== null).join('・')

interface Props {
  companyId: string
  outbound?: OkWaiverOutbound
  onClose: () => void
}

/**
 * 「OK を省いている決まり」 (design 12/23 §6, words §8): the rules whose OK the person lets be skipped, each with the writes
 * of the last days that skipped it (［元に戻す］ one by one), ［毎回 OK に戻す］, and the range narrowed on the spot. An
 * owner / admin also sees everyone's and may stop them all (behind a confirmation). Nothing here widens a range.
 */
export function OkWaiversDialog({ companyId, outbound, onClose }: Props) {
  const titleId = useId()
  const [list, setList] = useState<OkWaiverList | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [edits, setEdits] = useState<Record<string, OkRange>>({})
  const [stopAsk, setStopAsk] = useState(false)

  const read = async () => {
    const r = await getOkWaivers(companyId, outbound)
    if (r.success) { setList(r.list); setNames(r.names); setEdits({}) } else setError(r.error)
  }
  // Read when the list is on screen (each opening mounts it afresh).
  const shown = useWhenVisible<HTMLDivElement>(() => { void read() })

  const run = async (op: () => Promise<{ success: true } | { success: false; error: string }>) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r = await op()
      if (!r.success) setError(r.error)
      await read()
    } finally {
      setBusy(false)
    }
  }

  // The writes of the last days that skipped the OK, each with ［元に戻す］: also once the waiver ended (to clean up after it).
  const usesOf = (w: OkWaiverView) => (
    w.uses.length > 0 && <ul className="mt-2 divide-y divide-[color:var(--color-border)]">
      {w.uses.map(u => (
        <li key={`${u.recordId}:${u.version}`} className="flex items-center gap-2 py-1 text-small">
          <span className="min-w-0 flex-1 truncate text-text">{u.title}<span className="ml-1 text-text-muted">{valuesText(w, u)}</span></span>
          <span className="text-caption text-text-subtle">{dayText(u.at)}</span>
          {u.undone
            ? <span className="text-caption text-text-muted">元に戻しました</span>
            : <Button size="sm" disabled={busy} onClick={() => void run(async () => {
              const r = await undoWaivedWrite(companyId, u.recordId, u.version, u.versionNow, outbound)
              return r.success ? { success: true } : { success: false, error: r.code === 'VERSION_CONFLICT' ? 'このあとに変わったため、元に戻せません。記録を開いて確かめてください。' : r.error }
            })}>元に戻す</Button>}
        </li>
      ))}
    </ul>
  )
  const live = list?.waivers.filter(w => w.endedAt === null) ?? []
  const ended = list?.waivers.filter(w => w.endedAt !== null) ?? []
  return (
    <Dialog onClose={onClose} labelledBy={titleId} size="lg" padded={false} dismissible={!busy} className="flex max-h-full flex-col">
      <div className="flex flex-shrink-0 items-start gap-2 border-b border-[color:var(--color-border)] p-dialog pb-3">
        <div className="min-w-0 flex-1">
          <DialogTitle id={titleId}>OK を省いている決まり</DialogTitle>
          <p className="mt-1 text-small text-text-muted">範囲の中は OK を待たずに決まります。決まったものは1件ずつ元に戻せます。</p>
        </div>
        <DialogCloseButton onClick={onClose} disabled={busy} />
      </div>
      <div ref={shown} className="min-h-0 flex-1 overflow-auto px-dialog py-3">
        {error && <p role="alert" className="mb-2 text-small text-danger-text">{error}</p>}
        {!list && !error && <p className="text-small text-text-muted">読み込んでいます…</p>}
        {list && live.length === 0 && <p className="text-small text-text-muted">OK を省いている決まりはありません。</p>}
        {live.map(w => {
          const range = edits[w.id] ?? w.range
          const changed = JSON.stringify(range) !== JSON.stringify(w.range)
          return (
            <section key={w.id} aria-label={w.say} className="mb-3 rounded-control border border-[color:var(--color-border)] p-2">
              <p className="text-body font-strong text-text">{w.typeLabel}：{w.say}</p>
              <p className="mt-0.5 text-small text-text-muted">
                {w.mine ? 'あなた' : `${names[w.grantedBy] ?? 'メンバー'}さん`}が{dayText(w.grantedAt)}から・1日 {w.perDay} 件まで
              </p>
              <div className="mt-1 text-small text-text">
                {w.mine
                  ? <>OK を省く範囲：<RangeEdit range={range} fields={w.fields} onChange={r => setEdits(m => ({ ...m, [w.id]: r }))} disabled={busy} /></>
                  : <>OK を省く範囲：{rangeText(w.range, w.fields)}</>}
                {w.mine && changed && <Button size="sm" variant="primary" className="ml-2" disabled={busy || !rangeFits(range, w.range, w.perDay, w.perDay)}
                  onClick={() => void run(() => grantOkWaiver(companyId, { type: w.type, rule: w.rule, range, perDay: w.perDay, how: 'list' }, outbound))}>この範囲にする</Button>}
                {w.mine && changed && !rangeFits(range, w.range, w.perDay, w.perDay) && <span className="ml-1 text-caption text-text-subtle">ここでは狭めるだけできます</span>}
              </div>
              {usesOf(w)}
              <div className="mt-2">
                <Button size="sm" disabled={busy} onClick={() => void run(() => endOkWaiver(companyId, w.id, outbound))}>毎回 OK に戻す</Button>
              </div>
            </section>
          )
        })}
        {ended.length > 0 && <div className="mt-2">
          <p className="text-small text-text-muted">最近やめたもの</p>
          {ended.map(w => <div key={w.id} className="mt-1 text-small text-text">{w.typeLabel}：{w.say}<span className="ml-1 text-text-muted">{w.endedText}</span>{usesOf(w)}</div>)}
        </div>}
        {list?.mayStopAll && live.length > 0 && <div className="mt-3 border-t border-[color:var(--color-border)] pt-2">
          <Button size="sm" variant="danger" disabled={busy} onClick={() => setStopAsk(true)}>OK を省くのを全部やめる</Button>
        </div>}
      </div>
      <ConfirmDialog isOpen={stopAsk} danger title="OK を省くのを全部やめますか？" message="会社のすべての決まりが、次から毎回 OK を待つようになります。"
        confirmText="全部やめる" cancelText="やめる"
        onConfirm={() => { setStopAsk(false); void run(() => stopAllOkWaivers(companyId, outbound)) }} onCancel={() => setStopAsk(false)} />
    </Dialog>
  )
}
