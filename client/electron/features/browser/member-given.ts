// What the member gave in a consultation, by their own hand: the words they sent, and a copy of each table they put into the
// message (a file dropped on the input), taken when they sent it. A list whose write is theirs to send lets one press stand
// only for rows that stand here (shared/own-rows.ts); the AI has no way to write into it, and names nothing to copy.
//
// - Only a turn with the member's own words (`OwnWords`, main's marks) says anything here.
// - A table's name in their words gives no copy: nobody here can say who made a file (an earlier app run, a script), so the
//   hand that puts it in is what makes it theirs. One an AI is known to have made counts only in another consultation than
//   that AI's, and the card says who made it.
// - A table is copied only as it was before the consultation began: what changed since may be the AI's doing. The first copy
//   stays; putting the file in again does not take it anew (nothing would tell whose change it was).
// - Kept in memory for this app run: the values are the member's work. After the app was opened again nothing can be shown
//   to be theirs, and the card says so in one sentence.
import type { ListTable } from '../../../shared/browser-list'
import { rowsBesideCopy, type RowsBesideCopy } from '../../../shared/own-rows'
import { normalizeRepoPath, pathKey } from '../../../../shared/core/paths'
import type { RunAttachments } from './attach-files'

/** A message of the member's: `files` as the app's window sent them, `began`: when this app run saw the consultation begin (null: before). */
export interface MemberMessage { companyId: string; conversationId: string | null; companyRoot: string | null; texts: readonly string[]; files: readonly string[]; began: number | null }

/** What a list is told of its table (`own` absent: no copy). `byAi`: the member gave it by hand, and an AI made it. */
export type MemberRows = { texts: readonly string[]; byAi?: true; why?: NoCopy } & Partial<RowsBesideCopy>

interface Given { texts: string[]; copies: Map<string, { table: ListTable; byAi: boolean }>; began: number | null; reading: Promise<void> }
/** Why there is no copy of a table, where the app can tell. */
export type NoCopy = 'by-ai' | 'saved-since' | 'not-put-in'

const TABLE_RE = /\.(?:csv|tsv)$/i
const LIMITS = { consultations: 100, texts: 200, filesPerMessage: 5 }

export interface MemberGivenDeps {
  files: (companyId: string, companyRoot: string | null) => Pick<RunAttachments, 'prepare' | 'dispose'>
  readTable: (bytes: Uint8Array) => { ok: true; table: ListTable } | { ok: false }
  /** The consultation whose AI made this file (a company path), as far as this app run knows. */
  makerOf: (companyId: string, companyPath: string) => string | null
}

/** When a file last changed: of the time a program may set back, and the one the system keeps of any change, the later. */
const touchedAt = (file: { modified: string; changed?: string }) => Math.max(Date.parse(file.modified), Date.parse(file.changed ?? ''))

export function createMemberGiven(deps: MemberGivenDeps) {
  const all = new Map<string, Given>()
  const keyOf = (companyId: string, conversationId: string) => JSON.stringify([companyId, conversationId])

  async function copy(to: Given, m: MemberMessage, companyPath: string): Promise<void> {
    const key = pathKey(companyPath)
    const maker = deps.makerOf(m.companyId, companyPath)
    if (m.began === null || to.copies.has(key) || (maker !== null && maker === m.conversationId)) return
    const files = deps.files(m.companyId, m.companyRoot)
    try {
      const got = await files.prepare(companyPath)
      const changed = got.ok ? touchedAt(got.prepared.file) : NaN
      if (!got.ok || !Number.isFinite(changed) || changed >= m.began) return
      const read = deps.readTable(got.prepared.file.bytes)
      if (read.ok) to.copies.set(key, { table: read.table, byAi: maker !== null })
    } finally {
      await files.dispose()
    }
  }

  async function take(to: Given, m: MemberMessage): Promise<void> {
    const root = m.companyRoot
    if (root === null) return
    const inside = (p: string) => normalizeRepoPath(p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p)
    const put = m.files.map(inside).filter((p): p is string => p !== null && TABLE_RE.test(p))
    for (const p of [...new Set(put)].slice(0, LIMITS.filesPerMessage)) await copy(to, m, p).catch(() => { /* not theirs for sure */ })
  }

  return {
    /** The member sent a message themselves; called before the AI's turn on it. */
    said(m: MemberMessage): void {
      if (m.conversationId === null) return
      const key = keyOf(m.companyId, m.conversationId)
      const given = all.get(key) ?? { texts: [], copies: new Map(), began: m.began, reading: Promise.resolve() }
      all.delete(key)
      all.set(key, given)
      if (all.size > LIMITS.consultations) all.delete(all.keys().next().value as string)
      given.texts = [...given.texts, ...m.texts].slice(-LIMITS.texts)
      given.reading = given.reading.then(() => take(given, m)).catch(() => {})
    },

    /** The member's words in this consultation, and the rows of the file's table that stand in the copy of it, or why there is none. */
    async of(companyId: string, conversationId: string | null, file: { path: string; modified: string; changed?: string; table: ListTable }): Promise<MemberRows> {
      const given = conversationId === null ? undefined : all.get(keyOf(companyId, conversationId))
      await given?.reading
      const texts = given?.texts ?? []
      const mine = given?.copies.get(pathKey(file.path))
      if (mine) return { texts, ...rowsBesideCopy(mine.table, file.table), ...(mine.byAi ? { byAi: true as const } : {}) }
      // Unknown when it began (a consultation of an earlier app run): putting the table in would give no copy either.
      const touched = touchedAt(file)
      const why: NoCopy | null = conversationId !== null && deps.makerOf(companyId, file.path) === conversationId ? 'by-ai'
        : given?.began == null || !Number.isFinite(touched) ? null : touched >= given.began ? 'saved-since' : 'not-put-in'
      return { texts, ...(why ? { why } : {}) }
    },

    /** Sign-out: nothing of the previous account stays. */
    clear(): void { all.clear() },
  }
}
export type MemberGiven = ReturnType<typeof createMemberGiven>
