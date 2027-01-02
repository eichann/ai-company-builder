// 「探して指して確かめる」 for a reminder of SEARCHED_READING: one door for the consultation that entrusts it and for the looks
// at its times. The operator finds the thing by itself in a read task (browse.ts: every write of the page is refused, and
// the server gates each step), and what is on the page it stopped on is read by shared/browser-chase-search.ts alone.
//
// What always holds:
// - with nobody asking just now (`asked` false), the person's window is theirs: a site they have open is not gone to, one
//   they come to meanwhile is let go of at once, and only a window this opened is closed after;
// - no answer but a read one says anything of the thing: a search that did not find it is 「not read」, never 「gone」.
// To throw it away: this file, shared/browser-chase-search.ts, their lines in main.ts and features/reminders/.
import { pointPage } from '../../../shared/browser-point'
import { LOOK_SEARCH_MS } from '../../../../shared/core/entrusted-reminders'
import { chaseMaterial, chaseSearchTask, readChase, type ChaseRead } from '../../../shared/browser-chase-search'
import type { SeenOutcome } from '../../../shared/seen-on-site'
import { wireBrowserBrowse, type BrowseLook, type BrowserBrowseDeps } from './browse'
import type { BrowserController } from './controller'

export interface ThingSearchDeps {
  browse: BrowserBrowseDeps & Required<Pick<BrowserBrowseDeps, 'busyWindows' | 'openWindow'>>
  windows: Pick<BrowserController, 'siteForRun' | 'personAt' | 'letGo' | 'loginMet'>
}

export type SearchNotRead = Extract<SeenOutcome, { kind: 'not-looked' }>['why']
export type Searched = Extract<ChaseRead, { kind: 'read' }> | { kind: 'unsure' } | { kind: 'not-looked'; why: SearchNotRead }

export interface SearchAsk {
  companyId: string
  host: string
  number: string
  /** The member asked just now, in front of the PC: their own window is used, like their other read tasks. */
  asked: boolean
  signal: AbortSignal
}

/** Ends of a run that had its time or its steps and found nothing: a search was made, whatever refused words it came back with. */
const CUT_SHORT: ReadonlySet<string> = new Set(['timeout', 'rounds'])
/** The one step that points has this long. */
const POINT_MS = 90_000
const PERSON_CHECK_MS = 500
/** Where each thing was last found, this run of the app alone: a hint that may be wrong, and losing it costs a longer search. */
const HINTS = 100

export function createThingSearch(deps: ThingSearchDeps) {
  const hints = new Map<string, string>()

  return {
    /** Whether a search can run here at all. */
    able: (): boolean => deps.browse.aiSwitch() && deps.browse.operator() !== null,

    async search({ companyId, host, number, asked, signal }: SearchAsk): Promise<Searched> {
      const not = (why: SearchNotRead): Searched => ({ kind: 'not-looked', why })
      if (!deps.browse.aiSwitch() || !deps.browse.registered(companyId, host) || !deps.browse.operator()) return not('not-allowed')
      if (deps.browse.busyWindows.has(`${companyId}\0${host}`)) return not('busy')
      // Nobody there: a window of theirs is left alone, and a login found missing is not met again until they come back.
      const way = asked ? 'free' : deps.windows.siteForRun(companyId, host)
      if (way !== 'free') return not(way === 'not-listed' ? 'not-allowed' : way)
      const since = Date.now()
      let came = false
      const theirs = () => !asked && (came ||= deps.windows.personAt(companyId, host, since))
      let opened = false
      let reason: string | undefined
      let found: Searched = { kind: 'unsure' }
      let address: string | null = null
      const key = `${companyId}\0${host}\0${number}`
      const task = wireBrowserBrowse({
        ...deps.browse,
        loginAsk: undefined,
        window: (c, h, asking) => (theirs() ? null : deps.browse.window(c, h, asking)),
        openWindow: async (c, h, s, asking) => {
          const got = await deps.browse.openWindow(c, h, s, asking)
          if (got.kind === 'opened') opened = true
          return got
        },
        api: {
          ...deps.browse.api,
          // Nobody is waiting: a search longer than its answer is good for would say nothing to anybody.
          async runStart(c, body) {
            const got = await deps.browse.api.runStart(c, body)
            const said = got.kind === 'ok' ? got.value as { operateMs?: unknown } | null : null
            // One that says no time holds the run to less than this already.
            return asked || got.kind !== 'ok' || typeof said?.operateMs !== 'number' ? got : { ...got, value: { ...said, operateMs: Math.min(said.operateMs, LOOK_SEARCH_MS) } }
          },
          runFinish: (c, id, body) => { reason = body.reason; return deps.browse.api.runFinish(c, id, body) },
        },
      })
      const look: BrowseLook = {
        page: page => { address = page.address },
        async then({ step, words, timeLeft }) {
          const shown = await words()
          if (!shown || timeLeft() <= 0) return
          const page = pointPage(shown)
          const got = await step({ prompt: 'chase', material: chaseMaterial(number, page), timeoutMs: Math.min(POINT_MS, timeLeft()) })
          if (got.ok) found = readChase(got.text, page, number)
        },
      }
      const cut = new AbortController()
      const watch = setInterval(() => { if (theirs()) cut.abort() }, PERSON_CHECK_MS)
      try {
        const got = await task.browse({ companyId, conversationId: null, site: host, task: chaseSearchTask(number, hints.get(key)), items: [], signal: AbortSignal.any([signal, cut.signal]), look })
        if (theirs()) return not('window-open')
        if (signal.aborted) return not('interrupted')
        if (reason === 'need-login') {
          if (!asked) deps.windows.loginMet(companyId, host)
          return not('need-login')
        }
        const read = found as Searched
        if (read.kind === 'read' && address !== null) {
          hints.delete(key)
          hints.set(key, address)
          while (hints.size > HINTS) hints.delete(hints.keys().next().value!)
        }
        if (!asked && reason !== undefined && CUT_SHORT.has(reason)) return read
        // Refused before it could look (no window, the server's no): another time may do.
        return read.kind === 'unsure' && got.kind === 'refused' && got.words !== '' ? not('busy') : read
      } finally {
        clearInterval(watch)
        if (opened && !deps.browse.busyWindows.has(`${companyId}\0${host}`)) deps.windows.letGo(companyId, host)
      }
    },
  }
}

export type ThingSearch = ReturnType<typeof createThingSearch>
