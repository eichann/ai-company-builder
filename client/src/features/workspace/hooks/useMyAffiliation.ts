import { useCallback, useSyncExternalStore } from 'react'
import { AFFILIATION_LOADING, readAffiliation, type AffiliationRead } from '../affiliation'
import { affiliationReads } from '../api'

// 所属 per company while the app runs: read once, and again when the window comes back to the front after a read that
// failed (offline then) — a known answer stays until the next start.
const reads = new Map<string, AffiliationRead>()
const asked = new Set<string>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(fn => fn())

function ask(companyId: string) {
  asked.add(companyId)
  void readAffiliation(companyId, affiliationReads())
    .catch((): AffiliationRead => ({ affiliation: { state: 'unreadable' }, answer: null }))
    .then(read => { reads.set(companyId, read); notify() })
}

if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    for (const [companyId, read] of reads) if (read.affiliation.state === 'unreadable') ask(companyId)
  })
}

/**
 * The member's 所属 in this company (tasks.md "Each member's affiliation"): `loading` until main answers, `unreadable`
 * when neither the server's answer nor the older way could be read — never 全社 — and `known` otherwise.
 */
export function useMyAffiliation(companyId: string | undefined): AffiliationRead {
  const subscribe = useCallback((listener: () => void) => {
    listeners.add(listener)
    if (companyId && !asked.has(companyId)) ask(companyId)
    return () => { listeners.delete(listener) }
  }, [companyId])
  return useSyncExternalStore(subscribe, () => (companyId ? reads.get(companyId) ?? AFFILIATION_LOADING : AFFILIATION_LOADING))
}
