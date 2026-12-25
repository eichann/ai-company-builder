import { memo, useState } from 'react'
import { ArrowCounterClockwise } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { Change, InfoCard, MoreSection, type InfoCardState, type InfoValue } from '../../../shared/ui/InfoCard'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import {
  CREATE_UNDO_BUTTON_LABEL, RECREATE_BUTTON_LABEL, RECREATE_NEEDS_CONFIRMATION, UNDO_BUTTON_LABEL,
  appliedNotice, reconcileResultView, recreateResultView, shownValue, undoResultView,
  type CardActionView, type PluginCardField, type PluginCardOutcome, type PluginOperationCard as Card,
} from '../../../../shared/plugin-operations'
import { readableDay } from '../../../../../shared/core/company-day'
import { reconcilePluginOperation, recreatePluginOperation, undoPluginOperation } from '../api'

const HEADINGS: Record<PluginCardOutcome, { text: (s: string) => string; state: InfoCardState }> = {
  applied: { text: s => `${s} を更新しました`, state: 'done' },
  unchanged: { text: s => `${s} はすでにこの値でした`, state: 'plain' },
  refused: { text: () => '変更しませんでした', state: 'plain' },
  'not-sent': { text: s => `${s} に書けませんでした`, state: 'failed' },
  conflict: { text: () => '先にほかの変更がありました', state: 'attention' },
  unknown: { text: s => `${s} に届いたか分かりません`, state: 'attention' },
  observed: { text: () => '値は変わっていますが、確かめきれていません', state: 'attention' },
}

/** A create (milestone 4: a meeting on a deal, a new deal): what was made, not what changed. */
const CREATE_HEADINGS: Record<PluginCardOutcome, (s: string) => string> = {
  applied: s => `${s} に作りました`,
  unchanged: () => '何も作っていません',
  refused: () => 'まだ作っていません',
  'not-sent': s => `${s} に作れませんでした`,
  conflict: () => '先にほかの変更がありました',
  unknown: s => `${s} に作れたか分かりません`,
  observed: s => `${s} にはありますが、確かめきれていません`,
}

const readable = (shown: string) => readableDay(shown) ?? shown

/** A create's time (ISO) in the member's own clock. */
function shownField(card: Card, f: PluginCardField, v: PluginCardField['after']): string {
  if (card.kind === 'create' && f.field === 'at' && typeof v === 'string' && !Number.isNaN(Date.parse(v))) {
    return new Date(v).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }
  return readable(shownValue(v))
}

/** One field's row: before → after; where nothing was written, the value that was meant and the one there now. */
function rowOf(card: Card, f: PluginCardField): InfoValue {
  const now = f.current !== undefined ? `いまの値：${readable(shownValue(f.current, f.valueLabels))}` : undefined
  if (f.before !== undefined) return { label: f.label, value: <Change before={readable(shownValue(f.before, f.valueLabels))} after={readable(shownValue(f.after, f.valueLabels))} />, from: now }
  const written = card.outcome === 'unchanged' || card.kind === 'create'
  return { label: f.label, value: `${written ? '' : '変えようとした値：'}${shownField(card, f, f.after)}`, from: now }
}

/**
 * An outside system's write made in this consultation (client/shared/plugin-operations.ts):
 * what changed, before → after, and what is not known. 「変更前の値を書き戻す」 is the person's
 * own action, sent with their session; the server re-checks everything and answers.
 */
