// The files a site hands out to one reading run: received (receive-file.ts), counted where an AI without tools pointed
// (shared/browser-table-count.ts), gone again. One for a run; the run's window is given its `door`.
//
// - Nobody but that AI is shown anything of a file: the operator and the consultation AI hear fixed words, the numbers are
//   the app's own (shared/browser-file-words.ts).
// - The count of the last file received stands, whatever an earlier one gave: the operator pressed again for a reason.
// - All of it, the wait for the AI too, ends with the run's signal, and early enough to leave the run its own ending.
// Removing the feature: this file, shared/browser-file-words.ts, and `files` in browse.ts and page-operation.ts.
import { RECEIVE_LIMITS, type BrowserFileDoor } from '../../../shared/browser-receive'
import { countTable, type TableCount } from '../../../shared/browser-table-count'
import { fileHeading, fileWordOf, proofLine, type BrowserFileWord } from '../../../shared/browser-file-words'
import type { Pointed } from '../../../shared/browser-point'
import type { FileNews } from './page-operation'
import { createFileReceiver, type ReceiveStore } from './receive-file'

/** The run's lease (two minutes) is renewed this often while a file comes and is read. */
const RENEW_MS = 45_000
const TOO_SLOW = 'site-still-at-work-with-the-press-before-if-it-makes-a-file-do-not-press-it-again'

export interface FileReading extends FileNews {
  door: BrowserFileDoor
  /** What the files gave in the end (null: none was handed out). `read`: once one was received, the app's numbers, one for each heading or none for certain; no other source fills them. */
  result(): { last: BrowserFileWord; read: { labels: string[]; values: Pointed[] } | null } | null
}

export function createFileReading(o: {
  store: ReceiveStore
  target: string
  items: readonly string[]
  /** YYYY-MM-DD, on this PC's clock. */
  today: string
  /** One closed question to the AI that points, no tools; null: no answer. */
  ask(material: unknown, signal: AbortSignal, timeoutMs: number): Promise<string | null>
  /** The lease only, no step of the run's; false: the run may not go on. */
  renew(): Promise<boolean>
  signal: AbortSignal
  current: () => boolean
  timeLeft: () => number
  now?: () => number
}): FileReading {
  const over = new AbortController()
  const signal = AbortSignal.any([o.signal, over.signal])
  let count: TableCount | null = null
  let last: BrowserFileWord | null = null
  let pressed: string | null = null
  /** Told of each once: a page that always has a question open is not kept from a press for good. */
  const slow = new Set<string>()

  const receiver = createFileReceiver({
    store: o.store, accepts: ['text'], signal, current: o.current, timeLeft: o.timeLeft, ...(o.now ? { now: o.now } : {}),
    async use(file, fileSignal) {
      count = null
      const left = () => o.timeLeft() - RECEIVE_LIMITS.spareMs
      const until = AbortSignal.any([fileSignal, AbortSignal.timeout(Math.max(1, left()))])
      count = await countTable(() => file.read(), { target: o.target, items: o.items, today: o.today },
        (_prompt, material, s) => o.ask(material, s, Math.max(1, left())), until)
      return true
    },
  })

  async function came(patient: boolean): Promise<BrowserFileWord | null> {
    const timer = setInterval(() => { void o.renew().catch(() => false).then(goes => { if (!goes) over.abort() }) }, RENEW_MS)
    try {
      const said = await receiver.outcome(patient)
      if (said === null) return null
      last = said === 'file-received' ? fileWordOf(count!) : said
      return last
    } finally { clearInterval(timer) }
  }

  return {
    door: receiver.door,
    async before(next) {
      const end = next !== null && 'end' in next
      const press = next !== null && 'press' in next ? next.press : null
      const again = press !== null && press === pressed
      const word = await came(end || again)
      if (word) return word
      if (again && !slow.has(press) && receiver.tooSlow()) { slow.add(press); return last = TOO_SLOW }
      if (press !== null) pressed = press
      if (!end && last === TOO_SLOW && again) last = null
      return null
    },
    after: () => came(false),
    result() {
      if (last === null) return null
      const c = count
      if (!c) return { last, read: null }
      return {
        last: fileWordOf(c),
        read: {
          labels: o.items.map(i => fileHeading(i, c)),
          values: !c.ok ? o.items.map(() => ({ value: { kind: 'unsure' }, line: null })) : c.values.map((v, i) => (v === null ? { value: { kind: 'unsure' }, line: null } : { value: { kind: 'number', value: v }, line: proofLine(c.proof, c.kinds[i] === 'sum' ? 'sum' : 'count') })),
        },
      }
    },
  }
}
