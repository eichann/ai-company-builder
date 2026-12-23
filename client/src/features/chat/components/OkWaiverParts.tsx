import { useId, useState } from 'react'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import type { OkRange } from '../../../../../shared/core/ok-waivers'
import type { OkRangeField, OkWaiverAskView } from '../../../../../shared/types/ok-waivers'
import { declineOkWaiver, grantOkWaiver, type OkWaiverOutbound } from '../api'
import { askHeading, limitHint, rangeFits, withBound } from '../okWaivers'

/**
 * A range shown in its fields' words, each number changeable on the spot (inside `upTo`: the declaration, or the waiver
 * being narrowed); a choice or a date is shown as it is.
 */
export function RangeEdit({ range, fields, onChange, disabled }: { range: OkRange; fields: readonly OkRangeField[]; onChange: (r: OkRange) => void; disabled?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      {range.map(b => {
        const f = fields.find(x => x.field === b.field)
        const label = f?.label ?? b.field
        if (typeof b.value !== 'number') {
          const shown = Array.isArray(b.value) ? b.value.map(v => f?.options?.find(o => o.value === v)?.label ?? String(v)).join('・') : String(b.value ?? '')
          return <span key={b.field}>{label} {shown}</span>
        }
        return (
          <label key={b.field} className="inline-flex items-center gap-1">
            {label}
            <input type="number" inputMode="numeric" value={b.value} disabled={disabled} aria-label={`${label}の上限`}
              onChange={e => { const v = Number(e.target.value); if (e.target.value !== '' && Number.isFinite(v)) onChange(withBound(range, b.field, v)) }}
              className="w-20 rounded-control border border-border-control bg-bg px-1.5 py-0.5 text-body text-text focus:border-focus-border focus:outline-none" />
            {f?.money ? '円' : ''}{b.op === 'lt' ? '未満' : 'まで'}
          </label>
        )
      })}
    </span>
  )
}

interface AskProps {
  companyId: string
  ask: OkWaiverAskView
  outbound?: OkWaiverOutbound
  /** The person answered: 「今のままにする」 lets a list go on to the next one; after 「次から OK を省く」 the card stays to say so. */
  onAnswered?: (what: 'granted' | 'declined') => void
  /** ［OK を省いている決まりを見る］ after saying yes. */
  onOpenList?: () => void
}

/**
 * Right after the person gave a rule's OK (design 12/23 §6, words §8): what their past OKs were, and whether to let the
 * writes inside a range skip it from now on. The facts only; the numbers start at the highest OK given and may be lowered
 * (or raised up to the declaration) on the spot. Ignoring it is fine: it asks again later.
 */
export function OkWaiverAsk({ companyId, ask, outbound, onAnswered, onOpenList }: AskProps) {
  const [range, setRange] = useState<OkRange>(ask.range)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<'granted' | 'declined' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const hintId = useId()
  const fits = rangeFits(range, ask.upTo, ask.perDay, ask.perDayMax)

  const press = async (what: 'grant' | 'decline') => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r = what === 'grant'
        ? await grantOkWaiver(companyId, { type: ask.type, rule: ask.rule, range, perDay: ask.perDay, how: 'card' }, outbound)
        : await declineOkWaiver(companyId, ask.type, ask.rule, outbound)
      if (r.success) { const answer = what === 'grant' ? 'granted' as const : 'declined' as const; setDone(answer); onAnswered?.(answer) } else setError(r.error)
    } finally {
      setBusy(false)
    }
  }

  if (done === 'declined') return <p role="status" className="mt-2 text-small text-text-muted">今のままにしました。しばらくはお聞きしません。</p>
  if (done === 'granted') {
    return (
      <div role="status" className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX.ok}`}>
        次から OK を省きます。やめるときは「OK を省いている決まり」で［毎回 OK に戻す］を押してください。
        {onOpenList && <Button size="sm" variant="ghost" className="ml-1" onClick={onOpenList}>OK を省いている決まりを見る</Button>}
      </div>
    )
  }
  return (
    <div role="group" aria-label="OK を省くか" className={`mt-2 rounded-control border p-2 text-small ${STATE_BOX.info}`}>
      <p className="font-strong text-text">{askHeading(ask, Date.now())}</p>
      <p className="mt-0.5 text-caption font-normal text-text-subtle">決まり：{ask.say}{ask.requesters > 1 ? `（${ask.requesters}人からのお願い）` : ''}</p>
      <p className="mt-1 text-text">
        あとから直したものもありません。次から <RangeEdit range={range} fields={ask.fields} onChange={setRange} disabled={busy} /> は、OK を待たずに決まるようにしますか？
        決まったものは、1日1回まとめてお知らせします。1件ずつ元に戻せます。
      </p>
      {error && <p role="alert" className="mt-1 text-danger-text">{error}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" aria-describedby={hintId} disabled={busy || !fits} onClick={() => void press('grant')}>次から OK を省く</Button>
        <Button size="sm" disabled={busy} onClick={() => void press('decline')}>今のままにする</Button>
        <span id={hintId} className="text-caption font-normal text-text-subtle">{fits ? '' : limitHint(ask.upTo, ask.fields)}</span>
      </div>
    </div>
  )
}
