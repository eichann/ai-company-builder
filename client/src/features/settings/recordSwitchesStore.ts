// 「使う記録」 held once in the window per account × company (design 「左レールと記録のオンオフ」 §4): the settings' section
// changes it, the screen (AppShell) reads `show` from it to leave out what the member turned off. Read when first asked
// for; a change keeps what the server answered. Nothing is kept on this PC, and nothing outlives the account: a sign-out
// or another account forgets everything (`forget`), so one member's choices never show on another's screen.
// A failed read is not the answer: it is read again when asked again (`retry`: the settings opened, the company shown
// again) and when the PC is back on line (`retryFailed`); meanwhile nothing is hidden. Reads asked together are one, and
// an answer to a read (or change) begun before the latest change is older than it and dropped (Codex review of #1191).
import type { MyRecordSwitches, RecordSwitch, RecordSwitchesResult, RecordSwitchValue } from '../../../shared/record-switches'
import { useAuthStore } from '../../stores/authStore'
import { getRecordSwitches, setRecordSwitch, type RecordSwitchPort } from './api'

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
const keyOf = (accountId: string, companyId: string) => `${accountId}\u0000${companyId}`

/** `port`: the API's two calls; absent = the window's (through api.ts). */
export function createRecordSwitchesStore(port?: RecordSwitchPort) {
  let views = new Map<string, RecordSwitchesView>()
  /** Bumped by `forget`: an answer to a read asked before it is dropped. */
  let era = 0
  /** The read under way per key: asked again meanwhile, it is the same read. */
  const reading = new Set<string>()
  /** Changes sent per key: a read (or change) answered after a later change began is older than that change, and dropped. */
  const changes = new Map<string, number>()
  const changesOf = (key: string) => changes.get(key) ?? 0
  const listeners = new Set<() => void>()
  const tell = () => { for (const l of listeners) l() }
  const put = (key: string, view: RecordSwitchesView) => { views.set(key, view); tell() }

  function fromResult(before: RecordSwitchesView, r: RecordSwitchesResult | undefined): RecordSwitchesView {
    // No answer at all (an app without the channel): as a failure, which hides nothing.
    if (!r) return { ...before, status: before.switches ? before.status : 'failed', busy: null }
    if (r.success) return { switches: r.switches, status: 'ready', error: null, busy: null }
    if (r.unsupported) return { switches: null, status: 'unsupported', error: null, busy: null }
    return { ...before, status: before.switches ? before.status : 'failed', error: r.error, busy: null }
  }

  async function load(key: string, companyId: string) {
    if (reading.has(key)) return
    reading.add(key)
    const asked = era
    const changed = changesOf(key)
    let r: RecordSwitchesResult | undefined
    try { r = await getRecordSwitches(companyId, port) } catch { r = { success: false, offline: true, code: null, error: '表示できませんでした。' } }
    if (asked !== era) return
    reading.delete(key)
    if (changed === changesOf(key)) put(key, fromResult(views.get(key) ?? LOADING, r))
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** The view for this account and company; the first ask starts the read. */
    view(accountId: string, companyId: string): RecordSwitchesView {
      const key = keyOf(accountId, companyId)
      const known = views.get(key)
      if (known) return known
      views.set(key, LOADING)
      void load(key, companyId)
      return LOADING
    },
    /** Asked again (the settings opened, the company shown again): a failed read is read again. */
    retry(accountId: string, companyId: string) {
      const key = keyOf(accountId, companyId)
      if (views.get(key)?.status === 'failed') void load(key, companyId)
    },
    /** Back on line: every failed read is read again. */
    retryFailed() {
      for (const [key, v] of views) if (v.status === 'failed') void load(key, key.slice(key.indexOf('\u0000') + 1))
    },
    /** Signed out, or another account: nothing of what was read stays. */
    forget() {
      era++
      views = new Map()
      reading.clear()
      changes.clear()
      tell()
    },
    async change(accountId: string, companyId: string, which: RecordSwitch, value: RecordSwitchValue) {
      const key = keyOf(accountId, companyId)
      const before = views.get(key) ?? LOADING
      const asked = era
      const mine = changesOf(key) + 1
      changes.set(key, mine)
      put(key, { ...before, busy: which, error: null })
      let r: RecordSwitchesResult | undefined
      try { r = await setRecordSwitch(companyId, which, value, port) } catch { r = { success: false, offline: true, code: null, error: 'うまくいきませんでした。少し待ってから、もう一度選んでください' } }
      if (asked === era && mine === changesOf(key)) put(key, fromResult(before, r))
    },
  }
}

export type RecordSwitchesStore = ReturnType<typeof createRecordSwitchesStore>

let shared: RecordSwitchesStore | null = null
/**
 * The window's one store (made on first use, so a preview's stand-in API is in place by then). It forgets everything when
 * the signed-in account changes or signs out, and reads again what failed when the PC is back on line.
 */
export function recordSwitchesStore(): RecordSwitchesStore {
  if (shared) return shared
  const store = createRecordSwitchesStore()
  shared = store
  useAuthStore.subscribe((now, before) => { if (now.user?.id !== before.user?.id) store.forget() })
  if (typeof window !== 'undefined') window.addEventListener('online', () => store.retryFailed())
  return store
}
