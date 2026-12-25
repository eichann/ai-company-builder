// Which rows of a table are the member's own: a list whose write is theirs to send (`confirm: person`) lets one press stand
// only for a row whose values all stand together in one place of what they themselves gave in this request. Compared by
// machine, never the AI's word for it. When unsure the answer is no: the row then goes on its own card (a look, not a refusal).
import { normalizeRepoPath, pathKey } from '../../shared/core/paths'
import { writtenByMember } from './written-values'

const cellKey = (v: string) => v.normalize('NFKC').replace(/\s+/g, ' ').trim()

/** Every value of the row in one line of the member's own words: as the cells of a pasted table, or each as a word of its own. */
export function rowWrittenBy(row: readonly string[], texts: readonly string[]): boolean {
  const cells = row.map(cellKey).filter(c => c !== '')
  if (cells.length === 0) return false
  return texts.flatMap(t => t.split(/\r\n?|\n/)).some((line) => {
    // A comma inside a number (「12,000円」) is no edge of a cell.
    const parts = line.split(/[\t、，|]|,(?!\d{3}(?!\d))|(?<!\d),/)
    const said = new Set(parts.map(cellKey))
    return cells.every(c => said.has(c) || writtenByMember(c, [line, ...parts]))
  })
}

/** What this turn's request says of files (chat-server.ts): the paths the member put in, and when their consultation began. */
export interface MemberRequest { texts: readonly string[]; files: readonly string[]; began: number | null }

/**
 * Is the file one the member gave: put into this request or named in its words, made by no consultation's AI, and last
 * changed before this consultation began (whatever changed it since may have been the AI)?
 */
export function fileGivenBy(asked: MemberRequest | null, file: { path: string; modified: string }, madeByAi: boolean, companyRoot: string | null): boolean {
  if (!asked || madeByAi || asked.began === null) return false
  const changed = Date.parse(file.modified)
  if (!Number.isFinite(changed) || changed >= asked.began) return false
  const key = (p: string) => pathKey(normalizeRepoPath(companyRoot && p.startsWith(`${companyRoot}/`) ? p.slice(companyRoot.length + 1) : p) ?? '')
  const name = cellKey(file.path.split('/').at(-1) ?? '')
  return asked.files.some(p => key(p) === key(file.path)) || (name !== '' && asked.texts.some(t => cellKey(t).includes(name)))
}
