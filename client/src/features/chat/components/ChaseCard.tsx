import { useState } from 'react'
import type { ChaseCardRef, ChaseCardState } from '../../../../shared/chase-card'
import { useInterval } from '../../../shared/hooks/useInterval'
import { RecordReminders } from '../../../shared/ui/reminders/RecordReminders'
import { ReminderEntrust, ReminderPermit } from '../../../shared/ui/reminders/ReminderEntrust'
import { chaseCard, recordReminders } from '../api'

/** 「承認されるまで、催促を任せますか？」 (client/shared/chase-card.ts): what the app read, what would be sent, one press. */
export function ChaseCard({ card }: { card: ChaseCardRef }) {
  const [state, setState] = useState<ChaseCardState | null | undefined>(undefined)
  const calls = recordReminders()
  const [begun, setBegun] = useState(false)
  /** Why a press did not count, where new content took the place of what was pressed (its own line would go with it). */
  const [changed, setChanged] = useState<string | null>(null)
  const load = () => { setBegun(true); return chaseCard().read(card.companyId, card.id).catch(() => null).then(next => { setState(next); return next }) }
  // At once the first time, then each minute.
  useInterval(() => { void load() }, begun ? 60_000 : 0)
  if (state === undefined) return null
  if (state === null) return <p className="my-2 text-small text-text-muted">この内容は、ここには出せなくなりました。任せた催促は、「任せた催促を見せて」と頼むと確かめられます。</p>
  if (state.is === 'done') {
    return (
      <div data-chase-card className="my-2 space-y-2">
        <p className="text-body text-text">任せました。このパソコンで ACB を開いておいてください。</p>
        <RecordReminders companyId={card.companyId} recordId={state.recordId} calls={calls} alone />
      </div>
    )
  }
  const act = async (a: Parameters<typeof calls.act>[2]) => {
    const why = await calls.act(card.companyId, card.id, a)
    const next = await load()
    setChanged(a.do === 'entrust' && next?.is === 'offer' && next.offer.hash !== a.hash ? why : null)
    return why
  }
  return (
    <div data-chase-card className="my-2 space-y-2 rounded-control border border-border bg-surface-raised p-3">
      <p className="text-body font-semibold text-text">承認されるまで、催促を任せますか？</p>
      <p className="text-body text-text">番号「{state.number}」は、いま「{state.stateLabel}」です。</p>
      <p className="text-small text-text-muted">任せると「{state.title}」という名前のやることができ、お知らせもこの名前で届きます。</p>
      {state.pictures.map((src, i) => <img key={i} src={src} alt="読んだ画面" className="w-full rounded-control border border-border" />)}
      <ReminderEntrust
        key={state.offer.hash} offer={state.offer} lead="赤い枠を、この申請の番号・状態・いまの承認者として読みました。" label="この読み方で任せる"
        ports={{ entrust: hash => act({ do: 'entrust', hash }), revise: (hash, change) => act({ do: 'revise', hash, change }) }}
      />
      {changed && <p role="status" className="text-small text-warning-text">{changed}</p>}
      {state.needs && <ReminderPermit via={state.offer.via} needs={state.needs} permit={needs => act({ do: 'permit', needs })} />}
    </div>
  )
}
