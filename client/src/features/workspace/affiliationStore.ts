// 所属 held once in the window per account × company (tasks.md "Each member's affiliation"), the one copy every screen
// reads — the screen's places (`useAffiliationPlaces`) and 今日のフォルダ (`useTodayFolder`) alike. Kept the one way such a
// copy is kept (`stores/accountCompanyReads.ts`): nothing outlives the account (a sign-out or another account forgets it
// and drops an answer still on its way, so one person's 所属 never places another's requests or 案件; Codex review), and
// what is held is read again when the window comes back to the front (an admin may have moved the member meanwhile).
import { createAccountCompanyReads, windowAccountCompanyReads, type AccountCompanyReadsInput } from '../../stores/accountCompanyReads'
import { AFFILIATION_LOADING, readAffiliation, type AffiliationRead } from './affiliation'
import { affiliationReads } from './api'

type Reads = Parameters<typeof readAffiliation>[1]
const UNREADABLE: AffiliationRead = { affiliation: { state: 'unreadable' }, answer: null }

function input(reads?: Reads): AccountCompanyReadsInput<AffiliationRead, AffiliationRead> {
  // Main keeps the last 所属 while the server cannot be reached, and drops it when the server refuses (no longer a member):
  // the answer is taken as it comes.
  return { read: companyId => readAffiliation(companyId, reads ?? affiliationReads()), apply: (_, read) => read, failed: UNREADABLE }
}

/** `reads`: the two calls; absent = the window's (through api.ts), taken when first needed. */
export function createAffiliationStore(reads?: Reads) {
  return wrap(createAccountCompanyReads(input(reads)))
}

function wrap(held: ReturnType<typeof createAccountCompanyReads<AffiliationRead, AffiliationRead>>) {
  return {
    subscribe: held.subscribe,
    /** 所属 of this account in this company (`loading` until read). Only looks: safe while drawing. */
    read: (accountId: string, companyId: string): AffiliationRead => held.get(accountId, companyId) ?? AFFILIATION_LOADING,
    /** Starts the first read (from a subscription, never while drawing). */
    ensure: held.ensure,
    /** Asked again (the window back to the front): everything held is read again, kept until the new answer comes. */
    reload: () => held.reload({ fresh: true }),
    forget: held.forget,
  }
}

export type AffiliationStore = ReturnType<typeof createAffiliationStore>

let shared: AffiliationStore | null = null
/** The window's one store (made on first use, so a preview's stand-in API is in place by then). */
export function affiliationStore(): AffiliationStore {
  shared ??= wrap(windowAccountCompanyReads(input()))
  return shared
}
