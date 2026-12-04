import { TOMARI_FINISH_PRESS_WORDS as W, type TomariFinishView } from '../../../../shared/tomari-asked'
import type { TomariFinishLineKind } from '../../../../shared/tomari-handoff'

interface Props {
  groupId: string
  /** The line's kind (its id): its buttons show only while main still says the finishing waits in that way. */
  kind: TomariFinishLineKind | 'awaiting'
  finish: TomariFinishView | undefined
  /** A press went and has not come back yet (no second press meanwhile). */
  pressing: boolean
  said: string | null
  onPress: (groupId: string, action: 'start' | 'cancel') => void
}

/**
 * Under a finishing's app line in とまり's conversation, and on its group in 「頼んだこと」 (orchestrator design 2026-12-04
 * stage 2a, D-N2): the member's own words it rests on, and ［仕上げる］／［ある分で仕上げる］／［やめる］ while main says it waits
 * for that press. A press is the member's (main checks the mark and that the finished members shown did not change); the
 * buttons go once main's next view no longer offers them.
 */
export function TomariFinishLine({ groupId, kind, finish, pressing, said, onPress }: Props) {
  const offered = !!finish && (kind === 'awaiting' ? finish.status === 'awaiting' : finish.status === kind)
  if (!finish && !said) return null
  const some = !!finish && finish.finished.length < finish.count
  const startWord = some ? W.startWithSome : W.start
  return (
    <div data-tomari-finish={groupId} data-finish-kind={kind} className="flex min-w-0 flex-wrap items-center gap-2">
      {finish && <span data-finish-words className="min-w-0 truncate text-small text-text-muted">{kind === 'awaiting' ? W.awaiting(finish.words) : W.asked(finish.words)}</span>}
      {offered && kind !== 'awaiting' && finish.finished.length > 0 && (
        <button type="button" data-finish-start disabled={pressing} onClick={() => onPress(groupId, 'start')}
          className="shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised disabled:opacity-disabled">［{startWord}］</button>
      )}
      {offered && (
        <button type="button" data-finish-cancel disabled={pressing} onClick={() => onPress(groupId, 'cancel')}
          className="shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised disabled:opacity-disabled">［{kind === 'awaiting' ? W.cancelAwaiting : W.cancel}］</button>
      )}
      {said && <span role="alert" className="text-caption font-normal text-danger-text">{said}</span>}
    </div>
  )
}
