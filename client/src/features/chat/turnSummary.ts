import type { UIMessage } from 'ai'
import { manyLine } from '../../../shared/tool-display'
import { SUBAGENT_TOOL_NAMES, toolRowOf, type ToolRow } from './toolRows'

/**
 * A finished reply's work in one line (「記録を 3 件読み、メールの下書きを 1 件作りました」; the chat UI memo of 2026-12-16,
 * item 1, owner decision: on by default). Pure: the conversation folds the reply's tool rows, its work notes (「作業メモ」)
 * and 「考えたこと」 behind this line once the reply has ended, and the member opens them with one press. While the AI
 * works nothing folds (the rows stream as before). The words are the rows' own (shared/tool-display.ts `many`): counted
 * per kind of work, never a tool's name, a path or a command.
 */

type Part = UIMessage['parts'][number]

/** Kinds of work named in the line; the rest are counted as 「ほか N 件の作業」. */
export const SUMMARY_KINDS_SHOWN = 3

export interface TurnSummary {
  /** The line, e.g. 「記録を 3 件読み、メールの下書きを 1 件作りました」. */
  line: string
  /** Tool calls folded (subagents' inner calls included). */
  tools: number
  /** Calls that did not work: said in the line, never folded away silently. */
  failed: number
  thinking: boolean
  notes: number
}

/** Every call of the reply: a subagent's inner calls instead of the subagent row (its row only when it has none). */
function workRows(rows: readonly ToolRow[]): ToolRow[] {
  const parents = new Set(rows.flatMap(row => row.parentToolCallId && row.parentToolCallId !== row.toolCallId ? [row.parentToolCallId] : []))
  return rows.filter(row => !(SUBAGENT_TOOL_NAMES.has(row.toolName) && parents.has(row.toolCallId)))
}

const didNotWork = (row: ToolRow) => !!row.failure || row.state === 'output-error'

/** 「ファイルを 3 件読みました」 → 「ファイルを 3 件読み」, to join the next phrase; null when it does not end that way. */
function joinable(phrase: string): string | null {
  return phrase.endsWith('ました') ? phrase.slice(0, -'ました'.length) : null
}

/** The calls in one sentence, kinds in the order the AI first did them. */
export function workSentence(rows: readonly ToolRow[]): string {
  const kinds = new Map<string, { row: ToolRow; n: number }>()
  for (const row of rows) {
    const kind = kinds.get(row.line.many)
    if (kind) kind.n += 1
    else kinds.set(row.line.many, { row, n: 1 })
  }
  const all = [...kinds.values()]
  const shown = all.slice(0, SUMMARY_KINDS_SHOWN).map(({ row, n }) => manyLine(row.line, n))
  const rest = all.slice(SUMMARY_KINDS_SHOWN).reduce((sum, kind) => sum + kind.n, 0)
  if (rest > 0) shown.push(`ほか ${rest} 件の作業をしました`)
  if (shown.length <= 1) return shown[0] ?? ''
  const heads = shown.slice(0, -1).map(joinable)
  // A phrase that cannot be joined (「…作りました（まだ出していません）」): the phrases are listed instead.
  if (heads.some(head => head === null)) return shown.join('／')
  return `${heads.join('、')}、${shown[shown.length - 1]}`
}

/**
 * The summary of a finished reply, or null when it has nothing to fold (an answer alone). `notes`: its work notes. The
 * line names only work that was done; every call that did not work — a subagent's own failure included, though its
 * row gives way to its inner calls — is counted apart.
 */
export function turnSummaryOf(parts: readonly Part[], notes: number): TurnSummary | null {
  const all = parts.flatMap(part => { const row = toolRowOf(part); return row ? [row] : [] })
  const rows = workRows(all)
  const failed = all.filter(didNotWork).length
  const done = rows.filter(row => !didNotWork(row) && row.state === 'output-available')
  const unfinished = rows.filter(row => !didNotWork(row) && row.state !== 'output-available').length
  const thinking = parts.some(part => part.type === 'reasoning' && !!part.text.trim())
  if (rows.length === 0 && !thinking && notes === 0) return null
  const others = [thinking ? '考えたこと' : '', notes > 0 ? `作業メモ（${notes}）` : ''].filter(Boolean).join('と')
  const base = done.length > 0 ? workSentence(done) : failed + unfinished > 0 ? '' : others
  const apart = [failed > 0 ? `うまくいかなかった作業が ${failed} 件` : '', unfinished > 0 ? `終わらなかった作業が ${unfinished} 件` : ''].filter(Boolean).join('、')
  const line = !apart ? base : base ? `${base}（${apart}あります）` : `${apart}あります`
  return { line, tools: rows.length, failed, thinking, notes }
}
