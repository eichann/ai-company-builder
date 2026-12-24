/**
 * What the window and a read run say to each other about a file a press brings (electron/features/browser/receive-file.ts
 * takes it; browser-window.ts asks it at the one place a download starts). Types and limits only.
 */

/** One run takes `perRun` files at most, each of `bytes` at most, waiting `waitMs` for one on its way. */
export const RECEIVE_LIMITS = Object.freeze({ bytes: 10 * 1024 * 1024, perRun: 3, waitMs: 30_000 })

/** What became of a file the site handed out, in words that explain themselves to the operator: never its name or a word of it. */
export type BrowserDownloadWord = 'file-received' | 'excel-not-readable' | 'pdf-not-readable' | 'kind-not-readable' | 'too-large' | 'several-files' | 'broken-off'

/** What of Electron's `DownloadItem` is used. */
export interface ArrivingFile {
  getURLChain(): string[]
  getFilename(): string
  getReceivedBytes(): number
  getTotalBytes(): number
  setSavePath(file: string): void
  cancel(): void
  once(event: 'done', fn: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void): unknown
}

export interface BrowserFileReceiver {
  /** The AI presses: one file may come, until `close`. */
  open(): void
  /** The press is over (the next action, the run's end): nothing comes any more, one on its way is stopped. */
  close(): void
  /** A download starts on `page`: true when it is taken (its place on disk is set); `allowed` = an address of the operated site. */
  take(item: ArrivingFile, page: string, allowed: (url: string) => boolean): boolean
  /** Waits for one on its way and hands it over; what became of it, null when none came. */
  settled(signal: AbortSignal): Promise<BrowserDownloadWord | null>
}
