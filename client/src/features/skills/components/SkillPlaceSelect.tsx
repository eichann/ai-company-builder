import type { SkillPlace } from '../model'

interface Props {
  places: readonly SkillPlace[]
  /** The folder chosen; null = none yet (the member belongs nowhere, or 所属 was not read). */
  value: string | null
  onChange: (folder: string) => void
  /** The sentence above it (「作る部署」, 「コピー先の部署」). */
  label: string
  /** 所属 still being read: nothing to choose yet, and nothing is said to be missing. */
  waiting?: boolean
}

/**
 * Which department a new or copied Skill goes into, chosen in the dialog (the department tab chose it before; design memo
 * 2026-12-11 §3). Nothing chosen offers 「選んでください」 and the dialog waits.
 */
export function SkillPlaceSelect({ places, value, onChange, label, waiting }: Props) {
  if (waiting) return <p role="status" className="text-small text-text-muted">所属を確かめています…</p>
  if (places.length === 0) {
    return <p role="alert" className="text-small text-text-muted">Skill を置ける部署がこの PC にありません。</p>
  }
  return (
    <label className="block">
      <span className="block text-body font-medium text-text mb-1">{label}</span>
      <select aria-label={label} value={value ?? ''} onChange={e => { if (e.target.value) onChange(e.target.value) }}
        className="w-full px-3 py-2 rounded-control bg-[var(--color-surface)] border border-border-control text-body text-text focus:outline-none focus:ring-2 focus:ring-focus-ring">
        {value === null && <option value="">選んでください</option>}
        {places.map(p => <option key={p.folder} value={p.folder}>{p.name}</option>)}
      </select>
    </label>
  )
}
