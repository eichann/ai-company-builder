// A 案件・プロジェクト's own buttons beside its title (owner FB #30): the main one (［終える］, or
// ［もう一度始める］ once it is finished) and the rest in 「…」 (［やめる］ …; なんのため・責任者・期限 are corrected in
// their tiles, BundleBody), each from its type and only where the member's place allows it
// (`bundleActionsOf`, decided in main). The server decides every press.
import { lazy, Suspense, useState } from 'react'
import { CheckCircle } from '@phosphor-icons/react'
import { BUNDLE_ENDS_HINT, bundleCannotAskHint, bundleMenuActions, type BundleAction, type BundleActions as Actions } from '../../../../shared/record-details'
import { MoreMenu } from '../../../shared/ui/MoreMenu'
import { MAIN_BUTTON } from '../../../shared/ui/RecordPage'

// Read when an action that asks something is pressed (the window is not part of what the app loads at start).
const BundleActionDialog = lazy(() => import('./BundleActionDialog').then(m => ({ default: m.BundleActionDialog })))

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
    {open && <Suspense fallback={null}><BundleActionDialog action={open} people={actions.people} busy={busy} onClose={() => setOpen(null)} onAct={onAct} /></Suspense>}
  </>
}
