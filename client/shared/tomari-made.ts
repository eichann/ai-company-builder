/**
 * What a handed consultation made, shown in とまり's 「頼んだこと」 (orchestrator design 2026-12-04 stage 2b, I17, I18, D-N3;
 * Codex design review 3). Pure: main records and checks (`electron/features/tomari/made.ts`), the screen draws.
 *
 * Invariants:
 * - Only the app's own records (I17): a file the chat saw a turn create (`fileCreated`), a cloud put the app's own tool
 *   reported done. An AI's words never add one. 「作ったと分かったもの」: a script's or a copy's file is not seen, and a
 *   list that could not keep everything says so (`more`).
 * - Nothing is named unless main checked it may be now (I18): a file in a private folder the member cannot read now (or
 *   when that cannot be told) is counted, never named; a cloud file is never named at all (its name is not kept), and one
 *   put from a private folder is only counted.
 * - What opens where is the app's short list: the app's own viewers for what they show, the Mac's own app only for the
 *   kinds in `TOMARI_MADE_MAC_KINDS` (documents and media; never anything that runs or points elsewhere), else nothing.
 */
import { normalizeRepoPath, pathKey } from '../../shared/core/paths'
import { RECORD_ID_RE } from '../../shared/core/records'
import { TOMARI_LIMITS, type TomariMadeCloud, type TomariMadeEntry } from './tomari-file'
import type { FullPath } from './pc-path'
import { OWN_APP_KINDS } from './own-app-files'

/** Kinds the app shows itself (the editor, the document view, the PDF and media viewers). */
export const TOMARI_MADE_APP_KINDS: ReadonlySet<string> = new Set([
  'md', 'mdx', 'txt', 'csv', 'json', 'html', 'htm', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'mp4', 'mov',
])

/**
 * Kinds opened in the Mac's default app (owner 12/04: pptx, mp4 …): documents and media only. Never an app, an installer,
 * a script, a shortcut to elsewhere (`.webloc`, `.inetloc`, `.fileloc`), a terminal file or a document that may hold
 * macros (`.xlsm`, `.docm`, `.pptm`, and the older `.doc`, `.xls`, `.ppt`, which can hold them too; Codex review).
 */
export const TOMARI_MADE_MAC_KINDS: ReadonlySet<string> = new Set([
  ...OWN_APP_KINDS, 'm4a', 'mp3', 'wav', 'aac',
])

export type TomariMadeOpens = 'app' | 'mac' | null

/** Where a file of this name opens (null: not from here). */
export function tomariMadeOpens(name: string): TomariMadeOpens {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = name.slice(dot + 1).toLowerCase()
  if (TOMARI_MADE_APP_KINDS.has(ext)) return 'app'
  if (TOMARI_MADE_MAC_KINDS.has(ext)) return 'mac'
  return null
}

/** What the screen gets for one request (main built it, I18). Item ids are `f<index>` / `c<putId>`, never a path. */
export interface TomariMadeShown {
  items: Array<
    | { id: string; kind: 'file'; path: string; opens: TomariMadeOpens }
    | { id: string; kind: 'cloud'; opens: 'cloud' }
    // A record: named by its title read with the member's permission on screen (unreadable → counted only, never named).
    | { id: string; kind: 'record'; recordId: string; opens: 'record' }
  >
  /** Made but not shown now (a private folder not readable now, not checkable, a private cloud put): counted only. */
  hidden: number
  /** Something may be missing (the cap, a write that failed). */
  more: boolean
}

export const TOMARI_MADE_WORDS = Object.freeze({
  heading: (n: number) => `作ったもの（${n}）`,
  note: 'この相談で作ったと分かったものです。',
  more: 'ほかにもあるかもしれません。',
  hidden: (n: number) => `ほかに${n}件（いま見られない場所のもの）`,
  cloud: 'Google Drive に置いたファイル',
  record: '記録',
  open: '開く',
  refused: {
    'not-shown': 'いまは開けません。',
    gone: 'ファイルが見つかりません（消されたか、移されたかもしれません）。',
    'not-here': 'この場所のファイルは、いまは開けません。',
    kind: 'この種類のファイルは、ここからは開けません。',
    failed: '開けませんでした。',
  } as Record<'not-shown' | 'gone' | 'not-here' | 'kind' | 'failed', string>,
})

/** `tomari:openMade`: opened (in the Mac's app or the browser), the app should show it (`path`), or why not. */
export type TomariMadeOpenResult =
  | { ok: true; opened: 'mac' | 'cloud' }
  | { ok: true; opened: 'app'; path: FullPath }
  | { ok: false; reason: keyof typeof TOMARI_MADE_WORDS.refused }

/** The text a press on ［開く］ is marked for (the app's, never shown or sent): the item pressed. */
export const tomariMadeOpenText = (requestId: string, itemId: string) => `tomari-made:open:${requestId}:${itemId}`

const madeCount = (e: TomariMadeEntry) => e.files.length + e.cloud.length + (e.records?.length ?? 0)

/** …and with one more record the app's records tool created (by its id; the same record again is nothing). */
export function tomariMadeWithRecord(entry: TomariMadeEntry | undefined, requestId: string, recordId: unknown): TomariMadeEntry | null {
  if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return null
  const base: TomariMadeEntry = entry ?? { requestId, files: [], cloud: [], more: false }
  if (base.records?.includes(recordId)) return null
  if (madeCount(base) >= TOMARI_LIMITS.madePerRequest) return base.more ? null : { ...base, more: true }
  return { ...base, records: [...(base.records ?? []), recordId] }
}

/** A request's record with one more made file (deduplicated as the disk folds names; past the cap: `more`). */
export function tomariMadeWithFile(entry: TomariMadeEntry | undefined, requestId: string, companyPath: string): TomariMadeEntry | null {
  const p = normalizeRepoPath(companyPath)
  if (!p || p.length > TOMARI_LIMITS.madePathChars) return null
  const base: TomariMadeEntry = entry ?? { requestId, files: [], cloud: [], more: false }
  if (base.files.some(f => pathKey(f) === pathKey(p))) return null
  if (madeCount(base) >= TOMARI_LIMITS.madePerRequest) return base.more ? null : { ...base, more: true }
  return { ...base, files: [...base.files, p] }
}

/** …and with one more cloud put (by its put; the same put again is nothing). */
export function tomariMadeWithCloud(entry: TomariMadeEntry | undefined, requestId: string, put: TomariMadeCloud): TomariMadeEntry | null {
  const base: TomariMadeEntry = entry ?? { requestId, files: [], cloud: [], more: false }
  if (base.cloud.some(c => c.putId === put.putId || c.fileId === put.fileId)) return null
  if (madeCount(base) >= TOMARI_LIMITS.madePerRequest) return base.more ? null : { ...base, more: true }
  return { ...base, cloud: [...base.cloud, put] }
}
