// The window of a 案件・プロジェクト's action that asks something (`BundleActions`), loaded when it is first pressed.
import { useState } from 'react'
import { BUNDLE_ENDS_HINT, bundleArgShown, bundleArgsToSend, type BundleAction, type BundleActionArg, type BundleActions as Actions } from '../../../../shared/record-details'
import { Dialog, DialogFooter, DialogTitle } from '../../../shared/ui/Dialog'
import { Button } from '../../../shared/ui/primitives'
import type { BundleActInput } from './BundleActions'

const FIELD = 'w-full rounded-small border border-gray-300 bg-transparent px-2 py-1 text-small dark:border-zinc-600'

const YES_NO = [{ value: 'true', label: 'はい' }, { value: 'false', label: 'いいえ' }]
const INPUT_TYPE: Partial<Record<BundleActionArg['kind'], string>> = { date: 'date', datetime: 'datetime-local', number: 'number' }

/** What an action asks for: its values (prefilled with what the record holds now) and a reason where the type offers one. */
export function BundleActionDialog({ action, people, busy, onClose, onAct }: { action: BundleAction; people: Actions['people']; busy: boolean; onClose: () => void; onAct: (action: BundleAction, input: BundleActInput) => Promise<string | null> }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(action.args.map(x => [x.name, bundleArgShown(x)])))
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const args = bundleArgsToSend(action, values)
  const ready = args !== null && !(action.noteRequired && !note.trim())
  const run = async () => {
    if (args === null) return
    const input: BundleActInput = {
      ...(action.args.length > 0 ? { args } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    }
    const failure = await onAct(action, input)
    if (failure) setError(failure)
    else onClose()
  }
  return (
    <Dialog onClose={onClose} label={action.title} size="sm" className="text-body">
        <DialogTitle>{action.title}</DialogTitle>
        <div className="mt-3 space-y-3">
          {action.ends && <p className="text-small text-gray-600 dark:text-zinc-300">{BUNDLE_ENDS_HINT}</p>}
          {action.args.map(x => (
            <label key={x.name} className="block space-y-1">
              <span className="text-small text-gray-600 dark:text-zinc-300">{x.label}{x.optional && '（入れなければ今のまま）'}</span>
              {x.kind === 'person' || x.kind === 'choice' || x.kind === 'boolean' ? (
                <select aria-label={x.label} value={values[x.name] ?? ''} onChange={e => setValues(v => ({ ...v, [x.name]: e.target.value }))} className={FIELD}>
                  <option value="">選んでください</option>
                  {(x.kind === 'person' ? people.map(p => ({ value: p.id, label: p.name })) : x.kind === 'choice' ? x.options ?? [] : YES_NO).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : (
                <input aria-label={x.label} type={INPUT_TYPE[x.kind] ?? 'text'} step={x.kind === 'number' ? 'any' : undefined} value={values[x.name] ?? ''} onChange={e => setValues(v => ({ ...v, [x.name]: e.target.value }))} className={FIELD} />
              )}
            </label>
          ))}
          {(action.noteRequired || action.noteOffered) && (
            <textarea aria-label="理由" value={note} onChange={e => setNote(e.target.value)} rows={2}
              placeholder={action.noteRequired ? '理由（経緯に残ります）' : '理由（なくてもかまいません。経緯に残ります）'} className={FIELD} />
          )}
          {error && <p role="alert" className="text-small text-red-600 dark:text-red-400">{error}</p>}
        </div>
        <DialogFooter>
          <Button onClick={onClose}>やめておく</Button>
          <Button variant="primary" disabled={busy || !ready} onClick={() => void run()}>{action.title}</Button>
        </DialogFooter>
    </Dialog>
  )
}
