import { useCallback, useSyncExternalStore } from 'react'
import { useAuthStore } from '../../../stores/authStore'
import { AFFILIATION_LOADING, type AffiliationRead } from '../affiliation'
import { affiliationStore } from '../affiliationStore'

/**
 * The signed-in member's 所属 in this company (tasks.md "Each member's affiliation"): `loading` until main answers,
 * `unreadable` when neither the server's answer nor the older way could be read — never 全社 — and `known` otherwise.
 * One read per window, account and company (`affiliationStore`), forgotten at a sign-out; the first read starts from the
 * subscription, never while drawing.
 */
export function useMyAffiliation(companyId: string | undefined): AffiliationRead {
  const accountId = useAuthStore(s => s.user?.id)
  const store = affiliationStore()
  const subscribe = useCallback((listener: () => void) => {
    const stop = store.subscribe(listener)
    if (accountId && companyId) store.ensure(accountId, companyId)
    return stop
  }, [store, accountId, companyId])
  return useSyncExternalStore(subscribe, () => (accountId && companyId ? store.read(accountId, companyId) : AFFILIATION_LOADING))
}
