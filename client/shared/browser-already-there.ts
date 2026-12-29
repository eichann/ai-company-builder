/**
 * Which rows of a table are at the site already, seen before any of them goes in: an AI without tools reads the table beside
 * the app's own copies of the pages the operator opened. What is the same thing (a number, a name and a day, a state) is the
 * AI's judgment alone: no rule about it is here. The app's part is what it knows itself: the line pointed at is its own
 * copy's, how many pages were opened, and whether anything of them was left out.
 *
 * It only ever keeps a row back: nothing it says can send one, or change a value. What it says is the person's card's alone,
 * never the consultation AI's. Pure. Removing the feature: this file, electron/features/browser/already-there.ts, `look` of
 * browse.ts and list-work.ts, and `there` of browser-list*.ts.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE } from './browser-browse'
import type { ListTable } from './browser-list'

export const ALREADY_THERE_LIMITS = Object.freeze({ ms: 120_000, chars: 120_000, line: 200, upTo: 60 })
const L = ALREADY_THERE_LIMITS

/** What the read-only operator is asked for, whatever the work is. */
export const alreadyThereTask = (task: string, after = false): string =>
  `${after ? '' : 'これから'}「${task.replace(/\s+/g, ' ').trim().slice(0, 600)}」${after ? 'をした後の確かめ' : 'をする前の下見'}。見るだけで、何も入れない・変えない。もう入っている物の一覧を開き、最初から最後のページまで順に開く。${after ? 'いま一覧が出ていても、その画面では済ませず、一覧のアドレスへ移り直してから見る。' : ''}1ページに出る件数を増やせるなら増やしてよい。値は書き出さなくてよい。一覧が見つからなければ not-found で終わる。`

