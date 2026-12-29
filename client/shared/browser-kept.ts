/**
 * How a file the app keeps for a later step is named (features/browser/keep-received.ts): a reference, not a path. It
 * opens nothing by itself: only the app's own attaching and the plugins' programs read what it names.
 */
export const KEPT_REF_PREFIX = 'acb-kept:'
export const isKeptRef = (value: string): boolean => value.startsWith(KEPT_REF_PREFIX)

export interface KeptFile {
  /** The app's own name of it, the whole reference's end. */
  name: string
  bytes: Uint8Array
  modified: string
  /** The site it came from; 'made' for what a program made of such files. */
  host: string
}

/** The kept file a reference names, for this member's company now; else why not. */
export type KeptReader = (ref: string, maxBytes: number) => Promise<KeptFile | 'not-file' | 'too-large'>