export const PluginOperationCard = memo(function PluginOperationCard({ card }: { card: Card }) {
  const [busy, setBusy] = useState(false)
  const [action, setAction] = useState<CardActionView | null>(null)
  const created = card.kind === 'create'
  const heading = created ? { text: CREATE_HEADINGS[card.outcome], state: HEADINGS[card.outcome].state } : HEADINGS[card.outcome]
  const canUndo = card.outcome === 'applied' && card.undoable && !!card.operationId && !action?.done
  const canReconcile = card.outcome === 'unknown' && !!card.operationId && !action?.done
  // 「もう一度作る」: only after the server said reconciling found nothing; its warning is confirmed first.
  const [warning, setWarning] = useState<string | null>(null)
  const canRecreate = created && !!card.operationId && action?.recreatable === true && !action.done && warning === null

  const recreate = async (confirm: boolean) => {
    if (!card.operationId || busy) return
    setBusy(true)
    try {
      const result = await recreatePluginOperation(card.companyId, card.pluginId, card.operationId, confirm, card.conversationId ?? undefined)
      if (!confirm && !result.success && result.code === RECREATE_NEEDS_CONFIRMATION) { setWarning(result.error); return }
      setWarning(null)
      setAction(recreateResultView(card, result))
    } finally {
      setBusy(false)
    }
  }

  const run = async (kind: 'undo' | 'reconcile') => {
    if (!card.operationId || busy) return
    setBusy(true)
    try {
      const result = kind === 'undo'
        ? await undoPluginOperation(card.companyId, card.pluginId, card.operationId, card.conversationId ?? undefined)
        : await reconcilePluginOperation(card.companyId, card.pluginId, card.operationId)
      setAction(kind === 'undo' ? undoResultView(card, result) : reconcileResultView(card, result))
    } finally {
      setBusy(false)
    }
  }

  // What the title already says is not said twice; whatever more there is to say stays in sight.
  const title = heading.text(card.systemLabel)
  const said = card.message.startsWith(`${title}。`) ? card.message.slice(title.length + 1) : card.message
  const alerting = heading.state === 'attention' || heading.state === 'failed'
  const undoLabel = busy ? (created ? '取り消しています…' : '書き戻しています…') : card.undoLabel ?? (created ? CREATE_UNDO_BUTTON_LABEL : UNDO_BUTTON_LABEL)
  return (
    <InfoCard label={title} data={{ 'data-outcome': card.outcome }} state={heading.state} title={title}
      where={[card.recordTitle, card.byAi ? 'AI が記録' : null].filter(Boolean).join('・')}
      line={alerting ? undefined : said || undefined} alerts={alerting && said ? [said] : []}
      values={card.fields.map(f => rowOf(card, f))}
      others={canUndo || canReconcile || canRecreate ? <>
        {canUndo && <Button disabled={busy} onClick={() => void run('undo')}><ArrowCounterClockwise size={13} aria-hidden />{undoLabel}</Button>}
        {canReconcile && <Button disabled={busy} onClick={() => void run('reconcile')}>{busy ? '確かめています…' : 'もう一度確かめる'}</Button>}
        {canRecreate && <Button disabled={busy} onClick={() => void recreate(false)}>{RECREATE_BUTTON_LABEL}</Button>}
      </> : undefined}
      note={canUndo ? appliedNotice(card) : undefined}
      more={card.reason || card.byAi ? <>
        {card.reason && <MoreSection title="理由">{card.reason}</MoreSection>}
        {card.byAi && <MoreSection title="記録">AI があなたの代わりに行い、そのように記録されています。</MoreSection>}
      </> : undefined}>
      {action && <div role="status" className={`mt-3 rounded-control border px-3 py-2 text-body text-text ${STATE_BOX[action.tone]}`}>
        {action.message}
        {action.current && action.current.length > 0 && <ul className="mt-1">
          {action.current.map(c => <li key={c.label}>いまの {c.label}：{shownValue(c.value)}</li>)}
        </ul>}
      </div>}
      {warning !== null && <div role="alertdialog" aria-label={RECREATE_BUTTON_LABEL} className={`mt-3 rounded-control border px-3 py-2 text-body text-text ${STATE_BOX.warn}`}>
        <p>{warning}</p>
        <div className="mt-2 flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => void recreate(true)}>{busy ? '作っています…' : '確かめたので作る'}</Button>
          <Button size="sm" disabled={busy} onClick={() => setWarning(null)}>やめる</Button>
        </div>
      </div>}
    </InfoCard>
  )
}, (prev, next) => prev.card.id === next.card.id)
