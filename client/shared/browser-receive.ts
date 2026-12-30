/**
 * What the window of a site and a run say to each other about the one file a press of the AI brings
 * (electron/features/browser/receive-file.ts decides and takes it; browser-window-guards.ts asks it at the one place a
 * download starts). Types, limits and words only.
 */

const MB = 1024 * 1024

export const RECEIVE_LIMITS = Object.freeze({
  /** One file, as it lies on the disk. */
  bytes: 100 * MB,
  perRun: 3,
  /** A press shows within this long what it set going: the file itself, a move, a window, or a question to the site. */
  answerMs: 2_000,
  /** What it set going brings the file within this long of the press (also what the page does with the site's answer). */
  startMs: 15_000,
  /** Nothing is received for a press this soon after the person did something in the window (nor when they do before the file starts to come). */
  personMs: 5_000,
  /** One on its way: as a whole, without a byte more, and what of the run's time is left over for the rest of it. */
  wholeMs: 240_000,
  stillMs: 30_000,
  spareMs: 45_000,
  /** Free on the disk before one starts (beside its own size), and while it arrives. */
  freeToStart: 500 * MB,
  freeToGoOn: 200 * MB,
})

/** The kinds a run may be able to read: `text` is a CSV, or anything else in plain rows (its reader sees whether it is). */
export type ReadableFileKind = 'text' | 'pdf'

/** What became of a file the site handed out, in words that explain themselves to the operator: never its name or a word of it. */
export type BrowserDownloadWord =
  | 'file-received'
  // What it is.
  | 'excel-not-readable' | 'pdf-not-readable' | 'kind-not-readable' | 'larger-than-100mb'
  // Which one it is, or whose.
  | 'several-files-none-received' | 'started-too-late-after-the-press' | 'not-from-this-press' | 'from-another-window' | 'from-another-place'
  | 'person-used-the-window' | 'something-else-done-before-it-was-received'
  // The press was about to go to another site, which gave the app no file (detour-file.ts).
  | 'moved-to-another-site-and-no-file-came-from-it'
  // How it went.
  | 'broken-off' | 'too-slow' | 'stopped' | 'too-many-in-this-run' | 'no-space-on-this-computer' | 'cannot-receive-now'
  // Nothing keeps a file from the AI's own commands here.
  | 'not-safe-on-this-computer'

/** What of Electron's `DownloadItem` is used. */
export interface ArrivingFile {
  getURLChain(): string[]
  /** Who started it: an origin, `null` for a page of nobody's, empty when no page did (an address the app opened). */
  getInitiatorOrigin(): string
  getFilename(): string
  getReceivedBytes(): number
  getTotalBytes(): number
  setSavePath(file: string): void
  cancel(): void
  on(event: 'updated', fn: (event: unknown, state: 'progressing' | 'interrupted') => void): unknown
  once(event: 'done', fn: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void): unknown
}

/** What another host answered the app, once it is seen to be a file (detour-file.ts). */
export interface ElsewhereAnswer {
  name: string
  /** As it says; 0: not said. */
  total: number
  /** Its content from here on, piece by piece; `end(false)`: cut off. */
  pipe(piece: (piece: Uint8Array) => void, end: (whole: boolean) => void): void
}
/** One GET to another host with nothing of the person's (the shell makes it); null: no file came. Ends when `signal` does. */
export type ElsewhereFetch = (signal: AbortSignal) => Promise<ElsewhereAnswer | null>

/** Where a download started, as the window's guards know it. */
export interface DownloadFrom {
  window: number
  /** The operated site's origin. */
  origin: string
  /** An address of the operated site. */
  onSite(url: string): boolean
}

/** A read of the site that was let go. */
export interface SiteRead { id: number; window: number; url: string; /** Chromium's name for what it is for. */ type: string }

/**
 * The window's side of a run that can receive files. The window tells it what happens, in the order it happens; nothing is
 * taken but by `take`. It knows a press only as "the AI pressed in this window", so how the press was made is all one.
 */
export interface BrowserFileDoor {
  /** The AI begins something else than waiting: what the press before could still bring is nobody's any more. */
  over(): void
  /** Right before a real press or key of the AI's goes into that window; `over` follows at once when it did not go in. */
  press(window: number, by: 'mouse' | 'key'): void
  /** The site opened that window beside its page. */
  opened(window: number): void
  read(read: SiteRead): void
  /** That read is over, whatever came of it. */
  answered(id: number): void
  /** Real input came to a window of the site, the AI's own as well (Electron's `input-event` type). */
  input(window: number, type: string): void
  /**
   * The AI's page in that window was about to go to another host, or to open it in a new window, and was refused. True: that
   * press's file is being asked for there (`fetch`); false: nothing is asked.
   */
  elsewhere(window: number, fetch: ElsewhereFetch): boolean
  /** A download starts: true when it is taken (its place on disk is set); anything else stays refused. */
  take(item: ArrivingFile, from: DownloadFrom): boolean
  /** The window is no longer the run's: nothing is taken any more, and one on its way goes. */
  end(): void
}
