// ファイル's 「よく使う場所」 (filePlaces.ts; design 「左レールと記録のオンオフ」 §3-2): one line above the tree, however many places
// there are (the list scrolls inside). ［すべて］ first; the company's places, then the member's (★). A place not found says
// so and can be taken off; one the member no longer reads shows no name.
import { useRef, useState } from 'react'
import { Buildings, CaretDown, Check, EyeSlash, Star, X } from '@phosphor-icons/react'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import type { FilePlaces } from '../hooks/useFilePlaces'

const ALL = 'すべて'
const ROW = 'flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left text-small hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring'
const SMALL_BUTTON = 'shrink-0 rounded-small p-1 text-text-subtle hover:bg-surface-sunken hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring'

export function FilePlacesPicker({ places }: { places: FilePlaces }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement | null>(null)
  useEventListener(() => document, 'mousedown', (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }, { enabled: open })
  const chosenRow = places.rows.find(r => r.path === places.chosen)
  const label = chosenRow && chosenRow.kind !== 'unreadable' ? chosenRow.name : ALL
  const choose = (path: string | null) => { places.choose(path); setOpen(false) }
  return (
    <div ref={el => { box.current = el; if (el) places.check() }} data-file-places className="relative flex-shrink-0 border-b border-[color:var(--color-border)] px-2 py-1.5"
      onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }}>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={`よく使う場所: ${label}`}
        onClick={() => { places.check(); setOpen(o => !o) }}
        className="flex h-control-sm w-full min-w-0 items-center gap-1.5 rounded-control border border-border-control bg-bg px-2 text-small text-text hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
        <span className="shrink-0 text-text-muted">よく使う場所</span>
        <span data-file-place-current className="min-w-0 flex-1 truncate text-left font-strong">{label}</span>
        <CaretDown size={12} className="shrink-0 text-text-subtle" aria-hidden />
      </button>
      {open && (
        <div role="listbox" aria-label="よく使う場所" className="absolute left-2 right-2 top-full z-menu mt-1 max-h-72 overflow-y-auto rounded-control border border-[color:var(--color-border)] bg-surface-raised py-1 shadow-pop">
          <button type="button" role="option" aria-selected={places.chosen === null} data-file-place="" className={ROW} onClick={() => choose(null)}>
            <span className="w-4 shrink-0">{places.chosen === null && <Check size={14} aria-hidden />}</span>
            <span className="min-w-0 flex-1 truncate font-strong">{ALL}</span>
          </button>
          {places.rows.map(row => row.kind === 'unreadable' ? (
            <div key={row.path} data-file-place-unreadable className="flex items-center gap-2 px-3 py-1.5 text-small text-text-muted">
              <span className="w-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">見られなくなった場所</span>
              <button type="button" className={SMALL_BUTTON} aria-label="外す" title="外す" onClick={() => places.drop(row)}><X size={12} /></button>
            </div>
          ) : (
            <div key={row.path} className="flex items-center">
              <button type="button" role="option" aria-selected={places.chosen === row.path} data-file-place={row.path} disabled={row.missing}
                className={`${ROW} ${row.missing ? 'cursor-default text-text-muted hover:bg-transparent' : ''}`} onClick={() => choose(row.path)}>
                <span className="w-4 shrink-0">{places.chosen === row.path && <Check size={14} aria-hidden />}</span>
                {row.kind === 'company'
                  ? <Buildings size={14} className="shrink-0 text-text-subtle" aria-label="会社が用意した場所" />
                  : <Star size={14} weight="fill" className="shrink-0 text-text-subtle" aria-label="お気に入り" />}
                <span className="min-w-0 flex-1 truncate" title={row.path}>{row.name}</span>
                {row.missing && <span data-file-place-missing className="shrink-0 text-caption text-warning-text">見つかりません</span>}
              </button>
              <button type="button" className={`${SMALL_BUTTON} mr-2`} aria-label={row.kind === 'company' ? `${row.name}を隠す` : `${row.name}を外す`}
                title={row.kind === 'company' ? '自分の画面で隠す' : '外す'} onClick={() => places.drop(row)}>
                {row.kind === 'company' ? <EyeSlash size={12} /> : <X size={12} />}
              </button>
            </div>
          ))}
          {places.rows.length === 0 && <p className="px-3 py-1.5 text-small text-text-muted">フォルダを右クリックして「よく使う場所に足す」で足せます。</p>}
          {places.hiddenCount > 0 && (
            <button type="button" className={`${ROW} text-text-muted`} onClick={() => places.unhide()}>
              <span className="w-4 shrink-0" />隠した場所を戻す（{places.hiddenCount}）
            </button>
          )}
        </div>
      )}
    </div>
  )
}
