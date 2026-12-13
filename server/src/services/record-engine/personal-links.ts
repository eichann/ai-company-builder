/**
 * A link into a `.personal/` folder, and a link to a file of a member's PC (`local:`), is its maker's
 * alone (records.md "Links into .personal/", "Drive and PC file links"): the ledger
 * keeps a file link's whole target list (`links.<name>`, a JSON array of targets), so 経緯 and a
 * replay leave out those targets someone else linked — and an entry that then says nothing (another
 * member's 「ファイルをつなぎました」 of such a file) is left out too. The same scrub keeps them out of
 * the entry a link change or an undo answers.
 *
 * Every other target follows what the record's detail shows (records.md "Links in 経緯 and
 * versions"): a company file only when the reader reads it now, a linked record only when they read
 * it now and the record may reach it (`linkAllowed`) — so 経緯, a version and the entry a change
 * answers never name a record id or a file path the detail would hide. A Drive file is kept (every
 * reader's, records.md "Drive and PC file links").
 */
import { fileLinkKind, isOwnOnlyLinkTarget, fileLinkShown, localLinkOwner, RECORD_ID_RE } from '../../../shared/core/records'
import type { LedgerEntry, LedgerValue } from '../../../shared/core/record-ledger'
import type { RecordAccessRow, RecordLinkRow, RecordRepository } from '../../ports/records'
import { linkAllowed, type RecordReader } from '../record-access'

/** Which link targets a reader is shown in a record's ledger. */
export interface LinkShown {
  /** A file target (company path, `.personal/` path, Drive or PC file). */
  file(target: string): boolean
  /** A linked record's id. */
  record(id: string): boolean
}

/**
 * What `viewerId` (reading through `reader`) is shown of `source`'s link targets now: the
 * `.personal/` and PC files they may see (`personalPathsSeen`), company files they read, Drive files,
 * and records they read that `source` may reach — the detail's rule (services/records.ts `readDetail`).
 */
export function linksShown(viewerId: string, source: RecordAccessRow, entries: readonly LedgerEntry[], links: readonly RecordLinkRow[], reader: RecordReader, records: RecordRepository): LinkShown {
  const seen = personalPathsSeen(viewerId, source, entries, links)
  const known = new Map<string, boolean>()
  return {
    file(target) {
      if (isOwnOnlyLinkTarget(target)) return seen.has(target)
      return fileLinkKind(target) === 'drive' || reader.file(target)
    },
    record(id) {
      let shown = known.get(id)
      if (shown === undefined) {
        const t = RECORD_ID_RE.test(id) ? records.byIds([id])[0] : undefined
        shown = t !== undefined && linkAllowed(source, t) && reader.record(t)
        known.set(id, shown)
      }
      return shown
    },
  }
}

/** A record link's targets as the ledger keeps them (ids joined with commas), else null. */
function recordIds(value: LedgerValue): string[] | null {
  if (typeof value !== 'string' || value === '' || value.startsWith('[')) return null
  const ids = value.split(',')
  return ids.every(id => RECORD_ID_RE.test(id)) ? ids : null
}

function paths(value: LedgerValue): string[] | null {
  if (typeof value !== 'string' || !value.startsWith('[')) return null
  try {
    const v: unknown = JSON.parse(value)
    return Array.isArray(v) && v.every(p => typeof p === 'string') ? v as string[] : null
  } catch {
    return null
  }
}

/** The `.personal/` paths `viewerId` may see in this record's ledger: the ones they linked. */
export function personalPathsSeen(viewerId: string, source: { personalOwner: string | null }, entries: readonly LedgerEntry[], links: readonly RecordLinkRow[]): Set<string> {
  const seen = new Set(links.filter(l => l.targetPath !== null && isOwnOnlyLinkTarget(l.targetPath) && fileLinkShown(viewerId, source, l)).map(l => l.targetPath as string))
  for (const e of entries) {
    for (const c of e.changes) {
      if (!c.field.startsWith('links.')) continue
      // A PC's file is seen by its owner alone, whoever's entry names it.
      for (const p of [...(paths(c.before) ?? []), ...(paths(c.after) ?? [])]) {
        if (fileLinkKind(p) === 'local' && localLinkOwner(p) === viewerId) seen.add(p)
      }
      if (e.actorId !== viewerId) continue
      const before = paths(c.before) ?? []
      for (const p of paths(c.after) ?? []) if (isOwnOnlyLinkTarget(p) && fileLinkKind(p) !== 'local' && !before.includes(p)) seen.add(p)
    }
  }
  return seen
}

/** A `links.*` value without the targets not `shown` (null when none is left). */
export function scrubLinkValue(value: LedgerValue, shown: LinkShown): LedgerValue {
  const list = paths(value)
  if (list) {
    const kept = list.filter(p => shown.file(p))
    if (kept.length === list.length) return value
    return kept.length > 0 ? JSON.stringify(kept) : null
  }
  const ids = recordIds(value)
  if (!ids) return value
  const kept = ids.filter(id => shown.record(id))
  if (kept.length === ids.length) return value
  return kept.length > 0 ? kept.join(',') : null
}

/** The entries as the reader of `shown` may see them; an entry left saying nothing is left out. */
export function scrubLedger<E extends LedgerEntry>(entries: readonly E[], shown: LinkShown): E[] {
  return entries.flatMap(e => {
    let touched = false
    const changes = e.changes.map(c => {
      if (!c.field.startsWith('links.')) return c
      const before = scrubLinkValue(c.before, shown)
      const after = scrubLinkValue(c.after, shown)
      if (before !== c.before || after !== c.after) touched = true
      return { ...c, before, after }
    })
    if (!touched) return [e]
    const left = changes.filter(c => !c.field.startsWith('links.') || c.before !== c.after)
    return left.length === 0 ? [] : [{ ...e, changes: left }]
  })
}

/** Whether an entry adds or removes a link target the reader of `shown` is not shown (undo refuses it as not there). */
export function movesHiddenTarget(entry: LedgerEntry, shown: LinkShown): boolean {
  return entry.changes.some(c => {
    if (!c.field.startsWith('links.')) return false
    const files = (paths(c.before) ?? []).length > 0 || (paths(c.after) ?? []).length > 0
    const list = (v: LedgerValue) => (files ? paths(v) : recordIds(v)) ?? []
    const before = list(c.before)
    const after = list(c.after)
    const moved = [...before.filter(t => !after.includes(t)), ...after.filter(t => !before.includes(t))]
    return moved.some(t => (files ? !shown.file(t) : !shown.record(t)))
  })
}
