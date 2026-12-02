// The member's Google relay view for the chat's 「Google の許可が要ります」 card (B3). Read once when the card appears, from a
// callback ref (renderer-structure.md "Effects").
import { useCallback, useRef, useState } from 'react'
import type { MyGoogleRelay } from '../../../../shared/google'
import { getMyGoogleRelay } from '../api'

/** `relay`: `undefined` while reading; `null` when the server could not be asked (offline, an older server). */
export function useMyGoogleRelay(companyId: string | undefined) {
  const [relay, setRelay] = useState<MyGoogleRelay | null | undefined>(undefined)
  const readFor = useRef<string | null>(null)
  const loadRef = useCallback((el: HTMLElement | null) => {
    const key = companyId ?? ''
    if (!el || readFor.current === key) return
    readFor.current = key
    if (!companyId) { setRelay(null); return }
    void Promise.resolve()
      .then(() => getMyGoogleRelay(companyId))
      .then(r => { if (readFor.current === key) setRelay(r?.success ? r.data : null) })
      .catch(() => { if (readFor.current === key) setRelay(null) })
  }, [companyId])
  return { loadRef, relay }
}
