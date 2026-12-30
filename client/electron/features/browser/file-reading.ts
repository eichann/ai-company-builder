// The files a site hands out to one reading run: received (receive-file.ts), counted where an AI without tools pointed
// (shared/browser-table-count.ts), gone again; a PDF, which nothing here reads, is kept for the member's later step
// (keep-received.ts). One for a run; the run's window is given its `door`.
//
// - Nobody but that AI is shown anything of a file: the operator and the consultation AI hear fixed words, the numbers are
//   the app's own (shared/browser-file-words.ts).
// - What it cannot count for certain an AI without tools reads row by row; the app adds all the same (browser-table-reading.ts).
// - The count of the last file received stands, whatever an earlier one gave: the operator pressed again for a reason.
// - All of it, the wait for the AI too, ends with the run's signal, and early enough to leave the run its own ending.
// Removing the feature: this file, shared/browser-file-words.ts, and `files` in browse.ts and page-operation.ts.
import { RECEIVE_LIMITS, type BrowserFileDoor } from '../../../shared/browser-receive'
import { countTable, type TableCount } from '../../../shared/browser-table-count'
import { readTable, type TableReading } from '../../../shared/browser-table-reading'
import { countedFile, fileHeading, fileWordOf, LAST_FILE_ONLY, proofLine, readFile, readHeading, readLine, sumHeading, type BrowserFileWord, type CountedFile } from '../../../shared/browser-file-words'
import type { Pointed } from '../../../shared/browser-point'
import type { FileNews } from './page-operation'
import type { Kept } from './keep-received'
import { createFileReceiver, type ReceiveStore } from './receive-file'
import { ROW_PICTURE_LIMITS, rowSays, type RowAt, type RowClaim, type RowSure } from '../../../shared/browser-row-picture'

/** The run's lease (two minutes) is renewed this often while a file comes and is read. */
const RENEW_MS = 45_000
const TOO_SLOW = 'site-still-at-work-with-the-press-before-if-it-makes-a-file-do-not-press-it-again'

export interface FileReading extends FileNews {
  door: BrowserFileDoor
  /** What the files gave in the end (null: none was handed out). `read`: once one was received, the app's numbers, one for each heading or none for certain; no other source fills them. */
  /** A picture of the row that element stands in, kept if the row says what was read off it. */
  /** The PDFs and row pictures of this run now in the member's own folder. */
  kept(): ReadonlyArray<Kept & { from?: string; row?: RowClaim & RowSure }>
  /** The other hosts whose files stand (counted or kept): the operated site did not hand them out. */
  sources(): readonly string[]
  result(): { last: BrowserFileWord; read: { labels: string[]; values: Pointed[]; counted: CountedFile | null; /** An earlier file was received too: these are the last one's alone. */ several: boolean; /** A file was received, and there is no number of the last one: none is read off the page either. */ lost?: true; /** The other host whose file the numbers were counted in (never that of a file beside it). */ from?: string } | null } | null
}

/** The count did not answer what was asked, and a reading of the rows may: not of another table, nor of a file with no rows to read. */
const mayBeRead = (c: TableCount): boolean => (c.ok ? c.of !== 'asked' || c.values.includes(null)
  : !(['another-table', 'too-large', 'letters', 'not-a-table', 'no-rows', 'lines-of-another-width'] as const).some(w => w === c.why))

