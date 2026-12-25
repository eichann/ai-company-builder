// What the member gave in a consultation, by their own hand: the words they sent, and a copy of each table they put into the
// message or named in it, taken when they sent it. A list whose write is theirs to send lets one press stand only for rows
// that stand here (shared/own-rows.ts); the AI has no way to write into it, and names nothing to copy.
//
// - Only a turn with the member's own words (`OwnWords`, main's marks) says anything here.
// - A table is copied only as it was before the consultation began, and never one an AI made: what changed since may be the
//   AI's doing. The first copy stays; putting the file in again does not take it anew (nothing would tell whose change it was).
// - Kept in memory for this app run: the values are the member's work. After the app was opened again nothing can be shown
//   to be theirs, and the card says so in one sentence.
import type { ListTable } from '../../../shared/browser-list'
import { namesFile, rowsBesideCopy, type RowsBesideCopy } from '../../../shared/own-rows'
import { normalizeRepoPath, pathKey } from '../../../../shared/core/paths'
import type { RunAttachments } from './attach-files'

/** A message of the member's: `files` as the app's window sent them, `began`: when this app run saw the consultation begin (null: before). */
export interface MemberMessage { companyId: string; conversationId: string | null; companyRoot: string | null; texts: readonly string[]; files: readonly string[]; began: number | null }

interface Given { texts: string[]; copies: Map<string, ListTable>; reading: Promise<void> }

const TABLE_RE = /\.(?:csv|tsv)$/i
const LIMITS = { consultations: 100, texts: 200, filesPerMessage: 5 }

export interface MemberGivenDeps {
  files: (companyId: string, companyRoot: string | null) => Pick<RunAttachments, 'prepare' | 'dispose'>
  readTable: (bytes: Uint8Array) => { ok: true; table: ListTable } | { ok: false }
  /** The consultation whose AI made this file (a company path), as far as this app run knows. */
  makerOf: (companyId: string, companyPath: string) => string | null
  /** The company folder's tables by their paths, or null when they cannot all be told. */
  tables: (companyRoot: string) => Promise<readonly string[] | null>
}

export function createMemberGiven(deps: MemberGivenDeps) {
  const all = new Map<string, Given>()
  const keyOf = (companyId: string, conversationId: string) => JSON.stringify([companyId, conversationId])

  async function copy(to: Given, m: MemberMessage, companyPath: string): Promise<void> {
    const key = pathKey(companyPath)
    if (m.began === null || to.copies.has(key) || deps.makerOf(m.companyId, companyPath) !== null) return
    const files = deps.files(m.companyId, m.companyRoot)
    try {
      const got = await files.prepare(companyPath)
      const changed = got.ok ? Date.parse(got.prepared.file.modified) : NaN
      if (!got.ok || !Number.isFinite(changed) || changed >= m.began) return
      const read = deps.readTable(got.prepared.file.bytes)
      if (read.ok) to.copies.set(key, read.table)
    } finally {
      await files.dispose()
    }
  }

  async function take(to: Given, m: MemberMessage): Promise<void> {
    const root = m.companyRoot
    if (root === null) return
    const inside = (p: string) => normalizeRepoPath(p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p)
    const put = m.files.map(inside).filter((p): p is string => p !== null && TABLE_RE.test(p))
    const text = m.texts.join('\n')
    // Two files of one name: which one they mean is not for the app to guess.
    const named = /\.(?:csv|tsv)/i.test(text) ? (await deps.tables(root) ?? []).filter(p => namesFile(text, p)) : []
    const one = named.filter(p => named.filter(x => pathKey(x.split('/').at(-1) ?? '') === pathKey(p.split('/').at(-1) ?? '')).length === 1)
    for (const p of [...new Set([...put, ...one])].slice(0, LIMITS.filesPerMessage)) await copy(to, m, p).catch(() => { /* not theirs for sure */ })
  }

  return {
    /** The member sent a message themselves; called before the AI's turn on it. */
    said(m: MemberMessage): void {
      if (m.conversationId === null) return
      const key = keyOf(m.companyId, m.conversationId)
      const given = all.get(key) ?? { texts: [], copies: new Map(), reading: Promise.resolve() }
      all.delete(key)
      all.set(key, given)
      if (all.size > LIMITS.consultations) all.delete(all.keys().next().value as string)
      given.texts = [...given.texts, ...m.texts].slice(-LIMITS.texts)
      given.reading = given.reading.then(() => take(given, m)).catch(() => {})
    },

    /** The member's words in this consultation, and the rows of the file's table that stand in the copy of it (none: no copy). */
    async of(companyId: string, conversationId: string | null, companyPath: string, table: ListTable): Promise<{ texts: readonly string[] } & Partial<RowsBesideCopy>> {
      const given = conversationId === null ? undefined : all.get(keyOf(companyId, conversationId))
      await given?.reading
      const mine = given?.copies.get(pathKey(companyPath))
      return { texts: given?.texts ?? [], ...(mine ? rowsBesideCopy(mine, table) : {}) }
    },
  }
}
export type MemberGiven = ReturnType<typeof createMemberGiven>
