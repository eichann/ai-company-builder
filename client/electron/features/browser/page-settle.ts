// After the operator's action, the window's page settles before the next look (agent-browser.md "The operator's window
// tools"): a moment for a navigation the action may start, then until the page stops loading, at most `settleMs`. The
// window may be closed meanwhile (the member closes it, the app quits): the page is then never asked again — an
// Electron page asked after it was destroyed throws ("Object has been destroyed", the macOS CI on main 2026-12-23) — and
// the action ends as failed. Kept apart from the window shell so it runs under plain Node with a stand-in page.

/** What settling asks of the window's page (Electron's `webContents`). */
export interface SettlingPage {
  isDestroyed(): boolean
  isLoading(): boolean
  once(event: 'did-start-loading', listener: () => void): unknown
  removeListener(event: 'did-start-loading', listener: () => void): unknown
}

/**
 * Waits for `page` to settle after an action (`mayNavigate`: a press or back, which may start a navigation a little later).
 * False when the page was destroyed meanwhile; never throws for it.
 */
export async function settlePage(page: SettlingPage, signal: AbortSignal, mayNavigate: boolean, opts: {
  pause: (ms: number, signal: AbortSignal) => Promise<void>
  settleMs: number
  now?: () => number
}): Promise<boolean> {
  const now = opts.now ?? Date.now
  if (page.isDestroyed()) return false
  // A press may start a navigation a little later: give it up to a second to start before reading "done".
  let started = false
  const onStart = () => { started = true }
  page.once('did-start-loading', onStart)
  try {
    await opts.pause(300, signal)
    for (let i = 0; mayNavigate && i < 7 && !started && !signal.aborted && !page.isDestroyed() && !page.isLoading(); i++) await opts.pause(100, signal)
  } finally {
    if (!page.isDestroyed()) page.removeListener('did-start-loading', onStart)
  }
  const until = now() + opts.settleMs
  while (!signal.aborted && !page.isDestroyed() && page.isLoading() && now() < until) await opts.pause(100, signal)
  return !page.isDestroyed()
}
