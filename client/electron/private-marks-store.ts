/**
 * The private-read mark kept with each consultation on this PC (private-read-guard.ts; owner decision 2026-12-17): a
 * consultation that read a private folder stays marked after the app restarts or its tab is closed, and the
 * consultations whose words the app put into it (とまり's hand-off) stay named after とまり's own record is cleared
 * (「全部忘れる」). One small file per person × company, ids only (no title, no words).
 *
 * Fails closed: a file that cannot be read makes `read` throw (chat-server.ts counts that as a source not known —
 * marked for a member who may read a private folder), and is never overwritten (`mark` throws too, the mark stays in
 * memory). Ids are kept until the file is deleted with the app's data; a deleted consultation's id is harmless.
 */
import fs from 'node:fs'
import path from 'node:path'
import { atomicWrite } from './chat-history-store'

export interface PrivateMarks {
  /** What is kept for one consultation. Throws when it cannot be known (unreadable file, nobody signed in). */
  read(companyId: string, conversationId: string): { marked: boolean; from: string[] }
  /** Keeps the mark (once; a mark is never taken off). Throws when it could not be written. */
  mark(companyId: string, conversationId: string): void
  /** Keeps that `source`'s words were put into the consultation. Throws when it could not be written. */
  addSource(companyId: string, conversationId: string, source: string): void
}

interface Kept { version: 1; marked: string[]; from: Record<string, string[]> }

const ID_RE = /^[A-Za-z0-9_:-]{1,200}$/
/** At most this many sources per consultation (a hand-off names one; more is not expected). */
const SOURCES_PER_CONSULTATION = 50

export function createPrivateMarksStore(deps: { dir: () => string; userId: () => string | null }): PrivateMarks {
  const cache = new Map<string, Kept>()

  function fileOf(companyId: string): string {
    const userId = deps.userId()
    if (!userId || !ID_RE.test(userId)) throw new Error('private marks: nobody signed in')
    if (!ID_RE.test(companyId)) throw new Error('private marks: bad company id')
    return path.join(deps.dir(), userId, `${companyId}.json`)
  }

  function load(file: string): Kept {
    const cached = cache.get(file)
    if (cached) return cached
    let raw: string
    try { raw = fs.readFileSync(file, 'utf8') } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      const empty: Kept = { version: 1, marked: [], from: {} }
      cache.set(file, empty)
      return empty
    }
    // Whole or not at all: a file not exactly of this shape is never read in part (nor written over).
    const data = JSON.parse(raw) as Partial<Kept>
    const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every(id => typeof id === 'string' && ID_RE.test(id))
    if (data?.version !== 1 || !ids(data.marked) || !data.from || typeof data.from !== 'object' || Array.isArray(data.from)
      || !Object.entries(data.from).every(([id, sources]) => ID_RE.test(id) && ids(sources))) throw new Error('private marks: unreadable file')
    const kept: Kept = { version: 1, marked: [...data.marked], from: Object.fromEntries(Object.entries(data.from).map(([id, sources]) => [id, [...sources]])) }
    cache.set(file, kept)
    return kept
  }

  function write(file: string, next: Kept): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    atomicWrite(file, JSON.stringify(next))
    cache.set(file, next)
  }

  const validId = (id: string) => { if (!ID_RE.test(id)) throw new Error('private marks: bad consultation id') }

  return {
    read(companyId, conversationId) {
      validId(conversationId)
      const kept = load(fileOf(companyId))
      return { marked: kept.marked.includes(conversationId), from: [...(kept.from[conversationId] ?? [])] }
    },
    mark(companyId, conversationId) {
      validId(conversationId)
      const file = fileOf(companyId)
      const kept = load(file)
      if (kept.marked.includes(conversationId)) return
      write(file, { ...kept, marked: [...kept.marked, conversationId] })
    },
    addSource(companyId, conversationId, source) {
      validId(conversationId)
      validId(source)
      const file = fileOf(companyId)
      const kept = load(file)
      const sources = kept.from[conversationId] ?? []
      if (sources.includes(source)) return
      // More than expected: kept as a mark instead (what a source could only add to).
      if (sources.length >= SOURCES_PER_CONSULTATION) { if (!kept.marked.includes(conversationId)) write(file, { ...kept, marked: [...kept.marked, conversationId] }); return }
      write(file, { ...kept, from: { ...kept.from, [conversationId]: [...sources, source] } })
    },
  }
}
