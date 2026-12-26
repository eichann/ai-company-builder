// What a handed consultation made, for とまり's 「頼んだこと」 (orchestrator design 2026-12-04 stage 2b, I17, I18, D-N3;
// Codex design review 3; rules client/shared/tomari-made.ts).
//
// - **Recorded when it happens, by the app** (I17): a company file a turn of the consultation created (the chat's
//   `fileCreated`) and a cloud put the app's own tool reported done (`cloudMade`), each kept for the request whose handed
//   consultation it is — and a record the app's records tool created (`recordMade`, owner 2026-12-17 B; ids only, named
//   on screen by a title read with the member's permission) —, in とまり's file of the member signed in now (`updateMade`). Nothing is read from an AI's words, and
//   a consultation とまり did not hand on records nothing.
// - **Checked again whenever it is shown or opened** (I18): the request's record is read from とまり's file (the screen
//   sends ids only), the file must be in the company folder as written and where it resolves, with no link on the way,
//   not in a folder left out on this PC, and — inside a private folder (a scope repository cloned in the company folder) —
//   in one the member reads now; otherwise it is counted, never named or opened. A cloud file is never named (no name is
//   kept), and one put from a private folder is counted only.
// - **Opened by the member's press only**, from the main window (the IPC): the app's own viewer for what it shows, the
//   Mac's default app only for `TOMARI_MADE_MAC_KINDS`, the cloud file's page built from its id by the connector
//   (`openCloud`). An OS error is never handed on (it may carry a path). Between the check and the open the file could
//   still be swapped (the open is the OS's): the press, the kinds list and the check right before keep that small.
import fs from 'fs'
import path from 'path'
import { isSameOrAncestorPath, normalizeRepoPath, pathKey } from '../../../../shared/core/paths'
import { tomariHandedSession } from '../../../shared/tomari-asked'
import { screenPath } from '../../../shared/pc-path'
import {
  tomariMadeOpens, tomariMadeWithCloud, tomariMadeWithFile, tomariMadeWithRecord, type TomariMadeOpenResult, type TomariMadeShown,
} from '../../../shared/tomari-made'
import type { TomariMadeCloud } from '../../../shared/tomari-file'
import type { TomariStore } from './store'
import { safeLog, type SafeLog } from '../../app-log'

export interface TomariMadeDeps {
  store: Pick<TomariStore, 'forSignedIn' | 'read'>
  /** T10's gate: nothing is shown or opened where とまり is not shown. */
  shown: (companyId: string) => Promise<boolean>
  /**
   * The private folders the member reads now, from an answer of the server got just now (NFC); undefined when none came
   * (offline, slow, refused): an earlier answer is never used here (access may have been taken away since).
   */
  readableNow: (companyId: string) => Promise<readonly string[] | undefined>
  /** Folders left out on this PC (company paths), for a company folder. */
  notDownloaded: (root: string) => readonly string[]
  /** The company folder as a registered root that is this company's own checkout, else null. */
  companyRoot: (companyId: string, root: string) => string | null
  /** The Mac's default app for a file; an error's text when it could not (never handed on). */
  openPath: (absPath: string) => Promise<string>
  /** The connector's page of a cloud file, built from its id; false when the id is not one. */
  openCloud: (fileId: string) => Promise<boolean>
  log?: Pick<SafeLog, 'warn'>
}

/**
 * Where a company path is now, or why it is not shown or opened. `named`: under the folder as the member opened it, the
 * name the app's own path check knows. `real`: where it resolved (another spelling, when that folder is reached by a link).
 */
type Placed = { ok: true; named: string; real: string } | { ok: false; why: 'gone' | 'not-here' }

