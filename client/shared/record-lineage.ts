/**
 * 「同じ件」 (owner decision 2026-12-02, memo 62): a record's origin lineage — the records it came from and the records that
 * came from it, through links whose type says `origin: true` only (もとの連絡・もとの会議・AI が用意したもの・もとのタスク;
 * the server marks them `origin` in the detail). Filing links (まとまり・相手・files) are never followed.
 *
 * Invariants:
 * - Up and down only, never sideways: a record reached going up (an ancestor) is followed further up only, one reached going
 *   down (a descendant) further down only — two やること made from the same meeting or 連絡 are not each other's lineage.
 * - Down only through one child (independent review of #1080): a record with two or more records that came from it (a meeting
 *   with its 10 やること, and any hub a company's own type marks `origin`) is not followed down at all — pressing on the meeting
 *   opens the meeting's own consultation, never one of its やること's. With exactly one, that one is the same 件.
 * - Only what the member may read: `read` is the member's own read (session or the turn's token); the server leaves records
 *   the member cannot read out of `links`, and a record whose read fails or answers nothing is not part of it.
 * - Bounded: `LINEAGE_LIMITS` (depth per direction, reads, ids); a lineage cut by them is `complete: false`.
 * Pure: the main process (the app's press, とまり's tool) hands in the read.
 */
import { RECORD_ID_RE } from '../../shared/core/records'
import type { RecordDetail } from '../../shared/types/records'

export const LINEAGE_LIMITS = Object.freeze({ depth: 3, reads: 12, ids: 16 })

export interface RecordLineage {
  /** The start first, then ancestors and descendants as found; empty when the start could not be read. */
  ids: string[]
  /** False when a read failed or a limit cut the walk (some of the lineage may be missing). */
  complete: boolean
  /** A read failed (offline, the server's error): not knowing is not the same as nothing there. */
  failed?: true
}

type Step = 'up' | 'down'

export async function originLineage(startId: string, read: (id: string) => Promise<RecordDetail | null>, limits = LINEAGE_LIMITS): Promise<RecordLineage> {
  if (!RECORD_ID_RE.test(startId)) return { ids: [], complete: true }
  let reads = 0
  let complete = true
  let failed = false
  const readOne = async (id: string): Promise<RecordDetail | null> => {
    reads++
    try {
      const detail = await read(id)
      return detail && detail.record?.id === id ? detail : null
    } catch { complete = false; failed = true; return null }
  }
  const start = await readOne(startId)
  if (!start) return { ids: [], complete, ...(failed ? { failed: true as const } : {}) }
  // Asked for (never twice) apart from what was read: only a record read now is part of the lineage.
  const asked = new Set<string>([startId])
  const readNow = [startId]
  // Each round reads the records found in the round before, one direction each.
  let frontier: Array<{ detail: RecordDetail; step: Step | 'both'; depth: number }> = [{ detail: start, step: 'both', depth: 0 }]
  while (frontier.length > 0) {
    const next: Array<{ id: string; step: Step; depth: number }> = []
    for (const { detail, step, depth } of frontier) {
      if (depth >= limits.depth) { if (nextOf(detail, step).length > 0) complete = false; continue }
      for (const n of nextOf(detail, step)) {
        if (asked.has(n.id)) continue
        if (asked.size >= limits.ids) { complete = false; break }
        asked.add(n.id)
        next.push({ id: n.id, step: n.step, depth: depth + 1 })
      }
    }
    const room = Math.max(0, limits.reads - reads)
    if (next.length > room) complete = false
    const toRead = next.slice(0, room)
    const details = await Promise.all(toRead.map(n => readOne(n.id)))
    frontier = toRead.flatMap((n, i) => (details[i] ? [{ detail: details[i]!, step: n.step, depth: n.depth }] : []))
    readNow.push(...frontier.map(f => f.detail.record.id))
  }
  return { ids: readNow, complete, ...(failed ? { failed: true as const } : {}) }
}

/** The origin links to follow from a record: out = where it came from (up), in = what came from it (down). */
function nextOf(detail: RecordDetail, step: Step | 'both'): Array<{ id: string; step: Step }> {
  const up: Array<{ id: string; step: Step }> = []
  const down: Array<{ id: string; step: Step }> = []
  for (const link of detail.links ?? []) {
    const id = link.record?.id
    if (!link.origin || !id || !RECORD_ID_RE.test(id)) continue
    if (link.direction === 'out') up.push({ id, step: 'up' })
    else if (!down.some(d => d.id === id)) down.push({ id, step: 'down' })
  }
  return [...(step === 'down' ? [] : up), ...(step !== 'up' && down.length === 1 ? down : [])]
}
