import { useState } from 'react'
import { Button } from './primitives'
import { BROWSER_WORDS, type BrowserActionResult } from '../../../shared/browser-operation'

/** ［サイトの窓を開く］ on a card about what the site's window shows (`open`: the feature's own access); says why when it did not open. */
export function OpenSiteWindow({ open }: { open: () => Promise<BrowserActionResult> }) {
  const [refused, setRefused] = useState<string | null>(null)
  return <>
    <Button size="sm" onClick={() => { void open().then(r => setRefused(r.ok ? null : r.message), () => setRefused(BROWSER_WORDS.showFailed)) }}>{BROWSER_WORDS.showWindow}</Button>
    {refused && <span role="status" className="self-center text-small text-text-muted">{refused}</span>}
  </>
}