export function createTomariMade(deps: TomariMadeDeps) {
  const log = deps.log ?? safeLog

  /** The handed request a consultation belongs to, for the member signed in now (null: not one とまり handed on). */
  function requestOf(companyId: string, conversationId: string): { handle: NonNullable<ReturnType<TomariStore['forSignedIn']>>; requestId: string } | null {
    const handle = deps.store.forSignedIn(companyId)
    const view = handle?.read()
    const request = view?.state.requests.find(r => tomariHandedSession(r.handoff) === conversationId)
    return handle && request && !view?.readOnly ? { handle, requestId: request.id } : null
  }

  /**
   * I18 for one company path: in the company folder as written and where it resolves, no link on the way, a regular
   * file, not left out here, and inside a private folder only one the member reads now (`readable`; unknown → not).
   */
  function place(root: string, companyPath: string, readable: readonly string[] | undefined, notDownloaded: readonly string[]): Placed {
    const rel = normalizeRepoPath(companyPath)
    if (!rel) return { ok: false, why: 'not-here' }
    if (notDownloaded.some(f => isSameOrAncestorPath(pathKey(f), pathKey(rel)))) return { ok: false, why: 'not-here' }
    const segs = rel.split('/')
    let at = root
    /** Every private folder on the way (they may sit in one another): each must be one the member reads now. */
    const privateFolders: string[] = []
    for (let i = 0; i < segs.length; i++) {
      at = path.join(at, segs[i])
      let st: fs.Stats
      try { st = fs.lstatSync(at) } catch { return { ok: false, why: 'gone' } }
      if (st.isSymbolicLink()) return { ok: false, why: 'not-here' }
      if (i < segs.length - 1) {
        if (!st.isDirectory()) return { ok: false, why: 'gone' }
        // A private folder is a scope repository cloned inside the company folder: its own `.git`.
        if (fs.existsSync(path.join(at, '.git'))) privateFolders.push(segs.slice(0, i + 1).join('/'))
      } else if (!st.isFile()) return { ok: false, why: 'not-here' }
    }
    const reads = new Set((readable ?? []).map(f => pathKey(f.normalize('NFC'))))
    if (privateFolders.some(f => !reads.has(pathKey(f)))) return { ok: false, why: 'not-here' }
    try {
      const realRoot = fs.realpathSync.native(root)
      const real = fs.realpathSync.native(at)
      if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return { ok: false, why: 'not-here' }
      // Another app opens where it resolved when checked (a name swapped for a link afterwards is not followed).
      return { ok: true, named: at, real }
    } catch { return { ok: false, why: 'gone' } }
  }

  async function readableNow(companyId: string): Promise<readonly string[] | undefined> {
    try { return await deps.readableNow(companyId) } catch { return undefined }
  }

  return {
    /** The chat saw a turn of `conversationId` create this company file (`ChatServerConfig.fileCreated`). */
    fileMade(companyId: string, conversationId: string, companyPath: string): void {
      const at = requestOf(companyId, conversationId)
      if (!at) return
      // Nothing new (known already) or not written: either way the list says only what it holds (「作ったと分かったもの」).
      at.handle.updateMade(at.requestId, prev => tomariMadeWithFile(prev, at.requestId, companyPath))
    },

    /** The app's own cloud tool put a file for `conversationId`, done (never an update of one it put before). */
    cloudMade(companyId: string, conversationId: string, put: TomariMadeCloud): void {
      const at = requestOf(companyId, conversationId)
      if (at) at.handle.updateMade(at.requestId, prev => tomariMadeWithCloud(prev, at.requestId, put))
    },

    /** The app's records tool created this record in `conversationId` (`ChatServerConfig.recordMade`; owner 2026-12-17 B). */
    recordMade(companyId: string, conversationId: string, recordId: unknown): void {
      const at = requestOf(companyId, conversationId)
      if (at) at.handle.updateMade(at.requestId, prev => tomariMadeWithRecord(prev, at.requestId, recordId))
    },

    /** What each request made, as it may be shown now (I18), for the company folder `root` the screen has open. */
    async shownFor(companyId: string, root: string): Promise<Record<string, TomariMadeShown>> {
      const companyRoot = deps.companyRoot(companyId, root)
      const view = deps.store.read(companyId)
      if (!view || view.state.made.length === 0) return {}
      const readable = await readableNow(companyId)
      let notDownloaded: readonly string[] = []
      try { notDownloaded = companyRoot ? deps.notDownloaded(companyRoot) : [] } catch { notDownloaded = [] }
      const out: Record<string, TomariMadeShown> = {}
      for (const m of view.state.made) {
        const items: TomariMadeShown['items'] = []
        let hidden = 0
        m.files.forEach((f, i) => {
          const placed = companyRoot ? place(companyRoot, f, readable, notDownloaded) : { ok: false as const, why: 'not-here' as const }
          if (placed.ok) items.push({ id: `f${i}`, kind: 'file', path: normalizeRepoPath(f)!, opens: tomariMadeOpens(f) })
          // One gone from disk is not counted as hidden: it is not there any more.
          else if (placed.why === 'not-here') hidden++
        })
        for (const c of m.cloud) {
          if (c.fromPrivate) hidden++
          else items.push({ id: `c${c.putId}`, kind: 'cloud', opens: 'cloud' })
        }
        // Records by id: the screen reads their titles with the member's permission (one it cannot read is counted only).
        for (const recordId of m.records ?? []) items.push({ id: `r${recordId}`, kind: 'record', recordId, opens: 'record' })
        if (items.length > 0 || hidden > 0 || m.more) out[m.requestId] = { items, hidden, more: m.more }
      }
      return out
    },

    /** The member pressed ［開く］ on one made item (ids only; everything is read and checked again here). */
    async open(companyId: string, root: string, requestId: string, itemId: string): Promise<TomariMadeOpenResult> {
      if (!(await deps.shown(companyId).catch(() => false))) return { ok: false, reason: 'not-shown' }
      const entry = deps.store.read(companyId)?.state.made.find(m => m.requestId === requestId)
      if (!entry) return { ok: false, reason: 'gone' }
      if (itemId.startsWith('c')) {
        const cloud = entry.cloud.find(c => `c${c.putId}` === itemId)
        if (!cloud) return { ok: false, reason: 'gone' }
        if (cloud.fromPrivate) return { ok: false, reason: 'not-here' }
        return (await deps.openCloud(cloud.fileId).catch(() => false)) ? { ok: true, opened: 'cloud' } : { ok: false, reason: 'failed' }
      }
      const index = /^f(\d{1,3})$/.exec(itemId)
      const file = index ? entry.files[Number(index[1])] : undefined
      const companyRoot = deps.companyRoot(companyId, root)
      if (!file || !companyRoot) return { ok: false, reason: file ? 'not-here' : 'gone' }
      const opens = tomariMadeOpens(file)
      if (!opens) return { ok: false, reason: 'kind' }
      let notDownloaded: readonly string[] = []
      try { notDownloaded = deps.notDownloaded(companyRoot) } catch { notDownloaded = [] }
      const placed = place(companyRoot, file, await readableNow(companyId), notDownloaded)
      if (!placed.ok) return { ok: false, reason: placed.why }
      if (opens === 'app') return { ok: true, opened: 'app', path: screenPath(placed.named) }
      const problem = await deps.openPath(placed.real).catch(() => 'failed')
      if (problem) { log.warn('[tomari] a made file did not open in its app'); return { ok: false, reason: 'failed' } }
      return { ok: true, opened: 'mac' }
    },
  }
}

export type TomariMade = ReturnType<typeof createTomariMade>
