// A 案件・プロジェクト's own buttons beside its title (owner FB #30): the main one (［終える］, or
// ［もう一度始める］ once it is finished) and the rest in 「…」 (［やめる］ …; なんのため・責任者・期限 are corrected in
// their tiles, BundleBody), each from its type and only where the member's place allows it
// (`bundleActionsOf`, decided in main). The server decides every press.
import { useState } from 'react'
import { CheckCircle } from '@phosphor-icons/react'
import { BUNDLE_ENDS_HINT, bundleArgShown, bundleArgsToSend, bundleCannotAskHint, bundleMenuActions, type BundleAction, type BundleActionArg, type BundleActions as Actions } from '../../../../shared/record-details'
import { MoreMenu } from '../../../shared/ui/MoreMenu'
import { MAIN_BUTTON } from '../../../shared/ui/RecordPage'
import { Dialog, DialogFooter, DialogTitle } from '../../../shared/ui/Dialog'
import { Button } from '../../../shared/ui/primitives'

const FIELD = 'w-full rounded-small border border-gray-300 bg-transparent px-2 py-1 text-small dark:border-zinc-600'

const YES_NO = [{ value: 'true', label: 'はい' }, { value: 'false', label: 'いいえ' }]
const INPUT_TYPE: Partial<Record<BundleActionArg['kind'], string>> = { date: 'date', datetime: 'datetime-local', number: 'number' }

export interface BundleActInput { note?: string; args?: Record<string, string | number | boolean> }

interface Props {
  actions: Actions
  busy: boolean
  /** Runs one action at the card's version; null = done, else the refusal in words. */
  onAct: (action: BundleAction, input: BundleActInput) => Promise<string | null>
  /** More entries of 「…」 that are not the type's actions (「非公開にする」), after them. */
  extra?: Array<{ label: string; hint?: string; onClick: () => void }>
}

export function BundleActions({ actions, busy, onAct, extra = [] }: Props) {
  const [open, setOpen] = useState<BundleAction | null>(null)
  const [error, setError] = useState<string | null>(null)
  const press = async (a: BundleAction) => {
    if (busy) return
    setError(null)
    // A window when there is something to fill in or a reason to offer; else one press.
    if (a.args.length > 0 || a.noteRequired || a.noteOffered) setOpen(a)
    else setError(await onAct(a, {}))
  }
  const { main } = actions
  // なんのため・責任者・期限 are corrected in their tiles (BundleBody), not from here.
  const more = bundleMenuActions(actions)
  return <>
    {main && <button type="button" disabled={busy} onClick={() => void press(main)} className={MAIN_BUTTON}>{main.ends && <CheckCircle size={13} weight="fill" />}{main.title}</button>}
    <MoreMenu compact items={[...more.map(a => ({ label: a.title, ...(a.cannotAsk ? { hint: bundleCannotAskHint(a.cannotAsk), disabled: true } : a.ends ? { hint: BUNDLE_ENDS_HINT } : {}), onClick: () => { void press(a) } })), ...extra]} />
    {error && <p role="alert" className="basis-full text-small text-red-600 dark:text-red-400">{error}</p>}
    {open && <BundleActionDialog action={open} people={actions.people} busy={busy} onClose={() => setOpen(null)} onAct={onAct} />}
  </>
}

/** What an action asks for: its values (prefilled with what the record holds now) and a reason where the type offers one. */
function BundleActionDialog({ action, people, busy, onClose, onAct }: { action: BundleAction; people: Actions['people']; busy: boolean; onClose: () => void; onAct: Props['onAct'] }) {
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
