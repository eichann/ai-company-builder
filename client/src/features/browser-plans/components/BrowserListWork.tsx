import { useState } from 'react'
import type { ListEdits } from '../../../../shared/browser-list'
import type { BrowserListAction } from '../../../../shared/browser-list-card'
import { BROWSER_INSPECTION_CARD_WORDS } from '../../../../shared/browser-inspection'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import type { BrowserListOutbound, BrowserListReads } from '../api'
import { useAppStore } from '../../../stores/appStore'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { useBrowserList } from '../hooks/useBrowserList'
import { BrowserListCard } from './BrowserListCard'

/** A list's card in the consultation and in 受け箱: main holds the list and decides; here its view, and the member's acts. */
export function BrowserListWork({ companyId, cardId, port }: { companyId: string; cardId: string; port?: BrowserListReads & BrowserListOutbound }) {
  const { view, message, act } = useBrowserList(companyId, cardId, port)
  const canOpenFile = useCommandAvailable('file.open')
  const rootPath = useAppStore(state => state.currentCompany?.rootPath)
  const [pending, setPending] = useState<ListEdits | null>(null)
  const [signingIn, setSigningIn] = useState(false)
  const [cameBack, setCameBack] = useState(false)
  const [acting, setActing] = useState(false)
  const run = (action: BrowserListAction) => { setActing(true); return act(action).finally(() => setActing(false)) }
  // Back from the site's window: the row it stopped at goes on by itself (still signed out, it stops there again).
  // Where the app cannot tell whose account it is now, the member says so by the card's press instead.
  useEventListener(window, 'focus', () => {
    if (!signingIn) return
    setSigningIn(false)
    if (view?.accountUnchecked) setCameBack(true)
    else if (view?.stop?.kind === 'login') void run({ do: 'go-on' })
  })
  if (!view) {
    return (
      <section role="group" aria-label="一覧のカード" className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
        <p className="text-body text-text-muted">{message ?? BROWSER_INSPECTION_CARD_WORDS.loading}</p>
      </section>
    )
  }
  const { edits: kept, message: said, first, ...rest } = view
  // What was typed shows at once; the press is held until main has it.
  const edits = pending ?? kept
  const file = view.file?.path
  return (
    <BrowserListCard {...rest} first={first} edits={edits} message={message ?? said} busy={view.busy || acting}
      onEdits={(next) => { setPending(next); void run({ do: 'edit', edits: next }).finally(() => setPending(null)) }}
      onFirst={() => { if (first) void run({ do: 'first', row: first.row, pressed: true }) }}
      onSkip={() => { if (first) void run({ do: 'skip', row: first.row }) }}
      onTakeBefore={() => { void run({ do: 'take-before' }) }}
      onPress={() => { void run({ do: 'press', edits }) }}
      onCancel={() => { void run({ do: 'cancel' }) }}
      onPause={() => { void run({ do: 'pause' }) }}
      onAnswer={(row, was) => { void run({ do: 'answer', row, was }) }}
      onOpenSite={() => { setSigningIn(view.stop?.kind === 'login'); void run({ do: 'open-site' }) }}
      {...(file && rootPath && canOpenFile ? { onOpenFile: () => { void runCommand('file.open', { path: `${rootPath}/${file}` }) } } : {})}
      cameBack={cameBack}
      onGoOn={() => { setCameBack(false); void run({ do: 'go-on', ...(view.accountUnchecked ? { sameAccount: true as const } : {}) }) }}
    />
  )
}
