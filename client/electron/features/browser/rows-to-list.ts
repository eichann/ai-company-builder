// `list.rows` of browser_work: the rows a site's file gave (held-rows.ts) become a list that goes into another site
// (list-work.ts). Two AIs without tools point and the app does the rest (shared/browser-rows-to-list.ts holds the rules).
//
// - No list is begun until every heading has its column and every row its answer. Whatever fails before that wrote nothing,
//   and the rows stay held to be asked for again.
// - The consultation AI hears fixed words, counts and the Skill's own headings: nothing of the table, of a reason either.
// - Every value that goes on is a cell of the held rows as it stands: no AI's answer has a place for one. So one press may
//   stand for them (list-work.ts), under the site, the hour and the dates they came from.
import type { WorkAnswered } from '../../../shared/browser-frame-writes'
import { checkedAside, narrowedTo, readRowChoice, readRowColumns, receivedOf, rowChoiceMaterial, rowColumnsMaterial, ROWS_TO_LIST_LIMITS as L, ROWS_TO_LIST_WORDS as W } from '../../../shared/browser-rows-to-list'
import type { HeldRowsStore } from './held-rows'
import { LIST_ROWS_MAX, type BrowserLists, type BrowserListStart } from './list-work'
import type { PreviewOperator } from './preview'

/** One closed question to an AI without tools; null: no answer. */
export type AskClosed = (prompt: 'row-columns' | 'row-choice', material: unknown, signal: AbortSignal, timeoutMs: number) => Promise<string | null>

export function startListFromRows(deps: {
  lists: Pick<BrowserLists, 'start' | 'asker'>
  held: Pick<HeldRowsStore, 'of'>
  ask(companyId: string): AskClosed | null
  /** YYYY-MM-DD, on this PC's clock. */
  today(): string
}) {
  return async ({ rows: name, labels, signal, ...input }: Omit<BrowserListStart, 'table' | 'columns' | 'file' | 'given' | 'still' | 'received'> & { rows: string; labels: readonly string[]; signal: AbortSignal }): Promise<WorkAnswered> => {
    const no = (words: string): WorkAnswered => ({ words, notStarted: true })
    const still = deps.lists.asker(signal)
    const rows = deps.held.of(input.companyId, input.conversationId, name)
    if (!rows) return no(W.gone)
    const ask = deps.ask(input.companyId)
    if (!ask) return no(W.notRead)
    // What was asked for when they were received, what is asked now, and the member's own limits.
    const request = [...new Set([rows.from.asked, input.task, ...input.said])].join('\n')
    const choosing = rowChoiceMaterial(rows, request, deps.today())
    if (!choosing) return no(W.tooMany(rows.rows.length))

    const pointed = await ask('row-columns', rowColumnsMaterial(rows, labels, request), signal, L.columnsMs)
    const columns = pointed === null ? null : readRowColumns(pointed, labels.length, rows.columns.length)
    if (!columns) return no(W.notRead)
    const at = columns.filter(c => c !== null)
    if (at.length < labels.length) return no(W.columnsOpen(labels.filter((_, i) => columns[i] === null)))

    const chosen = await ask('row-choice', choosing, signal, L.rowsMs)
    const choice = chosen === null ? null : readRowChoice(chosen, rows.rows.length, rows.columns.length)
    if (!choice) return no(W.notRead)
    // Gone meanwhile: another member's sign-in, another consultation, or its two hours.
    if (deps.held.of(input.companyId, input.conversationId, name) !== rows) return no(W.gone)
    const { aside, unread } = checkedAside(rows, choice, rows.from.period)
    const left = Object.keys(aside).length
    const go = rows.rows.length - left
    if (go > LIST_ROWS_MAX) return no(W.tooManyGo(go, LIST_ROWS_MAX))
    const { table, columns: placed, unused } = narrowedTo(rows, at, labels)
    const got = deps.lists.start({ ...input, still, table, columns: placed, received: { from: receivedOf(rows, choice, unread), aside, unused } })
    return got.notStarted ? got : { ...got, words: go === 0 ? W.noneGo(rows.rows.length) : left === 0 ? got.words : `${got.words}${W.aside(left)}` }
  }
}

/** `list` of browser_work, whichever way its table is named. */
export const startList = <F extends { file: string }, R extends { rows: string }>(ways: { file(input: F): Promise<WorkAnswered>; rows(input: R): Promise<WorkAnswered> }) =>
  (input: F | R): Promise<WorkAnswered> => ('rows' in input ? ways.rows(input) : ways.file(input))

/** The operator's own way of starting an AI without tools, for a question of its own outside a run. */
export function askClosedBy(deps: { aiSwitch(): boolean; stopped(companyId: string): boolean; operator(): PreviewOperator | null; cliPath(): string; parentEnv(): Readonly<Record<string, string | undefined>> }) {
  return (companyId: string): AskClosed | null => {
    const operator = deps.operator()
    if (!operator) return null
    return async (prompt, material, signal, timeoutMs) => {
      const may = () => deps.aiSwitch() && !deps.stopped(companyId) && !signal.aborted
      if (!may()) return null
      const parentEnv = deps.parentEnv()
      const cli = await operator.resolve(deps.cliPath(), parentEnv)
      if (!cli.ok || !may()) return null
      const step = await operator.step({ cli: cli.cli, model: operator.model, parentEnv, prompt, material, signal, timeoutMs })
      return step.ok && may() ? step.text : null
    }
  }
}
