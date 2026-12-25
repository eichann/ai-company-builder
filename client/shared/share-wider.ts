/**
 * Showing an owner-only record (「あなただけ」) to more people (records.md "Owner-only records", "全社 is a choice"):
 * the words of the choice, which of its linked records are the member's own too, and the order the presses go in.
 * Pure: the server decides every share (who may, where, never wider than a まとまり it follows).
 */
import type { RecordKind } from './record-views'
import { ONLY_YOU } from './thing-words'

/** A department the member may show a record to: its folder as the company names it, and its name. */
export interface ShareFolder {
  folder: string
  name: string
}

/** Where it goes: a department's readers, or the whole company (said on purpose). */
export type ShareTarget = { folder: string; name: string } | { company: true }

/**
 * Whether the record card offers it, and where to: a まとまり or a 決めたこと also to 全社; a plugin's own record (one that began
 * by itself and was not pressed for) to a department, where its type says who sees it; anything else shows itself elsewhere.
 */
export function widensOnCard(record: { kind: RecordKind; personal?: true }): 'company' | 'department' | null {
  if (!record.personal) return null
  if (record.kind === 'bundle' || record.kind === 'decision') return 'company'
  return record.kind === 'other' ? 'department' : null
}

/** The words of the choice: where it goes and that it cannot be made 「あなただけ」 again. `byType`: its type may say who, of those there. */
export function shareWords(target: ShareTarget | null, byType = false): string {
  if (byType) {
    const at = target !== null && 'name' in target ? `「${target.name}」` : '選んだ先'
    return `${at}に出します。そこで、この種類の記録を見られる人に見えるようになります。あとから「${ONLY_YOU}」には戻せません。`
  }
  const where = target === null ? '出すと、選んだ先の人みんなに見えるようになります。'
    : 'company' in target ? '会社のみんなに見えるようになります。' : `「${target.name}」を見られる人みんなに見えるようになります。`
  return `${where}あとから「${ONLY_YOU}」には戻せません。`
}

/** A linked record as the card has it: its summary (`personal` only for the member's own) and its version now. */
export interface LinkedForShare {
  record?: { id: string; type: string; personal?: true }
  recordVersion?: number
}

/** The core types that may follow (what the AI makes for a まとまり): never a mail record, a meeting or a draft by one tick. */
const FOLLOWING_TYPES: ReadonlySet<string> = new Set(['task', 'decision'])

/**
 * The linked やること and 決めたこと that are the member's own alone (「あなただけ」, the server marks them only for their
 * owner), once each, with the version to share them at. Everything else is left as it is.
 */
export function ownOnlyLinked(links: readonly LinkedForShare[], self: string): Array<{ id: string; version: number }> {
  const seen = new Set<string>([self])
  const out: Array<{ id: string; version: number }> = []
  for (const l of links) {
    if (!l.record?.personal || !FOLLOWING_TYPES.has(l.record.type) || l.recordVersion === undefined || seen.has(l.record.id)) continue
    seen.add(l.record.id)
    out.push({ id: l.record.id, version: l.recordVersion })
  }
  return out
}

/** One share at a version; null = shown, else the server's words. */
export type ShareOne = (recordId: string, version: number) => Promise<string | null>

/**
 * The record first; only when it was shown, each linked one the member chose, at its own version, to the same place.
 * A linked one refused stays where it was (the server's words are kept for the first); the record stays shown.
 */
export async function shareWithLinked(self: { id: string; version: number }, linked: ReadonlyArray<{ id: string; version: number }>, share: ShareOne): Promise<{ error: string | null; shown: number; refused: number; firstRefusal: string | null }> {
  const first = await share(self.id, self.version)
  if (first !== null) return { error: first, shown: 0, refused: 0, firstRefusal: null }
  let shown = 0
  let refused = 0
  let firstRefusal: string | null = null
  for (const l of linked) {
    const failure = await share(l.id, l.version)
    if (failure === null) shown++
    else { refused++; firstRefusal ??= failure }
  }
  return { error: null, shown, refused, firstRefusal }
}