export function createFileReading(o: {
  store: ReceiveStore
  /** Whose run it is. */
  companyId: string
  target: string
  items: readonly string[]
  /** YYYY-MM-DD, on this PC's clock. */
  today: string
  /** One closed question to an AI without tools: where the numbers stand (`table`), or how each row is to be taken (`rows`); null: no answer. */
  ask(prompt: 'table' | 'rows', material: unknown, signal: AbortSignal, timeoutMs: number): Promise<string | null>
  /** The lease only, no step of the run's; false: the run may not go on. */
  renew(): Promise<boolean>
  /** Puts a PDF where the member keeps it; null: it could not be. Absent: a PDF is not received. */
  keep?(file: { ending: 'pdf' | 'jpg'; /** The other host that handed it out. */ from?: string; read(): AsyncIterable<Buffer> | Iterable<Buffer> }): Promise<Kept | null>
  /** The row that element stands in: its picture, secrets covered, and its words; null: none can be taken. Absent: no rows are pictured. */
  shoot?(at: RowAt): Promise<{ jpeg: Uint8Array; text: string } | null>
  signal: AbortSignal
  current: () => boolean
  timeLeft: () => number
  now?: () => number
}): FileReading {
  const over = new AbortController()
  const signal = AbortSignal.any([o.signal, over.signal])
  let count: TableCount | null = null
  let reading: TableReading | null = null
  let last: BrowserFileWord | null = null
  let received = 0
  const kept: Array<Kept & { from?: string; row?: RowClaim & RowSure }> = []
  /** The other host the counted file came from, and the one the last word's file did; null: the operated site's, or none. */
  let countFrom: string | null = null
  let cameFrom: string | null = null
  let rows = 0
  /** What became of the last one, where it is not a count: kept, or not. */
  let keeping: 'file-kept' | 'file-could-not-be-kept' | null = null
  let pressed: string | null = null
  /** Told of each once: a page that always has a question open is not kept from a press for good. */
  const slow = new Set<string>()

  const receiver = createFileReceiver({
    store: o.store, companyId: o.companyId, accepts: o.keep ? ['text', 'pdf'] : ['text'], signal, current: o.current, timeLeft: o.timeLeft, ...(o.now ? { now: o.now } : {}),
    async use(file, fileSignal) {
      keeping = null
      const from = file.from ? { from: file.from } : {}
      cameFrom = file.from ?? null
      // A PDF is nothing to count: the numbers of a table before it stand.
      if (file.kind === 'pdf') {
        const put = await o.keep!({ ending: 'pdf', ...from, read: () => file.read() })
        if (put) kept.push({ ...put, ...from })
        keeping = put ? 'file-kept' : 'file-could-not-be-kept'
        return true
      }
      count = reading = null
      countFrom = file.from ?? null
      received++
      const left = () => o.timeLeft() - RECEIVE_LIMITS.spareMs
      const until = AbortSignal.any([fileSignal, AbortSignal.timeout(Math.max(1, left()))])
      const asked = { target: o.target, items: o.items, today: o.today }
      const counted = await countTable(() => file.read(), asked, (_prompt, material, s) => o.ask('table', material, s, Math.max(1, left())), until)
      if (mayBeRead(counted)) reading = await readTable(() => file.read(), asked, counted, (material, s) => o.ask('rows', material, s, Math.max(1, left())), until)
      count = counted
      return true
    },
  })

  const wordOf = (c: TableCount): BrowserFileWord => (reading ? 'file-read-by-an-ai-and-added-up-by-the-app' : fileWordOf(c))

  async function came(patient: boolean): Promise<BrowserFileWord | null> {
    const timer = setInterval(() => { void o.renew().catch(() => false).then(goes => { if (!goes) over.abort() }) }, RENEW_MS)
    cameFrom = null
    try {
      const said = await receiver.outcome(patient)
      if (said === null) return null
      // One that did not come after one that did: the operator asked for another, and the earlier one is no answer.
      if (said !== 'file-received') count = reading = keeping = null
      last = said === 'file-received' ? keeping ?? wordOf(count!) : said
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
      if (again && !slow.has(press) && receiver.tooSlow()) { slow.add(press); count = reading = null; return last = TOO_SLOW }
      if (press !== null) pressed = press
      if (!end && last === TOO_SLOW && again) last = null
      return null
    },
    after: () => came(false),
    from: () => cameFrom,
    kept: () => kept,
    sources: () => [...new Set([...(count && countFrom ? [countFrom] : []), ...kept.flatMap(k => (k.from ? [k.from] : []))])],
    async row(asked) {
      const at: RowAt = 'ref' in asked ? { ref: asked.ref } : { words: asked.words }
      const claim: RowClaim = { date: asked.date, amount: asked.amount }
      const shot = o.keep && o.shoot && rows < ROW_PICTURE_LIMITS.perRun ? await o.shoot(at).catch(() => null) : null
      if (!shot) return 'row-could-not-be-pictured'
      // Checked against the words of the very moment pictured.
      const said = rowSays(shot.text, claim)
      if (!said) return 'row-does-not-say-that'
      const put = await o.keep!({ ending: 'jpg', read: () => [Buffer.from(shot.jpeg)] })
      if (!put) return 'row-could-not-be-pictured'
      rows++
      kept.push({ ...put, row: { ...claim, ...said } })
      return 'row-picture-kept'
    },
    result() {
      const several = received > 1
      const lastOnly = (counted: CountedFile) => (several ? { ...counted, how: [LAST_FILE_ONLY, ...counted.how] } : counted)
      const whose = countFrom ? { from: countFrom } : {}
      const c = count
      const unsure: Pointed = { value: { kind: 'unsure' }, line: null }
      // Once a file was received, whatever came after it: never the page's numbers in its place.
      if (received > 0 && (!c || last === null)) return { last: last ?? 'kind-not-readable', read: { several: false, lost: true, labels: [...o.items], counted: null, values: o.items.map(() => unsure) } }
      if (last === null) return null
      if (!c) return { last, read: null }
      if (reading) {
        const [counted, { values, kinds, unit }] = [lastOnly(readFile(o.items, reading, countFrom)), reading]
        const heads = o.items.map((label, i) => (kinds[i] === 'sum' ? sumHeading(label, unit) : label))
        const marked = heads.map((h, i) => readHeading(h ?? o.items[i], reading!, kinds[i]))
        return { last: wordOf(c), read: { ...whose, several, labels: marked, counted, values: values.map((v, i) => (v === null || heads[i] === null ? unsure : { value: { kind: 'number', value: v }, line: readLine(counted) })) } }
      }
      // The app's own count knows no other scales than those in fixed words (browser-table-cells.ts).
      const heads = o.items.map((label, i) => (c.ok && c.kinds[i] === 'sum' ? sumHeading(label, c.unit?.text ?? null) : label))
      return {
        last: wordOf(c),
        read: {
          ...whose, several, counted: c.ok ? lastOnly(countedFile(o.items, c, countFrom)) : null,
          labels: heads.map((h, i) => fileHeading(h ?? o.items[i], c)),
          values: !c.ok ? o.items.map(() => unsure) : c.values.map((v, i) => (v === null || heads[i] === null ? unsure : { value: { kind: 'number', value: v }, line: proofLine(c.proof, c.kinds[i] === 'sum' ? 'sum' : 'count', countFrom) })),
        },
      }
    },
  }
}
