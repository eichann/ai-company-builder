/**
 * What the window and a read run say to each other about a file a press brings (electron/features/browser/receive-file.ts
 * takes it; browser-window.ts asks it at the one place a download starts). Types and limits only.
 */

/** One run takes `perRun` files at most, each of `bytes` at most, waiting `waitMs` for one on its way; `open` is over after `openMs` by itself. */
export const RECEIVE_LIMITS = Object.freeze({ bytes: 10 * 1024 * 1024, perRun: 3, waitMs: 30_000, openMs: 15_000 })

/** The kinds a run may be able to read. */
export type ReadableFileKind = 'csv' | 'pdf'

/** What became of a file the site handed out, in words that explain themselves to the operator: never its name or a word of it. */
export type BrowserDownloadWord = 'file-received' | 'excel-not-readable' | 'pdf-not-readable' | 'kind-not-readable' | 'too-large' | 'several-files' | 'broken-off' | 'came-but-not-received-in-time'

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
  /** The AI presses, or waits for what its press brings: one file may come, for `openMs`, also while the AI thinks. */
  open(): void
  /** The AI does something else, or the window is no longer the run's: nothing comes any more. The word for one that had come and nobody waited for, null when none had. */
  close(): BrowserDownloadWord | null
  /** A download starts on `page`: true when it is taken (its place on disk is set); `allowed` = an address of the operated site. */
  take(item: ArrivingFile, page: string, allowed: (url: string) => boolean): boolean
  /** Waits for one that came and hands it over while the window is `still` the run's; what became of it (the press is then over), null when none came. */
  settled(signal: AbortSignal, still: () => boolean): Promise<BrowserDownloadWord | null>
}
