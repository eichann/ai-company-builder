// The one file a press of the AI brings, received instead of refused: which one it is, how it arrives, and that it is gone
// afterwards. The window's guards ask `door.take` at the one place a download starts (browser-window-guards.ts); whatever it
// does not say yes to stays refused, and a window without a door refuses every one.
//
// What a file holds is the site's word and nothing more, whichever way it was handed out: it is never opened or run, its
// name is not used on disk, and nobody is told where it lies. The run reads it as a stream while `use` lasts, then it goes.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  RECEIVE_LIMITS as L, type ArrivingFile, type BrowserDownloadWord, type BrowserFileDoor, type DownloadFrom, type ElsewhereFetch, type ReadableFileKind, type SiteRead,
} from '../../../shared/browser-receive'
import { logCode, safeLog, type SafeLog } from '../../app-log'
import { detourItem } from './detour-file'

/** How often one on its way is looked at. */
const WATCH_MS = 100
/** A cancelled one is waited for this long; its place is cleared, and free for another, only once it says that it is done. */
const DONE_MS = 2_000
/** What of a file its kind is told by. */
const HEAD_BYTES = 64 * 1024

/** What a file is by its content alone: the site's name and type for it say nothing sure. */
export function fileKind(head: Uint8Array): ReadableFileKind | 'excel' | 'other' {
  const bytes = Buffer.from(head)
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf'
  if (bytes.subarray(0, 4).toString('hex') === '504b0304') return bytes.includes('xl/') ? 'excel' : 'other'
  for (const encoding of ['utf-8', 'shift_jis']) {
    try {
      // `stream`: the head may end within a letter.
      const words = new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: true }).trimStart()
      // eslint-disable-next-line no-control-regex -- the point is to find control characters
      return words === '' || /^[<{[]/.test(words) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(words) ? 'other' : 'text'
    } catch { /* the next one */ }
  }
  return 'other'
}

