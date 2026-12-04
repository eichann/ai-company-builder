import { useState } from 'react'
import { CaretDown, CaretRight } from '@phosphor-icons/react'
import { TOMARI_MADE_WORDS as W, type TomariMadeShown } from '../../../../shared/tomari-made'

interface Props {
  requestId: string
  made: TomariMadeShown
  /** ［開く］ on one item (ids only): the words of what went wrong, or null when it opened. */
  onOpen: (requestId: string, itemId: string) => Promise<string | null>
}

/**
 * 「作ったもの」 under a row of 「頼んだこと」 (orchestrator design 2026-12-04 stage 2b): what main recorded and checked now
 * (I17, I18) — company paths it may name, cloud files never named, the rest counted. ［開く］ asks main by ids only.
 */
export function TomariMadeList({ requestId, made, onOpen }: Props) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const count = made.items.length + made.hidden
  if (count === 0 && !made.more) return null
  const press = async (itemId: string) => {
    if (busy) return
    setBusy(itemId)
    setSaid(await onOpen(requestId, itemId))
    setBusy(null)
  }
  return (
    <div data-tomari-made={requestId} className="mb-1 ml-2">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-1 text-caption font-normal text-link hover:text-link-hover">
        {open ? <CaretDown size={12} aria-hidden /> : <CaretRight size={12} aria-hidden />}{W.heading(count)}
      </button>
      {open && (
        <div className="ml-3">
          <p className="text-caption font-normal text-text-subtle">{W.note}{made.more ? W.more : ''}</p>
          <ul>
            {made.items.map(item => (
              <li key={item.id} data-made-item={item.id} className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-small text-text">{item.kind === 'file' ? item.path : W.cloud}</span>
                {item.opens && (
                  <button type="button" data-made-open disabled={busy !== null} onClick={() => void press(item.id)}
                    className="shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised disabled:opacity-disabled">［{W.open}］</button>
                )}
              </li>
            ))}
          </ul>
          {made.hidden > 0 && <p data-made-hidden className="text-caption font-normal text-text-subtle">{W.hidden(made.hidden)}</p>}
          {said && <p role="alert" className="text-caption font-normal text-danger-text">{said}</p>}
        </div>
      )}
    </div>
  )
}
