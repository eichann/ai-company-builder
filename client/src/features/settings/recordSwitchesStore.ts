// 「使う記録」 held once in the window per company (design 「左レールと記録のオンオフ」 §4): the settings' section changes it,
// the screen (AppShell) reads `show` from it to leave out what the member turned off. Read when first asked for a
// company; a change keeps what the server answered. Nothing is kept on this PC.
import type { MyRecordSwitches, RecordSwitch, RecordSwitchesResult, RecordSwitchValue } from '../../../shared/record-switches'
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

/** `port`: the API's two calls; absent = the window's (through api.ts). */
export function createRecordSwitchesStore(port?: RecordSwitchPort) {
  const views = new Map<string, RecordSwitchesView>()
  const listeners = new Set<() => void>()
  const tell = () => { for (const l of listeners) l() }
  const put = (companyId: string, view: RecordSwitchesView) => { views.set(companyId, view); tell() }

  function fromResult(before: RecordSwitchesView, r: RecordSwitchesResult | undefined): RecordSwitchesView {
    // No answer at all (an app without the channel): as a failure, which hides nothing.
    if (!r) return { ...before, status: before.switches ? before.status : 'failed', busy: null }
    if (r.success) return { switches: r.switches, status: 'ready', error: null, busy: null }
    if (r.unsupported) return { switches: null, status: 'unsupported', error: null, busy: null }
    return { ...before, status: before.switches ? before.status : 'failed', error: r.error, busy: null }
  }

  async function load(companyId: string) {
    let r: RecordSwitchesResult | undefined
    try { r = await getRecordSwitches(companyId, port) } catch { r = { success: false, offline: true, code: null, error: '表示できませんでした。' } }
    put(companyId, fromResult(views.get(companyId) ?? LOADING, r))
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** The company's view; the first ask starts the read. */
    view(companyId: string): RecordSwitchesView {
      const known = views.get(companyId)
      if (known) return known
      views.set(companyId, LOADING)
      void load(companyId)
      return LOADING
    },
    reload: (companyId: string) => load(companyId),
    async change(companyId: string, which: RecordSwitch, value: RecordSwitchValue) {
      const before = views.get(companyId) ?? LOADING
      put(companyId, { ...before, busy: which, error: null })
      let r: RecordSwitchesResult | undefined
      try { r = await setRecordSwitch(companyId, which, value, port) } catch { r = { success: false, offline: true, code: null, error: 'うまくいきませんでした。少し待ってから、もう一度選んでください' } }
      put(companyId, fromResult(before, r))
    },
  }
}

export type RecordSwitchesStore = ReturnType<typeof createRecordSwitchesStore>

let shared: RecordSwitchesStore | null = null
/** The window's one store (made on first use, so a preview's stand-in API is in place by then). */
export function recordSwitchesStore(): RecordSwitchesStore {
  shared ??= createRecordSwitchesStore()
  return shared
}