/** The name as the person may be shown it: no folder, no control or direction character, at most 120 letters with its ending. */
export function shownName(name: string): string {
  const plain = (name.split(/[/\\]/).at(-1) ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
  const letters = [...plain]
  if (letters.length === 0) return '名前のないファイル'
  const ending = /\.[A-Za-z0-9]{1,8}$/.exec(plain)?.[0] ?? ''
  return letters.length <= 120 ? plain : `${letters.slice(0, 119 - ending.length).join('')}…${ending}`
}

/**
 * Where a site's file may lie on this computer: the rule a kept login has (kept-logins.ts), asked of the one who owns it
 * (the browser controller). A store cannot be made without it.
 */
export interface EnclosedOnly {
  /** The company's AI is enclosed for this member, the computer can do it, and no AI turn ran without it since the app started. */
  mayHold(companyId: string): boolean
  /** An AI turn counts as enclosed only when `place` is out of its reach too. `empty`: called before one that is not; false = something is left, and the turn does not start. */
  beforeUnenclosed(place: string, empty: () => Promise<boolean>): void
}

/**
 * The app's own folder for them, one for the whole app: emptied as the app starts (one cut short leaves its file), and
 * holding one file at a time. When it could not be emptied, nothing is received until the next start.
 */
export function createReceiveStore(deps: { root: string; enclosed: EnclosedOnly; /** False: another copy of the app is running, and the folder is its. */ mine: boolean; free?: (at: string) => number; log?: Pick<SafeLog, 'warn'> }) {
  const free = deps.free ?? ((at: string) => { const s = fs.statfsSync(at); return s.bavail * s.bsize })
  /** Where the browser engine writes the start of any download, before its place is known. */
  const first = path.join(deps.root, 'first')
  let usable = false
  /** Where the folder really is, as the app made it. */
  let real = ''
  /** The one there is, until it is seen to be gone; `done`: nobody needs it any more. */
  let held: { folder: string; done: boolean; unsafe: AbortController } | null = null
  if (deps.mine) try {
    fs.rmSync(deps.root, { recursive: true, force: true })
    fs.mkdirSync(first, { recursive: true, mode: 0o700 })
    real = fs.realpathSync(deps.root)
    usable = true
  } catch {
    (deps.log ?? safeLog).warn('[browser] the folder for received files could not be emptied; none is received until the next start')
  }
  const inItsPlace = () => { try { return fs.realpathSync(deps.root) === real } catch { return false } }
  const freeBytes = () => { try { return free(deps.root) } catch { return 0 } }
  /** That one goes, and no other (a later one may be there by now); false: something still has it open. */
  const clear = (one: { folder: string; done: boolean }): boolean => {
    one.done = true
    try { fs.rmSync(one.folder, { recursive: true, force: true }) } catch { return false }
    if (held === one) held = null
    return true
  }
  /**
   * What lies here: a file on its way, or one an earlier run left. `first` only when it could not be emptied at the start:
   * otherwise it holds nothing but what the engine is at this moment starting, for any window (the person's own save too).
   * A link in the folder's place (another program's) goes itself, never what it points to.
   */
  const left = (): string[] => {
    try {
      if (fs.lstatSync(deps.root).isSymbolicLink()) { usable = false; fs.unlinkSync(deps.root); return [] }
      return fs.readdirSync(deps.root).filter(name => !usable || name !== 'first')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') return []
      throw error
    }
  }
  // Another copy's folder is that one's to empty.
  if (deps.mine) deps.enclosed.beforeUnenclosed(deps.root, async () => {
    held?.unsafe.abort()
    for (const until = performance.now() + DONE_MS; ; await new Promise(resolve => setTimeout(resolve, WATCH_MS))) {
      try {
        for (const name of left()) fs.rmSync(path.join(deps.root, name), { recursive: true, force: true })
        if (held) clear(held)
        if (left().length === 0) return true
      } catch { /* still open somewhere: tried again */ }
      if (performance.now() > until) return false
    }
  })
  return {
    /** Null: not usable, so downloads are left to start where they always did. */
    first: usable ? first : null,
    freeBytes,
    /** A new folder for one file of that company's, or why there is none. `unsafe`: it may lie here no longer (`look`: asked now). `remove`: that one goes, tried a while longer when another program (Windows' own check) has it open. */
    place(companyId: string): { file: string; unsafe: AbortSignal; look(): void; remove(): Promise<void> } | { why: BrowserDownloadWord } {
      if (!deps.enclosed.mayHold(companyId)) return { why: 'not-safe-on-this-computer' }
      if (held?.done) clear(held)
      if (!usable || held || !inItsPlace()) return { why: 'cannot-receive-now' }
      if (freeBytes() < L.bytes + L.freeToStart) return { why: 'no-space-on-this-computer' }
      const one = { folder: path.join(deps.root, randomUUID()), done: false, unsafe: new AbortController() }
      try { fs.mkdirSync(one.folder, { mode: 0o700 }) } catch { return { why: 'cannot-receive-now' } }
      held = one
      const look = () => { if (!deps.enclosed.mayHold(companyId)) one.unsafe.abort() }
      const watch = setInterval(() => { if (one.done) clearInterval(watch); else look() }, WATCH_MS)
      watch.unref()
      return {
        unsafe: one.unsafe.signal,
        look,
        // No ending: nothing opens it by a double click.
        file: path.join(one.folder, 'file'),
        async remove() { for (let i = 0; i < 20 && !clear(one); i++) await new Promise(resolve => setTimeout(resolve, WATCH_MS)) },
      }
    },
    /** As the app ends: what is left goes now, or as it starts again. */
    clear() { if (held) clear(held) },
  }
}
export type ReceiveStore = ReturnType<typeof createReceiveStore>

/** A received file, for as long as `use` lasts. */
export interface ReceivedFile {
  kind: ReadableFileKind
  /** As the site calls it: outside text, for the person's card only. */
  name: string
  /** The other host that handed it out (`elsewhere`); absent: the operated site did. */
  from?: string
  bytes: number
  /** Its content, piece by piece (never as a whole in memory); ends with an error when the run ends. */
  read(): AsyncIterable<Buffer>
}

interface Press {
  at: number
  /** The window pressed in, and those the site opened for it. */
  windows: Set<number>
  /** The addresses those windows read for it. */
  reads: Set<string>
  /** Its page asked the site something at once: what it does with the answer is the press's too. */
  asked: boolean
  /** Its page's questions the site has not answered, and when the last answer came: the page may make the file of it. */
  open: Set<number>
  answeredAt: number
  /** The AI's own input that has not been told yet. */
  own: 'mouse' | 'key' | null
  /** The person was at the window shortly before the press, or after it. Asked when a file starts to come, not after. */
  person: boolean
  /** A download came for it, received or not: there is no other. */
  spent: boolean
  /** The one time another host was asked for its file (`elsewhere`); `waiting`: it has not answered. */
  away: { stop: AbortController; waiting: boolean } | null
  /** The site's own download for it is being received: nothing asked elsewhere is wanted. */
  taken: boolean
}
interface Arrival {
  name: string
  file: string
  /** Ends it when it may not lie there now. */
  lookSafe(): void
  remove(): Promise<void>
  end(why: BrowserDownloadWord): void
  /** Null: whole and closed on the disk. */
  ended: Promise<BrowserDownloadWord | null>
  /** Ends the reading of it. */
  cut: AbortController
  why: BrowserDownloadWord | null
  /** The other host it was asked from; null: the site's own download. */
  from: string | null
  /** Handed to the reader. */
  read: boolean
  /** Goes at once, its place free again, and nothing is said of it: another takes its place. */
  drop(): void
  dropped: boolean
}

const inputBy = (type: string): 'mouse' | 'key' | 'touch' | null =>
  (type === 'mouseDown' ? 'mouse' : type === 'rawKeyDown' || type === 'keyDown' ? 'key' : type === 'touchStart' || type === 'gestureTap' ? 'touch' : null)
const withoutFragment = (url: string) => url.replace(/#.*$/, '')
/** The reads a file can be the answer of (a script's own can not: it makes the file itself). */
const BRINGS_FILE = new Set(['mainFrame', 'subFrame', 'other'])

/** One run's. `accepts`: what it can read; `current`: it may still go on; `timeLeft`: its own, in milliseconds. */
export function createFileReceiver(deps: {
  store: ReceiveStore
  /** Whose run it is. */
  companyId: string
  accepts: readonly ReadableFileKind[]
  /** Reads it; false when it is not what the reader can read. `signal`: the run or its window is over. */
  use: (file: ReceivedFile, signal: AbortSignal) => Promise<boolean>
  /** Cuts the run: one on its way goes at once. */
  signal: AbortSignal
  current: () => boolean
  timeLeft: () => number
  now?: () => number
  log?: Pick<SafeLog, 'info'>
}): { door: BrowserFileDoor; outcome(patient?: boolean): Promise<BrowserDownloadWord | null>; tooSlow(): boolean } {
  const { store } = deps
  const now = deps.now ?? (() => performance.now())
  let ended = false
  let press: Press | null = null
  let arrival: Arrival | null = null
  /** What became of one that was not received, until it is asked. */
  let word: BrowserDownloadWord | null = null
  let personAt = -Infinity
  let received = 0
  /** Reads the site has not answered, with the press each is of: an earlier press's answer is not taken for this one's. */
  const waiting = new Map<number, { url: string; press: Press }>()

  /** Whether what happens now can be of that press: at once, or later when its page is at work with an answer of the site's. */
  const ofPress = (p: Press) => now() - p.at <= (p.asked ? L.startMs : L.answerMs)

  /** What any file is held to, however it was asked for. */
  const beyondLimits = (item: ArrivingFile): BrowserDownloadWord | null =>
    (item.getTotalBytes() > L.bytes ? 'larger-than-100mb' : received >= L.perRun ? 'too-many-in-this-run' : null)

  /** Why this download is not the press's file; null: it is. */
  function whyNot(item: ArrivingFile, from: DownloadFrom, p: Press): BrowserDownloadWord | null {
    if (!p.windows.has(from.window)) return 'from-another-window'
    const chain = item.getURLChain()
    const start = withoutFragment(chain[0] ?? '')
    const made = /^(blob|data):/.test(start)
    // Started by a page of the site's own (never another's frame in it); the first page of a window it opened is opened by the app.
    const by = item.getInitiatorOrigin()
    const opened = by === '' && !made && from.window !== p.windows.values().next().value
    if (!start || (by !== from.origin && !opened) || !chain.every(u => (made ? withoutFragment(u) === start : from.onSite(u)))) return 'from-another-place'
    if (p.person) return 'person-used-the-window'
    if (now() - p.at > L.startMs) return 'started-too-late-after-the-press'
    const earlier = [...waiting.values()].some(w => w.url === start && w.press !== p)
    if (made ? !ofPress(p) : earlier || !p.reads.has(start)) return 'not-from-this-press'
    return beyondLimits(item)
  }

  /** Begins to receive it, unless there is a reason not to or no place for it. */
  function admit(item: ArrivingFile, why: BrowserDownloadWord | null): boolean {
    if (why) { word = why; return false }
    const place = store.place(deps.companyId)
    if ('why' in place) { word = place.why; return false }
    try { arrival = arrive(item, place) } catch { void place.remove(); word = 'cannot-receive-now'; return false }
    word = null
    return true
  }

  function arrive(item: ArrivingFile, { file, unsafe, look: lookSafe, remove }: { file: string; unsafe: AbortSignal; look(): void; remove(): Promise<void> }): Arrival {
    item.setSavePath(file)
    const from = now()
    const wholeMs = Math.min(L.wholeMs, deps.timeLeft() - L.spareMs)
    const cut = new AbortController()
    let told: (why: BrowserDownloadWord | null) => void = () => {}
    const endedAs = new Promise<BrowserDownloadWord | null>(resolve => { told = resolve })
    let doneNow: () => void = () => {}
    const done = new Promise<void>(resolve => { doneNow = resolve })
    let size = 0
    let grewAt = from
    /** What is there now, by the disk: the engine's own count stays at nothing for a long while. */
    const look = (): BrowserDownloadWord | null => {
      let is = size
      try { is = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0 } catch { /* not now: asked again */ }
      if (is !== size) { size = is; grewAt = now() }
      return size > L.bytes ? 'larger-than-100mb' : null
    }
    let timer: ReturnType<typeof setInterval> | undefined
    const one: Arrival = {
      name: shownName(item.getFilename()), file, lookSafe, remove, cut, ended: endedAs, why: null, from: null, read: false, dropped: false,
      drop() {
        one.dropped = true
        one.why ??= 'stopped'
        clearInterval(timer)
        cut.abort()
        // Both at once (only one asked elsewhere is dropped, and it closes its file as it is cancelled).
        item.cancel()
        void remove()
        told(one.why)
      },
      end(why) {
        if (one.why) return
        one.why = why
        clearInterval(timer)
        cut.abort()
        // Not inside the engine's own event for a download. Its place is free once it says so (Windows lets nobody remove it before).
        setImmediate(() => { try { item.cancel() } catch { /* gone already */ } })
        const gone = done.then(remove)
        void Promise.race([gone, new Promise(resolve => setTimeout(resolve, DONE_MS))]).then(() => told(why))
      },
    }
    let ticks = 0
    timer = setInterval(() => {
      ticks++
      const why = look() ?? (!deps.current() ? 'stopped' : now() - from > wholeMs || now() - grewAt > L.stillMs ? 'too-slow' : null)
      if (why) one.end(why)
      else if (ticks % 10 === 0 && store.freeBytes() < L.freeToGoOn) one.end('no-space-on-this-computer')
    }, WATCH_MS)
    unsafe.addEventListener('abort', () => one.end('not-safe-on-this-computer'), { once: true })
    // Broken off, the engine keeps it for another try and never says that it is done.
    item.on('updated', (_event, state) => { if (state === 'interrupted') one.end('broken-off') })
    item.once('done', (_event, state) => {
      doneNow()
      if (one.why) return
      const why = state !== 'completed' ? 'broken-off' : look() ?? (size === item.getReceivedBytes() ? null : 'broken-off')
      if (why) { one.end(why); return }
      clearInterval(timer)
      told(null)
    })
    return one
  }

  const door: BrowserFileDoor = {
    over() {
      if (arrival) { arrival.end('something-else-done-before-it-was-received'); word = arrival.why; arrival = null }
      press?.away?.stop.abort()
      press = null
    },
    press(window, by) {
      if (ended) return
      door.over()
      press = { at: now(), windows: new Set([window]), reads: new Set(), asked: false, open: new Set(), answeredAt: -Infinity, own: by, person: now() - personAt < L.personMs, spent: false, away: null, taken: false }
    },
    opened(window) {
      if (press && now() - press.at <= L.answerMs) press.windows.add(window)
    },
    read({ id, window, url, type }: SiteRead) {
      // Told again with each address the site sends it on to: the first is what was asked.
      if (!press?.windows.has(window) || waiting.has(id)) return
      // A window opened for the press is there with its gate only a moment later.
      const opened = window !== press.windows.values().next().value
      if (!(opened ? now() - press.at <= L.startMs : ofPress(press))) return
      if (type === 'xhr') {
        press.asked = true
        // Asked for the press, or with an answer to it: not what the page asks by its own clock.
        if (now() - Math.max(press.at, press.answeredAt) <= L.answerMs) press.open.add(id)
        return
      }
      if (!BRINGS_FILE.has(type)) return
      press.reads.add(withoutFragment(url))
      waiting.set(id, { url: withoutFragment(url), press })
    },
    answered(id) { waiting.delete(id); if (press?.open.delete(id)) press.answeredAt = now() },
    input(window, type) {
      const by = inputBy(type)
      if (!by) return
      if (press?.own === by && press.windows.has(window)) { press.own = null; return }
      personAt = now()
      if (press) press.person = true
    },
    elsewhere(window, fetch: ElsewhereFetch) {
      const p = press
      if (ended || !p || arrival || p.spent || p.away || p.person || !p.windows.has(window) || !ofPress(p)) return false
      const stop = new AbortController()
      // Reserved before anything is waited for: one per press, and nobody's once that press is.
      const away: NonNullable<Press['away']> = { stop, waiting: true }
      p.away = away
      const watch = setInterval(() => { if (now() - p.at > L.startMs || !deps.current()) stop.abort() }, WATCH_MS)
      watch.unref()
      void fetch(stop.signal).catch(() => null).then(answer => {
        clearInterval(watch)
        away.waiting = false
        // The run or that press is over, or the site's own download came for it.
        if (ended || press !== p || p.taken) { stop.abort(); return }
        // No file there: a move to another site that was stopped, as it is without any of this. Nothing is said of a file.
        if (!answer) return
        if (p.person) { word = 'person-used-the-window'; stop.abort(); return }
        p.spent = true
        const item = detourItem(answer, () => stop.abort())
        if (admit(item, beyondLimits(item))) arrival!.from = answer.host
        else stop.abort()
      })
      return true
    },
    take(item, from) {
      if (ended || !press) return false
      // The site's own download wins over one asked elsewhere, whichever came first, until that one is being read.
      const other = arrival?.from ? arrival : null
      // A second one before the first is received (on its way, or not read to its end yet): neither, since nobody
      // can say which was meant. One that comes later is refused, and the first stays received.
      if (arrival && !other) { arrival.end('several-files-none-received'); return false }
      if (other ? other.read : press.spent) return false
      const why = whyNot(item, from, press)
      const start = withoutFragment(item.getURLChain()[0] ?? '')
      for (const [id, w] of waiting) if (w.url === start) waiting.delete(id)
      press.spent = true
      // Refused: what was asked elsewhere goes on. The refusal is what is said if that gives nothing.
      if (why) { if (!other) word = why; return false }
      press.taken = true
      press.away?.stop.abort()
      if (other) { other.drop(); arrival = null }
      return admit(item, null)
    },
    end() {
      ended = true
      press?.away?.stop.abort()
      press = null
      arrival?.end('stopped')
    },
  }

  if (deps.signal.aborted) door.end()
  deps.signal.addEventListener('abort', () => door.end(), { once: true })

  async function handOver(one: Arrival): Promise<BrowserDownloadWord> {
    try {
      const failed = await one.ended
      if (failed) return failed
      // Whole, and still this run's: asked again right before anybody reads it.
      if (!one.why && (ended || !deps.current())) one.end('stopped')
      if (one.why) return one.why
      const read = (end?: number) => fs.createReadStream(one.file, { signal: one.cut.signal, ...(end === undefined ? {} : { end }) }) as AsyncIterable<Buffer>
      const head: Buffer[] = []
      for await (const piece of read(HEAD_BYTES - 1)) head.push(piece)
      const kind = fileKind(Buffer.concat(head))
      const readable = deps.accepts.find(k => k === kind)
      if (!readable) return kind === 'excel' ? 'excel-not-readable' : kind === 'pdf' ? 'pdf-not-readable' : 'kind-not-readable'
      one.lookSafe()
      if (one.why) return one.why
      received++
      one.read = true
      const used = await deps.use({ ...(one.from ? { from: one.from } : {}), kind: readable, name: one.name, bytes: fs.statSync(one.file).size, read: () => read() }, one.cut.signal)
      return one.why ?? (used ? 'file-received' : 'kind-not-readable')
    } catch {
      return one.why ?? 'broken-off'
    } finally {
      // Whole, so the engine is done with it: gone before anybody hears of it, however the reading went.
      if (await one.ended === null) await one.remove()
    }
  }

  /** The site has not answered the press yet; `patient`: nor has its page had the time to make a file of an answer. */
  const making = (p: Press, patient: boolean) => [...waiting.values()].some(w => w.press === p) || (patient && (p.open.size > 0 || now() - p.answeredAt <= L.answerMs))
  async function outcome(patient: boolean): Promise<BrowserDownloadWord | null> {
    // Another host asked for it: until it answered or was given up (by `startMs`).
    const asked = (p: Press) => !!p.away?.waiting && !p.taken
    while (!ended && press && deps.current() && (asked(press) || (!press.spent && now() - press.at <= L.startMs && making(press, patient)))) {
      await new Promise(resolve => setTimeout(resolve, WATCH_MS))
    }
    const one = arrival
    if (!one) { const said = word; word = null; return said }
    const said = await handOver(one)
    // The site's own took its place while it was waited for.
    if (one.dropped) return outcome(patient)
    if (arrival === one) arrival = null
    ;(deps.log ?? safeLog).info('[browser] a file of the site', { outcome: logCode(said) })
    return said
  }

  let asking: Promise<BrowserDownloadWord | null> | null = null
  return {
    door,
    /**
     * What became of the press's file, once it is over; null: none came. Waits for one that has started, and for one the press
     * asked the site for and has no answer to yet; `patient`: for one its page may still make, too. Asked twice at once, one answer: a file is read once.
     */
    outcome: (patient = false) => (asking ??= outcome(patient).finally(() => { asking = null })),
    /** The press's time is over and the site is still at it: a file that comes now is nobody's. */
    tooSlow: () => press !== null && !press.spent && now() - press.at > L.startMs && making(press, true),
  }
}
