// 設定 → AI に任せること → 「気づきを出す」's 細かい設定 (owner decision 2026-12-15): each kind on or off and after how long it
// shows, new ones a day and Mac notifications a day — this member's, for this company, on this PC only (main keeps it;
// it goes with each read of 気づき). Bounds and kinds are the shared table's (`INSIGHT_KIND_TABLE`); a number outside
// them is refused by the one rule before anything is kept or sent.
import { Callout, Switch } from '../../../shared/ui/primitives'
import {
  INSIGHT_KIND_TABLE, INSIGHT_KINDS, INSIGHT_TUNING_LIMITS, type InsightKind, type InsightTuning,
} from '../../../../../shared/core/insights'
import { INSIGHT_KIND_NAMES, INSIGHT_UNIT_WORDS } from '../../../../../shared/core/insight-words'
import { useInsightTuning } from '../hooks/useInsightTuning'

const FIELD = 'w-16 rounded-control border border-border-control bg-bg px-2 py-1 text-body text-text focus:border-focus-border focus:outline-none disabled:opacity-disabled'

/** A whole number typed in a field, read when the member leaves it (Enter too); anything else is NaN (the rule refuses it). */
function NumberField({ label, value, min, max, disabled, onCommit }: {
  label: string; value: number; min: number; max: number; disabled: boolean; onCommit: (n: number) => Promise<boolean>
}) {
  const commit = (el: HTMLInputElement) => {
    const n = el.value.trim() === '' ? Number.NaN : Number(el.value)
    // Refused (out of bounds, not kept): the field shows what is kept again.
    if (n !== value) void onCommit(n).then(kept => { if (!kept) el.value = String(value) })
  }
  return (
    <input
      // A kept value redraws the field (a refused one goes back to what is kept).
      key={value}
      type="number" inputMode="numeric" min={min} max={max} step={1} defaultValue={value}
      aria-label={label} disabled={disabled} className={FIELD}
      onBlur={e => commit(e.currentTarget)}
      onKeyDown={e => { if (e.key === 'Enter') commit(e.currentTarget) }}
    />
  )
}

export function InsightTuningCard({ companyId }: { companyId: string }) {
  const { loadRef, tuning, error, busy, change } = useInsightTuning(companyId)
  if (!tuning) return <div ref={loadRef}>{error && <Callout tone="danger" role="alert">{error}</Callout>}</div>

  const withKind = (kind: InsightKind, part: Partial<InsightTuning['kinds'][InsightKind]>): InsightTuning =>
    ({ ...tuning, kinds: { ...tuning.kinds, [kind]: { ...tuning.kinds[kind], ...part } } })

  return (
    <div ref={loadRef} data-insight-tuning className="mt-3 space-y-3 rounded-control border border-border-control p-3">
      <p className="text-small text-text-muted">細かい設定（このパソコンだけに残ります。ほかのパソコンでは初めの値です）</p>
      <ul className="space-y-2">
        {INSIGHT_KINDS.map(kind => {
          const row = INSIGHT_KIND_TABLE[kind]
          const mine = tuning.kinds[kind]
          const name = INSIGHT_KIND_NAMES[kind]
          return (
            <li key={kind} data-insight-kind={kind} className="flex flex-wrap items-center gap-2">
              <Switch on={mine.on} label={name} disabled={busy} onToggle={() => void change(withKind(kind, { on: !mine.on }))} className="" />
              <span className={`min-w-0 flex-1 text-body ${mine.on ? 'text-text' : 'text-text-muted'}`}>{name}</span>
              <NumberField
                label={`${name}：何${INSIGHT_UNIT_WORDS[row.unit]}たったら出すか`} value={mine.threshold} min={row.min} max={row.max}
                disabled={busy || !mine.on} onCommit={n => change(withKind(kind, { threshold: n }))}
              />
              <span className="text-small text-text-muted">{INSIGHT_UNIT_WORDS[row.unit]}たったら（{row.min}〜{row.max}）</span>
            </li>
          )
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2" data-insight-per-day="fresh">
        <span className="text-body">新しい気づきは1日</span>
        <NumberField
          label="新しい気づきの1日の数" value={tuning.freshPerDay} min={INSIGHT_TUNING_LIMITS.freshPerDay.min} max={INSIGHT_TUNING_LIMITS.freshPerDay.max}
          disabled={busy} onCommit={n => change({ ...tuning, freshPerDay: n })}
        />
        <span className="text-small text-text-muted">件まで（{INSIGHT_TUNING_LIMITS.freshPerDay.min}〜{INSIGHT_TUNING_LIMITS.freshPerDay.max}）</span>
      </div>
      <div className="flex flex-wrap items-center gap-2" data-insight-per-day="desktop">
        <span className="text-body">Mac の通知は1日</span>
        <NumberField
          label="Mac の通知の1日の数" value={tuning.desktopPerDay} min={INSIGHT_TUNING_LIMITS.desktopPerDay.min} max={INSIGHT_TUNING_LIMITS.desktopPerDay.max}
          disabled={busy} onCommit={n => change({ ...tuning, desktopPerDay: n })}
        />
        <span className="text-small text-text-muted">回まで（0 で出しません）</span>
      </div>
      {error && <Callout tone="danger" role="alert">{error}</Callout>}
    </div>
  )
}
