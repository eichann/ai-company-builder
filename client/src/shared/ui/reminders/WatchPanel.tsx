import { WATCH_WORDS as W, type WatchOnRecord } from '../../../../shared/reminder-views'
import { InfoCard } from '../InfoCard'
import { Button } from '../primitives'
import { useReminderCall } from './useReminderCall'

/** One 見守り, for the member who asked for it alone: how it stands, what it waits for, and ［見守りをやめる］. `named`: also what it is about. */
export function WatchPanel({ watch, stop, named = false }: { watch: WatchOnRecord; stop: (id: string) => Promise<string | null>; named?: boolean }) {
  const { busy, failure, press } = useReminderCall()
  const going = watch.ended === null
  return (
    <InfoCard label={W.heading} data={{ 'data-watch': going ? 'on' : 'ended' }} state={going ? 'awaiting' : 'plain'} title={going ? W.going : W.over} where={W.heading}
      line={watch.ended ?? W.until(watch.until, watch.due)} alerts={watch.unsure ? [W.unsure] : []}
      others={going ? <Button disabled={busy} onClick={() => press(() => stop(watch.id))}>{W.stop}</Button> : undefined}
      note={failure ? <span role="alert" className="text-danger-text">{failure}</span> : undefined}>
      {named && <p className="mt-2 break-words text-body text-text">{watch.about}</p>}
      <details className="mt-3 text-small text-text-muted">
        <summary className="cursor-pointer text-link hover:underline">{W.more}</summary>
        <div className="mt-2 space-y-1">
          <p>{W.site(watch.site)}</p>
          <p>{watch.looked ? W.looked(watch.looked) : W.notLooked}</p>
          {watch.said && <p>{W.said(watch.said)}</p>}
          {going && <p>{W.every}</p>}
        </div>
      </details>
    </InfoCard>
  )
}
