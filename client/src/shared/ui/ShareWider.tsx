// ACB foundation, used by the task card (tasks) and the record card (records: 案件・プロジェクト, 決めたこと…): the 「あなただけ」
// badge of an owner-only record is where the member shows it to more people (records.md "Owner-only records"). A
// 案件・プロジェクト or a 決めたこと also has it as a plain button beside the title (`as="button"`, usability memo 70: the badge
// alone was not seen as something to press) — the same chooser, the same choice of the linked ones.
import { useState } from 'react'
import { CaretDown, LockSimple, UsersThree } from '@phosphor-icons/react'
import { ONLY_YOU } from '../../../shared/thing-words'
import { shareWords, type ShareFolder, type ShareTarget } from '../../../shared/share-wider'
import { useDismiss } from '../hooks/useDismiss'
import { Button } from './primitives'
import { SeenBy } from './ThingIcon'

/** The select's value for 全社: no department folder can hold `:` (`shared/core/names.ts`). */
const COMPANY = ':company'
/** The chooser's width (`w-80`). */
const CHOOSER_WIDTH_PX = 320

interface Props {
  /** The departments the member can write to (the screen decides; the server checks again). */
  folders: readonly ShareFolder[]
  /** 全社 is offered (the screen leaves it out where the server would refuse it: a やること of a まとまり). */
  company: boolean
  /** Its type may say who sees it, of those in the department (a plugin's record): the words say so. */
  byType?: boolean
  /** Its other owner-only records it links (a まとまり's やること, 決めたことの案): offered, never chosen for the member. */
  linked?: number
  busy: boolean
  /** null = shown; else the reason in words. `alsoLinked`: the member chose the linked ones too. */
  onShare: (target: ShareTarget, alsoLinked: boolean) => Promise<string | null>
  /** What opens the chooser: the 「あなただけ ▾」 badge (default), or a ［部署・全社に出す］ button beside the title. */
  as?: 'badge' | 'button'
}

/**
 * 「あなただけ ▾」: pressed, a small chooser opens right under the badge — the departments and, where allowed, 全社 —
 * that names where it goes, says it cannot be made 「あなただけ」 again, and offers the linked owner-only records as a
 * choice that starts off. Nothing is shown to anyone until ［この部署に出す］ / ［全社に出す］.
 */
export function ShareWider({ folders, company, byType = false, linked = 0, busy, onShare, as = 'badge' }: Props) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [alsoLinked, setAlsoLinked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [box, setBox] = useState<HTMLSpanElement | null>(null)
  // The chooser hangs from the trigger's right edge, or from its left when that would cross the card's left edge (a
  // narrow card puts the button at the left under the title; Codex review of memo 70).
  const [fromLeft, setFromLeft] = useState(false)
  useDismiss(box, open, () => { if (!saving) setOpen(false) })
  // Nowhere to offer (no department to write to, a やること of a まとまり): the plain badge, as before.
  if (folders.length === 0 && !company) return as === 'button' ? null : <SeenBy who={ONLY_YOU} />
  const label = company ? '部署・全社に出す' : '部署に出す'
  const start = () => {
    // One department and no 全社: it is already chosen (the confirmation still names it).
    setValue(folders.length === 1 && !company ? folders[0].folder : '')
    setAlsoLinked(false)
    setError(null)
    if (box) {
      const edge = box.closest('article')?.getBoundingClientRect().left ?? 0
      setFromLeft(box.getBoundingClientRect().right - CHOOSER_WIDTH_PX < edge)
    }
    setOpen(o => !o)
  }
  const chosen = folders.find(f => f.folder === value)
  const target: ShareTarget | null = value === COMPANY && company ? { company: true } : chosen ? { folder: chosen.folder, name: chosen.name } : null
  const submit = async () => {
    if (!target || saving) return
    setSaving(true)
    setError(null)
    try {
      const failure = await onShare(target, linked > 0 && alsoLinked)
      if (failure) setError(failure)
      else setOpen(false)
    } finally { setSaving(false) }
  }
  const disabled = busy || saving
  return (
    // Focus leaving it closes it too (from the keyboard no press outside happens; the card has two triggers).
    <span ref={setBox} className="relative inline-block" onBlur={e => { if (!saving && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false) }}>
      {as === 'button' ? (
        <Button size="sm" variant="secondary" disabled={busy} aria-haspopup="dialog" aria-expanded={open} onClick={start}>
          <UsersThree size={14} aria-hidden />{label}
        </Button>
      ) : (
        <button type="button" disabled={busy} aria-haspopup="dialog" aria-expanded={open} aria-label={`${ONLY_YOU}（${label}）`} title={`見られる人：${ONLY_YOU}（押すと${label}）`} onClick={start}
          data-seen className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-full bg-private-bg px-2 py-0.5 text-caption font-normal text-private-text hover:bg-private-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-disabled">
          <LockSimple size={11} weight="fill" />{ONLY_YOU}<CaretDown size={10} aria-hidden />
        </button>
      )}
      {open && (
        <span role="dialog" aria-label={label} className={`absolute ${fromLeft ? 'left-0' : 'right-0'} top-full z-menu mt-1 block w-80 space-y-2 rounded-control border border-border bg-surface-raised p-2.5 text-small font-normal text-text shadow-pop`}>
          <label className="flex flex-wrap items-center gap-2">
            <span>出す先</span>
            <select value={value} disabled={disabled} onChange={e => setValue(e.target.value)} className="rounded-small border border-border-control bg-bg px-1.5 py-0.5 text-text focus:border-focus-border focus:outline-none">
              <option value="">選んでください</option>
              {folders.map(f => <option key={f.folder} value={f.folder}>{f.name}</option>)}
              {company && <option value={COMPANY}>全社（会社のみんな）</option>}
            </select>
          </label>
          <span className="block text-text-muted">{shareWords(target, byType)}</span>
          {linked > 0 && (
            <label className="flex items-start gap-1.5">
              <input type="checkbox" checked={alsoLinked} disabled={disabled} onChange={e => setAlsoLinked(e.target.checked)} className="mt-0.5" />
              <span>つながっている{linked}件（{ONLY_YOU}のもの）も同じ人たちに見せる</span>
            </label>
          )}
          {error && <span role="alert" className="block text-danger-text">{error}</span>}
          <span className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => { setOpen(false); setError(null) }}>やめる</Button>
            <Button size="sm" variant="primary" disabled={disabled || target === null} onClick={() => void submit()}>{target && 'company' in target ? '全社に出す' : 'この部署に出す'}</Button>
          </span>
        </span>
      )}
    </span>
  )
}
