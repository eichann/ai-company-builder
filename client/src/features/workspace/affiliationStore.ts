// 所属 held once in the window per account × company (tasks.md "Each member's affiliation"), the one copy every screen
// reads — the screen's places (`useAffiliationPlaces`) and 今日のフォルダ (`useTodayFolder`) alike. Nothing outlives the
// account: a sign-out or another account forgets everything (`forget`), and an answer to a read begun before that is
// dropped, so one person's 所属 never places another's requests or 案件 (Codex review). A read that could not be read is
// read again when asked again (`retryUnreadable`: the window back to the front); a known one stays until then.
import { useAuthStore } from '../../stores/authStore'
import { AFFILIATION_LOADING, readAffiliation, type AffiliationRead } from './affiliation'
import { affiliationReads } from './api'

type Reads = Parameters<typeof readAffiliation>[1]
const UNREADABLE: AffiliationRead = { affiliation: { state: 'unreadable' }, answer: null }
const keyOf = (accountId: string, companyId: string) => `${accountId}\u0000${companyId}`

/** `reads`: the two calls; absent = the window's (through api.ts), taken when first needed. */
export function createAffiliationStore(reads?: Reads) {
  let held = new Map<string, AffiliationRead>()
  /** Bumped by `forget`: an answer to a read asked before it is dropped. */
  let era = 0
  const reading = new Set<string>()
  const listeners = new Set<() => void>()
  const tell = () => { for (const l of listeners) l() }

  function load(key: string, companyId: string) {
    if (reading.has(key)) return
    reading.add(key)
    const asked = era
    void readAffiliation(companyId, reads ?? affiliationReads())
      .catch(() => UNREADABLE)
      .then(read => {
        if (asked !== era) return
        reading.delete(key)
        held.set(key, read)
        tell()
      })
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** 所属 of this account in this company; the first ask starts the read (`loading` meanwhile). */
    read(accountId: string, companyId: string): AffiliationRead {
      const key = keyOf(accountId, companyId)
      const known = held.get(key)
      if (known) return known
      load(key, companyId)
      return AFFILIATION_LOADING
    },
    /** Asked again (the window back to the front): every read that failed is read again. */
    retryUnreadable() {
      for (const [key, read] of held) if (read.affiliation.state === 'unreadable') load(key, key.slice(key.indexOf('\u0000') + 1))
    },
    /** Signed out, or another account: nothing of what was read stays. */
    forget() {
      era++
      held = new Map()
      reading.clear()
      tell()
    },
  }
}

export type AffiliationStore = ReturnType<typeof createAffiliationStore>

let shared: AffiliationStore | null = null
/** The window's one store (made on first use, so a preview's stand-in API is in place by then). */
export function affiliationStore(): AffiliationStore {
  if (shared) return shared
  const store = createAffiliationStore()
  shared = store
  useAuthStore.subscribe((now, before) => { if (now.user?.id !== before.user?.id) store.forget() })
  if (typeof window !== 'undefined') window.addEventListener('focus', () => store.retryUnreadable())
  return store
}
