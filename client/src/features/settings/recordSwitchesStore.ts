// 「画面に出す物」 held once in the window per account × company (design 「左レールと記録のオンオフ」 §4): the settings' section
// changes it, the screen (AppShell) reads `show` from it to leave out what the member turned off. Kept the one way such a
// copy is kept (`stores/accountCompanyReads.ts`): nothing on this PC, nothing outliving the account, read again when the
// company's records signal comes (a change of 「画面に出す物」 sends it) and when the window comes back to the front, and an
// answer to a read begun before the latest change is older than it and dropped (Codex review of #1191).
// A failed read is not the answer: it is read again when asked again (`retry`: the settings opened, the company shown
// again) and when the PC is back on line (`retryFailed`); meanwhile nothing is hidden.
import type { MyRecordSwitches, RecordSwitch, RecordSwitchesResult, RecordSwitchValue } from '../../../shared/record-switches'
import { createAccountCompanyReads, windowAccountCompanyReads, type AccountCompanyReadsInput } from '../../stores/accountCompanyReads'
import { getRecordSwitches, onRecordSwitchesMayChange, setRecordSwitch, type RecordSwitchPort } from './api'

export interface RecordSwitchesView {
  /** The server's answer; null while not read, after a failure, or on an older server (then everything is shown). */
  switches: MyRecordSwitches | null
  status: 'loading' | 'ready' | 'unsupported' | 'failed'
  /** The server's words for the last failure (read or change). */
  error: string | null
  /** The switch being changed now. */
  busy: RecordSwitch | null
}

const LOADING: RecordSwitchesView = { switches: null, status: 'loading', error: null, busy: null }
const READ_FAILED: RecordSwitchesResult = { success: false, offline: true, code: null, error: '表示できませんでした。' }

function fromResult(before: RecordSwitchesView, r: RecordSwitchesResult | undefined): RecordSwitchesView {
  // No answer at all (an app without the channel): as a failure, which hides nothing.
  if (!r) return { ...before, status: before.switches ? before.status : 'failed', busy: null }
  if (r.success) return { switches: r.switches, status: 'ready', error: null, busy: null }
  if (r.unsupported) return { switches: null, status: 'unsupported', error: null, busy: null }
  return { ...before, status: before.switches ? before.status : 'failed', error: r.error, busy: null }
}

function input(port?: RecordSwitchPort): AccountCompanyReadsInput<RecordSwitchesResult | undefined, RecordSwitchesView> {
  return { read: companyId => getRecordSwitches(companyId, port), apply: (before, r) => fromResult(before ?? LOADING, r), failed: READ_FAILED }
}

const failed = (v: RecordSwitchesView) => v.status === 'failed'

function wrap(held: ReturnType<typeof createAccountCompanyReads<RecordSwitchesResult | undefined, RecordSwitchesView>>, port?: RecordSwitchPort) {
  return {
    subscribe: held.subscribe,
    /** The view for this account and company (`loading` until read). Only looks: safe while drawing. */
    view: (accountId: string, companyId: string): RecordSwitchesView => held.get(accountId, companyId) ?? LOADING,
    /** Asked for (the settings opened, the company shown): the first read, or a failed one again. */
    retry(accountId: string, companyId: string) {
      held.ensure(accountId, companyId)
      held.reload({ accountId, companyId, only: failed })
    },
    /** Back on line: every failed read is read again. */
    retryFailed: () => held.reload({ only: failed }),
    /** The window back to the front (everything held), or the company's records signal (its own): read again. */
    reload: (companyId?: string) => held.reload({ queue: true, ...(companyId ? { companyId } : {}) }),
    forget: held.forget,
    async change(accountId: string, companyId: string, which: RecordSwitch, value: RecordSwitchValue) {
      const before = held.get(accountId, companyId) ?? LOADING
      const finish = held.begin(accountId, companyId)
      held.put(accountId, companyId, { ...before, busy: which, error: null })
      let r: RecordSwitchesResult | undefined
      try { r = await setRecordSwitch(companyId, which, value, port) } catch { r = { success: false, offline: true, code: null, error: 'うまくいきませんでした。少し待ってから、もう一度選んでください' } }
      finish(() => fromResult(before, r))
    },
  }
}

/** `port`: the API's two calls; absent = the window's (through api.ts). */
export function createRecordSwitchesStore(port?: RecordSwitchPort) {
  return wrap(createAccountCompanyReads(input(port)), port)
}

export type RecordSwitchesStore = ReturnType<typeof createRecordSwitchesStore>

let shared: RecordSwitchesStore | null = null
/** The window's one store (made on first use, so a preview's stand-in API is in place by then). */
export function recordSwitchesStore(): RecordSwitchesStore {
  if (shared) return shared
  const store = wrap(windowAccountCompanyReads(input()))
  shared = store
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => store.retryFailed())
    onRecordSwitchesMayChange(companyId => store.reload(companyId))
  }
  return store
}
