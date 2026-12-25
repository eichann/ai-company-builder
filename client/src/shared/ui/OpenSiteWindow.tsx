import { useState } from 'react'
import { Button } from './primitives'
import { BROWSER_WORDS, type BrowserActionResult } from '../../../shared/browser-operation'

/** `?window=chat` (main.tsx): main opens no site's window for it. */
const inOwnChatWindow = () => new URLSearchParams(window.location.search).get('window') === 'chat'

/** ［サイトの窓を開く］ on a card about what the site's window shows (`open`: the feature's own access); says why when it did not open. `label`: a shorter name where the card or row already says which site. */
export function OpenSiteWindow({ open, label = BROWSER_WORDS.showWindow, size = 'sm', variant }: { open: () => Promise<BrowserActionResult>; label?: string; size?: 'sm' | 'md'; variant?: 'primary' }) {
  const [refused, setRefused] = useState<string | null>(null)
  if (inOwnChatWindow()) return <span className="self-center text-small text-text-muted">{BROWSER_WORDS.showFromMain}</span>
  return <>
    <Button size={size} variant={variant} onClick={() => { void open().then(r => setRefused(r.ok ? null : r.message), () => setRefused(BROWSER_WORDS.showFailed)) }}>{label}</Button>
    {refused && <span role="status" className="self-center text-small text-text-muted">{refused}</span>}
  </>
}
