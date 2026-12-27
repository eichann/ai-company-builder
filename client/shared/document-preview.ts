// A document of another app (Word, Excel) shown to be read only: what main hands to the screen, and which names it does.

/**
 * The kinds shown, each because what comes out was compared with what is in the file (2026-12-27). PowerPoint is not one:
 * macOS writes the wrong picture on a slide without a word. Nor is a document that carries macros by its name.
 */
const KINDS = ['docx', 'doc', 'xlsx'] as const
export type PreviewedKind = (typeof KINDS)[number]

export function previewedKind(name: string): PreviewedKind | null {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return KINDS.find(kind => kind === ext) ?? null
}

/** A sheet is drawn this far and no further, without a word (macOS's own limit; document-preview-mac.test.ts asks it every night). */
export const SHEET_SHOWN = Object.freeze({ rows: 4096, columns: 256 })

/** What a sheet holds that its picture may not show; null when the file could not be read for it. */
export interface SheetExtent {
  /** The last row and column (from 1) with something in it. */
  lastRow: number
  lastColumn: number
  /** A formula was saved without its result: its cell looks empty. */
  blankResults: boolean
}

/** What a letter holds that its drawing does not show, or shows as if it were settled; null when it could not be read for it. */
export interface LetterFacts {
  /** Changes not yet accepted: words added look like any other, words taken out are not drawn. */
  tracked: boolean
  comments: boolean
  /** Footnotes or endnotes. */
  notes: boolean
  /** Cells joined downwards: drawn as cells of their own, the lower ones empty. */
  joinedDown: boolean
  /** Words of the document that are nowhere in the drawing. */
  wordsMissing: boolean
  /** More pictures, charts or diagrams than the drawing has a place for. */
  picturesMissing: boolean
  /** Signs of a sign font (a ticked box of Wingdings): drawn as the letter behind them. */
  signs: boolean
}

export interface PreviewPart {
  /** A sheet's name; absent for a document of one part. */
  name?: string
  /** Someone else's markup, as it came: only for a closed frame, after cleaning. Pictures are written into it. */
  html: string
  /** For a sheet. */
  extent?: SheetExtent | null
  /** For a letter. */
  letter?: LetterFacts | null
}

/** `none`: it cannot be shown here (the kind, this computer, a broken or a very large file). */
export type DocumentPreviewResult = { ok: true; kind: PreviewedKind; parts: PreviewPart[] } | { ok: false; reason: 'none' }
