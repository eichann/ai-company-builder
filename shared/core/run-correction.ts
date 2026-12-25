/**
 * 「直す」 of a set an AI run prepared (server/src/services/prepared-press.ts): a correction is a run of its own that names the
 * run it corrects. What the AI says it could not correct (「直っていない所」) is kept with that run as short lines, read by its
 * person only and never logged.
 */

/** At most this many lines, each at most this long: the stored text stays small whatever the AI hands in. */
export const CORRECTION_LEFT_MAX = 10
export const CORRECTION_LEFT_LINE_MAX = 200

/** A set corrected once (or being corrected) is never pressed, nor corrected again: the newer one is. */
export const SET_CORRECTED = { error: 'この内容は、もう直し始めています。新しい方を開いてください', code: 'SET_CORRECTED' } as const
/** Said first whenever a correction was stopped before the AI finished it: some of it may be corrected and some not. */
export const CORRECTION_STOPPED_LINE = '途中で止めました。全部は直っていないかもしれません'
/** Said when a correction ended with nothing changed and nothing said to be left: what was asked may not have been done. */
export const CORRECTION_NOTHING_LINE = '変わった所が見つかりませんでした。直したかった所が、そのまま残っているかもしれません'
/** Said when what the correction asked for again is another member's request (one pending create per source): only they may change it. Not named here: the request's own card says who. */
export const OTHERS_REQUEST_LINE = 'この件のお願いは、ほかの人が先に出しています。直すには、その人に頼んでください'

/** One line of what a prepared thing says: its label, its words, and what tells two lines apart when the words alone do not (a file's fingerprint). */
export interface PressLine { label: string; text: string; same: string }

/** The lines that differ, in the order they are now, then those no longer there. Lines still there word for word are left out first, wherever they are; the rest of one label pair up in order. */
export function changedLines(before: readonly PressLine[], after: readonly PressLine[]): Array<{ label: string; before: string | null; after: string | null }> {
  const rest = [...before]
  const moved: PressLine[] = []
  for (const line of after) {
    const at = rest.findIndex(x => x.label === line.label && x.same === line.same)
    if (at >= 0) rest.splice(at, 1)
    else moved.push(line)
  }
  const out: Array<{ label: string; before: string | null; after: string | null }> = []
  for (const line of moved) {
    const at = rest.findIndex(x => x.label === line.label)
    const old = at >= 0 ? rest.splice(at, 1)[0] : null
    // The same words, another thing (a file made again under its name): said, or the two would read as nothing changed.
    out.push({ label: line.label, before: old?.text ?? null, after: old?.text === line.text ? `${line.text}（名前は同じですが、中身が変わりました）` : line.text })
  }
  return [...out, ...rest.map(x => ({ label: x.label, before: x.text, after: null }))]
}

/** What is stored: the AI's lines, and whether it was stopped before the AI finished. */
export interface CorrectionLeft {
  stopped: boolean
  lines: string[]
}

const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/ // eslint-disable-line no-control-regex

/** The lines as the AI handed them in, trimmed; null when they are not such lines (nothing is cut silently). */
export function parseCorrectionLines(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > CORRECTION_LEFT_MAX) return null
  const lines: string[] = []
  for (const x of v) {
    const line = typeof x === 'string' ? x.normalize('NFC').trim() : ''
    if (line === '' || line.length > CORRECTION_LEFT_LINE_MAX || CONTROL.test(line)) return null
    lines.push(line)
  }
  return lines
}

export function storedCorrectionLeft(left: CorrectionLeft): string {
  return JSON.stringify({ stopped: left.stopped, lines: left.lines })
}

/**
 * The lines a person reads. A stored text this build cannot read counts as stopped: it is said that something may be left,
 * never that nothing is. Null (never written): nothing was said to be left.
 */
export function correctionLeftLines(stored: string | null): string[] {
  if (stored === null) return []
  try {
    const v = JSON.parse(stored) as { stopped?: unknown; lines?: unknown }
    const lines = parseCorrectionLines(v?.lines)
    if (lines !== null && typeof v.stopped === 'boolean') return v.stopped ? [CORRECTION_STOPPED_LINE, ...lines] : lines
  } catch { /* said below */ }
  return [CORRECTION_STOPPED_LINE]
}