export const BROWSER_ALREADY_THERE_PROMPT = [
  'あなたは、表をサイトに1行ずつ入れる前に、その行がサイトにもう入っているかを見る係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"there":[{"row":<table の行の番号>,"line":<根拠の site の行の番号>}],"all":true|false,"upTo":"<もう入っている物を、どこまで見たか。例：60件中40件まで>"}',
  'there には、同じ物がもう入っていると言い切れる行だけを入れる。中身や状態が違う行、同じ物か言い切れない行は入れない。書き方だけの違いは同じと見る。無ければ空の一覧を返す。',
  'site は、見たページの文字を順に並べた物。all は、もう入っている物を最後まで見たと site の文から言い切れる時だけ true。全部の件数の文が無くても、一覧の終わりまで開いていて、先へ進む所（次のページ、もっと見る、まだ開いていないページの番号など）が site の文に残っていなければ true。先があるのに開いていない時、件数の文と見た行の数が合わない時、一覧そのものが見当たらない時は false。期間・状態・タブ・検索の言葉などで一部だけに絞られた一覧や、先があるかどうか言い切れない時も false。',
  'upTo は、入れる人がそのまま読む。20字ほどで、アドレスや site の行の番号は書かない。件数が分からなければ空にする。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

/** The pages as the operator saw them, in order. `cut`: something of them is not here. `opened`: the lines (their places in `lines`) of the pages the operator went to itself, never of the one the window stood on. */
export interface SeenPages { lines: readonly string[]; pages: number; cut: boolean; opened: ReadonlySet<number> }

/** The copies, taken page by page: a page seen again as it was is one page. */
export function seenPages(): { add(text: string, partOnly: boolean, opened?: boolean): void; all(): SeenPages } {
  /** Each page's lines, by its text: from where, and how many. */
  const seen = new Map<string, readonly number[]>()
  const opened = new Set<number>()
  const lines: string[] = []
  let chars = 0
  let cut = false
  return {
    add(text, partOnly, went = false) {
      if (partOnly) cut = true
      const page = text.split('\n').map(l => l.replace(/\t+/g, ' | ').replace(/\s+/g, ' ').trim()).filter(l => l !== '')
      const whole = page.join('\n')
      if (page.length === 0) return
      if (!seen.has(whole)) {
        if (chars + whole.length > L.chars) { cut = true; return }
        chars += whole.length
        lines.push(`――${seen.size + 1}つ目に見たページ――`)
        seen.set(whole, page.map((_, i) => lines.length + i))
        lines.push(...page)
      }
      if (went) for (const at of seen.get(whole) ?? []) opened.add(at)
    },
    all: () => ({ lines, pages: seen.size, cut, opened }),
  }
}

/** All the AI is given. */
export const alreadyThereMaterial = (task: string, table: ListTable, seen: SeenPages): { what: OutsideValue; table: OutsideValue; site: OutsideValue } => ({
  what: outsideValue(task),
  table: outsideValue([table.columns.join(' | '), ...table.rows.map((r, i) => `${i + 1}: ${r.map(c => c.replace(/\s+/g, ' ')).join(' | ')}`)].join('\n')),
  site: outsideValue(seen.lines.map((l, i) => `${i + 1}: ${l}`).join('\n')),
})

/** What was seen: the rows that are there with the site's own line, and how far. */
export interface AlreadyThere { there: Readonly<Record<number, string>>; pages: number; all: boolean; upTo: string }

/**
 * What a look brings back: what was seen, and the app's own copy it was seen on, `at` the line of each row. The copy holds
 * other people's things too: it is for the comparing alone (browser-seen-after.ts), in memory, and never kept with the list.
 */
export interface LookedThere { seen: AlreadyThere; copy: Pick<SeenPages, 'lines' | 'opened'> & { at: Readonly<Record<number, number>> } }

const shown = (s: string, max: number): string => {
  // eslint-disable-next-line no-control-regex
  const line = s.replace(/[\x00-\x1f\x7f-\x9f‹›\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max)}…` : line
}

/** Null when it is not in its form, or a row is said to be there on no line of the copies: then nothing of it is used. `whole`: the operator said it went through to the end. */
export function readAlreadyThere(text: string, rows: number, seen: SeenPages, whole: boolean): LookedThere | null {
  let v: { there?: unknown; all?: unknown; upTo?: unknown } | null
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { return null }
  if (!v || !Array.isArray(v.there) || typeof v.all !== 'boolean' || typeof v.upTo !== 'string') return null
  const there: Record<number, string> = {}
  const at: Record<number, number> = {}
  for (const t of v.there as Array<{ row?: unknown; line?: unknown } | null>) {
    const row = Number.isSafeInteger(t?.row) ? (t!.row as number) - 1 : -1
    const line = Number.isSafeInteger(t?.line) ? seen.lines[(t!.line as number) - 1] : undefined
    if (row < 0 || row >= rows || line === undefined || /^――\d+つ目に見たページ――$/.test(line)) return null
    there[row] = shown(line, L.line)
    at[row] = (t!.line as number) - 1
  }
  return { seen: { there, pages: seen.pages, all: v.all && whole && !seen.cut, upTo: shown(v.upTo, L.upTo) }, copy: { lines: seen.lines, opened: seen.opened, at } }
}

/** Rows put right since the look, each with the values it was looked for by. */
export type PutRight = Readonly<Record<number, readonly string[]>>

/** How the look stands, as the list's card says it: it never says a row is not at the site, only what was looked at. `changed`: what the member put right since. */
export type ListLook = { state: 'looking' } | { state: 'not-seen' } | { state: 'seen'; at: string; pages: number; all: boolean; upTo: string; changed: PutRight }

export const ALREADY_THERE_WORDS = Object.freeze({
  looking: 'サイトにもう入っている行が無いか、見ています。待つ間に、表の値を直せます。',
  notSeen: 'サイトにもう入っているかは、見られませんでした。前に入れた表なら、二重になるかもしれません。',
  there: (n: number) => `サイトにもうある行が ${n} 件あります`,
  thereNote: '二重にならないように、入れません。違う物なら、その行だけ選んで入れられます。',
  take: 'この行は入れてよい',
  line: (line: string) => `サイトの文：${line}`,
  /** How far it was seen, and when. */
  how: ({ all, pages, upTo, at }: Extract<ListLook, { state: 'seen' }>, time: (iso: string) => string) =>
    `${time(at)}に、サイトの一覧を${all ? '最後まで見ました' : '見ました。まだ見ていない所があるかもしれません'}（${[`${pages}画面`, ...(upTo ? [upTo] : [])].join('・')}）。`,
  /** Looked at anew at a press on another day: that press sent nothing. */
  lookedAnew: '日が変わったので、サイトをもう一度見に行きました。まだ送っていません。確かめてから、もう一度押してください。',
  none: '見た所に、同じ行はありませんでした。',
  changed: (n: number) => `値を直した行が ${n} 件あります。サイトとは、直す前の値で見比べました。`,
})
