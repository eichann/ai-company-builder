/**
 * The operator's own trail of a 「ブラウザ操作」 run, for the person's card only (agent-browser.md "The operator's trail on the
 * card"; owner 2026-11-27: a run stopped with 「人の判断が要る」 and nobody could see what the operator AI tried or why).
 *
 * Per step: the action, the button's or field's label **in the run log's kept form** (`browseLogStep`: the recording's rules,
 * no value) and the operator's own short `reason` for that step; at the end, its own words for why it stopped (or finished);
 * and its last `notes`. Everything the operator wrote here was written by an AI that reads page text, so it is **outside
 * text**: shown only on the person's card (never in the consultation AI's words, the server's run log or any file), one
 * line each and capped, plain text (the card renders text, never markup), collapsed under 「係の AI のメモを見る」 with the
 * label `BROWSER_TRAIL_WORDS.heading`. Kept in main's memory with the card it belongs to, so it is gone when the app quits.
 *
 * Pure: the read run (electron/features/browser/browse.ts), the write run (work.ts), the views' checks and the card import it.
 * No site word.
 */
import { BROWSER_RUN_ACTIONS, type BrowserRunLogStep } from '../../shared/core/browser-run-log'
import type { BrowserFillLost } from './browser-browse'
import { cleanLabel } from './browser-page'
import { BROWSER_STOP_ANSWER_LIMITS, stopOptions, stopLine } from './browser-stop-answer'

/** The most fields one answer may fill (`fill`, browser-operator-answer.ts). Here, so the prompts, the reading and the memo share it without a cycle. */
export const BROWSER_FILL_MAX = 40

export const BROWSER_TRAIL_LIMITS = Object.freeze({
  /** The operator's reason for one step, and for stopping (one line). */
  reason: 200,
  /** Its working notes as the card shows them (they are ≤ 4000 as it writes them: `BROWSER_BROWSE_LIMITS.notes`). */
  notes: 4000,
  /** Steps shown per run (the largest budget's steps; more are counted, not shown). */
  steps: 60,
  /** A kept-form label or page pattern (already bounded by the run log's rules). */
  label: 200,
  /** Runs on one card: a write task's preview and its work. */
  runs: 2,
  /** The operator's question to the person when it stopped for their decision (one line; the browse operator's cap). */
  question: 300,
})
const L = BROWSER_TRAIL_LIMITS

export const BROWSER_TRAIL_PHASES = ['browse', 'preview', 'work'] as const
export type BrowserTrailPhase = typeof BROWSER_TRAIL_PHASES[number]
export const BROWSER_TRAIL_ENDS = ['done', 'plan', 'stop'] as const
export type BrowserTrailEnd = typeof BROWSER_TRAIL_ENDS[number]

export interface BrowserTrailStep {
  action: BrowserTrailAction
  /** The page as the run log keeps it (a pattern), and the button's or field's label in its kept form; null when none. */
  page: string
  label: string | null
  /** The operator's own words for the step (outside text), or null when it gave none. */
  reason: string | null
  /** The app did not do it, and why. */
  refused?: BrowserRefusal
  /** What the page then tried to send was stopped: the person had not approved anything yet. */
  sendStopped?: true
  /** The value was put again into a field that held it, and whether the site has it is not known. */
  saveUnknown?: true
  /** A `fill` (always there on one); `label` is then the field it stopped at. */
  fill?: BrowserTrailFill
}
/**
 * The fields known to be in, by their labels in order (never a value), of how many; those that were in and are not any more
 * (`gone`: emptied or changed by a later one) or could not be read again (`unsure`); how many of them the site keeps in another form; and what became of the one
 * it stopped at: not known, cut short, or holding something else (absent: it was not typed into, or it is in and something
 * happened after it). `unsaved` / `unsure`: a write the page made of it did not
 * reach the site, or one that may be a save of it, so none is counted.
 */
export interface BrowserTrailFill { names: Array<string | null>; of: number; gone?: Array<string | null>; unsure?: Array<string | null>; otherForm?: number; last?: typeof FILL_LAST[number] }
const FILL_LAST = ['unknown', 'cut', 'changed', 'unsaved', 'unsure'] as const

/**
 * Why the app refused an operator's answer (`parseBrowseAnswer` / `parseWorkAnswer`'s problem), in fixed words: told back
 * to the operator once in its re-ask, and named on the card's trail when the run then ends on it (`bad-answer`). The
 * words are the app's, never the operator's.
 */
export const BROWSER_ANSWER_PROBLEMS = [
  'not-json', 'shape', 'keys', 'notes', 'reason', 'unlisted', 'ref', 'point', 'text', 'option', 'path', 'seconds', 'scroll', 'key', 'fill', 'fill-preview', 'done', 'stop',
  'plan', 'plan-keys', 'plan-summary', 'plan-affects', 'plan-unread', 'plan-values', 'plan-value', 'plan-writes', 'plan-label', 'sends', 'ask-send',
] as const
export type BrowserAnswerProblem = typeof BROWSER_ANSWER_PROBLEMS[number]
export const BROWSER_ANSWER_PROBLEM_WORDS: Readonly<Record<BrowserAnswerProblem, string>> = {
  'not-json': '答えが JSON 1つではありませんでした',
  'ask-send': 'ask_send の write が番号ではないか、今は使えない答えでした',
  shape: '答えに "do" がないか、知らない "do" でした',
  keys: '答えに決まりにない項目があるか、要る項目がありませんでした',
  notes: 'notes が文字でないか、長すぎました',
  reason: 'reason が文字ではありませんでした',
  unlisted: 'unlisted が文字ではありませんでした',
  ref: 'ref が画面にない要素か、その操作に合わない要素でした',
  point: 'click の x, y が画像の中の位置（画素の整数）ではないか、画像がありませんでした（ref と x, y の両方は書けません）',
  text: '入れる文字が長すぎるか、使えない文字がありました',
  option: 'option が、その select の options にありませんでした',
  path: 'go の path が、このサイトのアドレスの形ではありませんでした',
  seconds: 'wait の seconds が 1〜5 ではないか、待つ言葉（text）が正しくありませんでした（どちらか1つだけ）',
  scroll: 'scroll は "to":"down" か "up"、または "text":"<言葉>" のどちらか1つです',
  key: 'key は、初めに書いてあるキーのどれか1つです',
  'fill-preview': '下見でまとめて入力しようとしました',
  fill: 'fill の fields が {"ref":…,"text":"…"} か {"ref":…,"option":"…"} の一覧（40個まで、同じ ref は1回だけ）ではありませんでした',
  done: 'done の形が決まりに合いませんでした',
  stop: 'stop の形が決まりに合いませんでした（why は決まった言葉のどれか）',
  plan: 'plan は、いまの段階では出せません',
  'plan-keys': 'plan に決まりにない項目がありました',
  'plan-summary': 'plan の summary がないか、文字ではありませんでした',
  'plan-affects': 'plan の affects が文字ではありませんでした',
  'plan-unread': 'plan の unread の番号が正しくありませんでした',
  'plan-values': 'plan の values が一覧でないか、多すぎました（10個まで）',
  'plan-value': 'plan の values の1つが {"label":"…","value":"…"} の形ではありませんでした',
  'plan-writes': 'plan の writes が決まりに合いませんでした',
  sends: '今回送る物と回数（sends）がないか、frames と合いませんでした。同じ答えに sends を付けて答え直してください',
  'plan-label': 'plan の values に、ファイルの呼び名（ファイル1 など）か「限られたフォルダ」が入っていました（入れる値は person.values のとおりに書く）',
}
/** A parser's problem as one of the fixed codes (anything else: `shape`). */
export const answerProblemOf = (problem: string): BrowserAnswerProblem =>
  ((BROWSER_ANSWER_PROBLEMS as readonly string[]).includes(problem) ? problem as BrowserAnswerProblem : 'shape')

/** Why the app did not do an operator's action, in plain words (the operator itself reads the codes). */
export const BROWSER_REFUSAL_WORDS = {
  outside: '押す所が画面の外でした',
  frame: '中を読めない枠の中でした',
  file: 'ファイルを選ぶ所でした',
  password: 'パスワードの欄でした',
  'not-editable': '文字を入れられる所ではありませんでした',
  nothing: 'そこに押せる物がありませんでした',
  moved: '見た時から画面が変わっていました',
  covered: '上に別の物が重なっていました',
  'no-such-option': '同じ言葉の選択肢がありませんでした',
  'several-options': '同じ言葉の選択肢がいくつもありました',
  disabled: 'まだ使えない状態でした',
  'no-such-text': '探した言葉が画面にありませんでした',
  'use-select': '選択肢から選ぶ欄でした',
  sending: '送っている途中でした',
  'no-field': '会社の手順の仕事では、ここには添付できません',
  label: 'ファイルの呼び名を入れようとしました',
  'no-value': 'その番号の値がありませんでした',
  'value-mixed': '値の番号が、ほかの文字と混ざっていました',
  'one-by-one': '前にまとめて入れた時に、保存を確かめられない欄がありました',
} as const
export type BrowserRefusal = keyof typeof BROWSER_REFUSAL_WORDS

/** What the card says was done: the stored log's words, and those only the card has. */
const BROWSER_TRAIL_ACTIONS = [...BROWSER_RUN_ACTIONS, 'scroll', 'key', 'fill', 'drag'] as const
export type BrowserTrailAction = typeof BROWSER_TRAIL_ACTIONS[number]
const trailAction = (v: unknown): BrowserTrailAction | null => ((BROWSER_TRAIL_ACTIONS as readonly unknown[]).includes(v) ? v as BrowserTrailAction : null)

/** The last thing the operator did, as the loop's history keeps it. */
export interface TriedAction { do: BrowserTrailAction | 'attach' | 'ask_send'; outcome: 'ok' | 'failed' | 'refused' | 'stopped'; why?: BrowserRefusal }

export interface BrowserTrailRun {
  phase: BrowserTrailPhase
  steps: BrowserTrailStep[]
  /** Steps done but not shown (past `BROWSER_TRAIL_LIMITS.steps`). */
  more: number
  /** How the operator itself ended (done, its plan, a stop) with its own words; null when the app ended the run. */
  end: { kind: BrowserTrailEnd; reason: string | null } | null
  /** Its last working notes, or null. */
  notes: string | null
  /** When the app ended the run on an answer out of its form: which rule it broke (a fixed code; absent otherwise). */
  problem?: BrowserAnswerProblem
  /**
   * The operator's last word for something it saw on the screen image that had no ref in `page.elements` (its own words,
   * one line); absent when it said none. The card shows it under `BROWSER_TRAIL_WORDS.unlisted`.
   */
  unlisted?: string
  /** The app held back text that carried a file's label (typed, or an address): the card says so (`BROWSER_TRAIL_WORDS.labelHeld`). */
  labelHeld?: true
}

export type BrowserOperatorTrail = BrowserTrailRun[]

const FILL_LAST_WORDS: Readonly<Record<'stopped' | Exclude<NonNullable<BrowserTrailFill['last']>, 'unsaved' | 'unsure'>, string>> = { stopped: 'で止まりました', unknown: 'は、入ったか分かりません', cut: 'は、文字が途中で切れたので止まりました', changed: 'は、入れた文字と違うものになったので止まりました' }

export const BROWSER_TRAIL_WORDS = {
  heading: 'ブラウザ操作の係の AI のメモ（係の AI が書いたもの。確かめた事実ではありません）',
  open: '係の AI のメモを見る',
  phase: { browse: '読む作業', preview: '下見', work: '書く作業' } satisfies Record<BrowserTrailPhase, string>,
  action: { click: '押した', type: '入力した', select: '選んだ', go: 'ページを開いた', back: '戻った', wait: '待った', scroll: '画面を送った', key: 'キーを押した', fill: 'まとめて入力', drag: '引っぱった' } satisfies Record<BrowserTrailAction, string>,
  fill: ({ names, of, gone = [], unsure = [], last }: BrowserTrailFill, label: string | null) => (last === 'unsaved' ? 'まとめて入れた時は、サイトに保存されない欄がありました'
    : last === 'unsure' ? 'まとめて入れた時は、サイトに保存されたか確かめられませんでした'
    : names.length === of ? `${of}個すべて入りました`
    : (gone.length + unsure.length > 0 ? `${of}個のうち、入っているのを確かめたのは${names.length}個です` : `${of}個のうち${names.length}個まで入りました`)
      + (names.length + gone.length + unsure.length === of ? '' : `。${label ? `「${label}」` : 'その次の欄'}${FILL_LAST_WORDS[last ?? 'stopped']}`)),
  otherForm: (n: number) => `うち${n}個は、入れた文字と違う形になっています`,
  filled: '入れた欄',
  gone: '入れた後に、消えたか変わった欄',
  unsure: '入ったか確かめられなかった欄',
  refused: (why: BrowserRefusal) => `できませんでした：${BROWSER_REFUSAL_WORDS[why]}`,
  sendStopped: 'この時、画面がサイトへ送ろうとした物を、アプリが止めました（［任せる］の前なので、送っていません）',
  saveUnknown: 'この時、画面には値がありましたが、サイトに保存されたかは分かりませんでした',
  noName: '名前のない欄',
  end: { done: '終えた', plan: '計画をまとめた', stop: '止まった' } satisfies Record<BrowserTrailEnd, string>,
  // Not 「止まった理由」: the card's fixed words say why once; this is the operator's own line when it stopped.
  stopReason: '止めたときの係の AI の言葉',
  appEnded: 'アプリが作業を終えました（係の AI の言葉はありません）。',
  noReason: '（理由は書かれていません）',
  more: (n: number) => `ほかに ${n} 回の操作（表示していません）`,
  notes: '係の AI の覚え書き',
  noSteps: '操作はしていません。',
  problem: (words: string) => `アプリが止めました：係の AI の答えの形が決まりに合いませんでした（${words}）。`,
  unlisted: '画面にはあるが押せる部品として拾えなかった（係の AI の言葉）',
  labelHeld: '係の AI がファイルの呼び名（ファイル1 など）をサイトに入れようとしたので、アプリが止めました。ファイルの名前を入れたいときは、AI への頼みにその名前を書いてください。',
} as const

// eslint-disable-next-line no-control-regex
const UNSAFE_MULTILINE_RE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

/** One line of the operator's words: NFC, no control / bidirectional / zero-width characters, cut; empty → null. */
export function trailLine(v: unknown, max: number = L.reason): string | null {
  if (typeof v !== 'string') return null
  const s = cleanLabel(v, max)
  return s === '' ? null : s
}

/** The operator's notes as the card shows them: line breaks kept, every other unsafe character dropped, cut; empty → null. */
export function trailNotes(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.normalize('NFC').replace(/\r\n?/g, '\n').replace(UNSAFE_MULTILINE_RE, ' ').trim().slice(0, L.notes).trim()
  return s === '' ? null : s
}

/**
 * One run's trail as the loop goes (memory only): each action with its kept-form log step and the operator's reason, how
 * the operator ended, its last notes. `view()` is a copy for the card.
 */
export function createOperatorTrail(phase: BrowserTrailPhase) {
  const steps: BrowserTrailStep[] = []
  let more = 0
  let end: BrowserTrailRun['end'] = null
  let notes: string | null = null
  let problem: BrowserAnswerProblem | null = null
  let unlisted: string | null = null
  let labelHeld = false
  /** The last `fill` (null: none, or past what is shown). */
  let lastFill: BrowserTrailStep | null = null
  const kept = (names: ReadonlyArray<string | null>) => names.map(n => (n === null ? null : trailLine(n, L.label)))
  return {
    /** `did`: what was done when the stored log has no word for it. */
    step(log: BrowserRunLogStep, reason: unknown, did: string = log.action, fill?: BrowserTrailFill): void {
      if (fill) lastFill = null
      if (steps.length >= L.steps) { more++; return }
      steps.push({
        action: trailAction(did) ?? log.action, page: trailLine(log.page, L.label) ?? '', label: log.label === null ? null : trailLine(log.label, L.label), reason: trailLine(reason), ...(fill ? { fill: { ...fill, names: kept(fill.names), ...(fill.gone ? { gone: kept(fill.gone) } : {}), ...(fill.unsure ? { unsure: kept(fill.unsure) } : {}) } } : {}),
      })
      if (fill) lastFill = steps[steps.length - 1]
    },
    /** A write the page made of the last `fill` is not known to be with the site: which of its fields that was is not known, so none is said to be in. */
    fillLost(lost: BrowserFillLost): void { if (lastFill?.fill) lastFill.fill = { names: [], of: lastFill.fill.of, last: lost === 'unsure' ? 'unsure' : 'unsaved' } },
    /** Of the last step (one past what is shown says nothing). */
    saveUnknown(): void { if (more === 0 && steps.length > 0) steps[steps.length - 1].saveUnknown = true },
    /** The last step was not done. */
    refused(why: BrowserRefusal): void { if (more === 0 && steps.length > 0) steps[steps.length - 1].refused = why },
    /** A send of the page was stopped before the approval, after the last step. */
    sendStopped(): void { if (more === 0 && steps.length > 0) steps[steps.length - 1].sendStopped = true },
    end(kind: BrowserTrailEnd, reason: unknown): void { end = { kind, reason: trailLine(reason) } },
    notes(v: unknown): void { if (v !== undefined) notes = trailNotes(v) },
    /** The app ended the run on an answer out of its form (`bad-answer`): which rule, in fixed words. */
    problem(code: BrowserAnswerProblem): void { problem = code },
    /** The operator said something on the screen has no ref (`unlisted`): its last such words are kept. */
    unlisted(v: unknown): void { const line = trailLine(v); if (line !== null) unlisted = line },
    /** The app held back text carrying a file's label (`carriesFileLabel`). */
    labelHeld(): void { labelHeld = true },
    view(): BrowserTrailRun {
      return {
        phase, steps: steps.map(s => ({ ...s })), more, end: end ? { ...end } : null, notes, ...(problem ? { problem } : {}),
        ...(unlisted !== null ? { unlisted } : {}), ...(labelHeld ? { labelHeld: true as const } : {}),
      }
    },
  }
}
export type OperatorTrailRecorder = ReturnType<typeof createOperatorTrail>

/** The runs that did anything (a step, an end of its own, notes), for a card; none → null (the card shows no memo). */
export function trailForCard(runs: readonly BrowserTrailRun[]): BrowserOperatorTrail | null {
  const shown = runs.filter(r => r.steps.length > 0 || r.more > 0 || r.end !== null || r.notes !== null || r.problem !== undefined || r.unlisted !== undefined || r.labelHeld).slice(0, L.runs)
  return shown.length > 0 ? shown : null
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const lineOrNull = (v: unknown, max: number): v is string | null => v === null || (typeof v === 'string' && v.length <= max && trailLine(v, max) === v)

const readTrailFill = (v: unknown): BrowserTrailFill | null => {
  if (!isMap(v)) return null
  const { names, of, gone, unsure, otherForm, last } = v
  if (!Number.isSafeInteger(of) || !Array.isArray(names) || names.length > (of as number) || names.length > BROWSER_FILL_MAX) return null
  const labels = (list: unknown[]): list is Array<string | null> => list.every(n => lineOrNull(n, L.label))
  if (!labels(names)) return null
  const lost = [gone, unsure].filter(l => l !== undefined)
  if (!lost.every((l): l is Array<string | null> => Array.isArray(l) && l.length >= 1 && labels(l)) || names.length + lost.flat().length > (of as number)) return null
  if (otherForm !== undefined && !(Number.isSafeInteger(otherForm) && (otherForm as number) >= 1 && (otherForm as number) <= names.length)) return null
  if (last !== undefined && !(FILL_LAST as readonly unknown[]).includes(last)) return null
  return { names: [...names], of: of as number, ...(gone !== undefined ? { gone: [...gone as Array<string | null>] } : {}), ...(unsure !== undefined ? { unsure: [...unsure as Array<string | null>] } : {}), ...(otherForm !== undefined ? { otherForm: otherForm as number } : {}), ...(last !== undefined ? { last: last as BrowserTrailFill['last'] } : {}) }
}

/**
 * A trail as the renderer is handed it: every field checked for its shape and its cap (one line, no unsafe character) and
 * copied alone; null when any is off (the card then shows no memo).
 */
export function readBrowserOperatorTrail(v: unknown): BrowserOperatorTrail | null {
  if (!Array.isArray(v) || v.length > L.runs) return null
  const runs: BrowserTrailRun[] = []
  for (const r of v) {
    if (!isMap(r) || !(BROWSER_TRAIL_PHASES as readonly unknown[]).includes(r.phase) || !Array.isArray(r.steps) || r.steps.length > L.steps) return null
    if (!Number.isSafeInteger(r.more) || (r.more as number) < 0) return null
    const steps: BrowserTrailStep[] = []
    for (const s of r.steps) {
      if (!isMap(s) || trailAction(s.action) === null || typeof s.page !== 'string' || (s.page !== '' && !lineOrNull(s.page, L.label))) return null
      if (!lineOrNull(s.label, L.label) || !lineOrNull(s.reason, L.reason)) return null
      const fill = readTrailFill(s.fill)
      if ((s.action === 'fill') !== (fill !== null) || (s.saveUnknown !== undefined && s.saveUnknown !== true) || (s.sendStopped !== undefined && s.sendStopped !== true)) return null
      if (s.refused !== undefined && !(typeof s.refused === 'string' && Object.prototype.hasOwnProperty.call(BROWSER_REFUSAL_WORDS, s.refused))) return null
      steps.push({ action: s.action as BrowserTrailAction, page: s.page, label: s.label, reason: s.reason, ...(s.refused !== undefined ? { refused: s.refused as BrowserRefusal } : {}), ...(s.sendStopped === true ? { sendStopped: true as const } : {}), ...(s.saveUnknown === true ? { saveUnknown: true as const } : {}), ...(fill ? { fill } : {}) })
    }
    let end: BrowserTrailRun['end'] = null
    if (r.end !== null) {
      if (!isMap(r.end) || !(BROWSER_TRAIL_ENDS as readonly unknown[]).includes(r.end.kind) || !lineOrNull(r.end.reason, L.reason)) return null
      end = { kind: r.end.kind as BrowserTrailEnd, reason: r.end.reason }
    }
    if (!(r.notes === null || (typeof r.notes === 'string' && trailNotes(r.notes) === r.notes))) return null
    if (r.problem !== undefined && !(BROWSER_ANSWER_PROBLEMS as readonly unknown[]).includes(r.problem)) return null
    if (r.unlisted !== undefined && !(typeof r.unlisted === 'string' && lineOrNull(r.unlisted, L.reason))) return null
    if (r.labelHeld !== undefined && r.labelHeld !== true) return null
    runs.push({
      phase: r.phase as BrowserTrailPhase, steps, more: r.more as number, end, notes: r.notes, ...(r.problem !== undefined ? { problem: r.problem as BrowserAnswerProblem } : {}),
      ...(r.unlisted !== undefined ? { unlisted: r.unlisted as string } : {}),
      ...(r.labelHeld === true ? { labelHeld: true as const } : {}),
    })
  }
  return runs
}

// ── What a stopped card asks of the person ──────────────────────────────────────────────────────────────────────────

/**
 * What a write task's stopped card puts first (agent-browser.md "The stopped card asks one thing"; owner 2026-11-27: the
 * operator's question 「同名のタグが既にある。既存のタグを使ってよいか？」 sat at the bottom of the collapsed memo and the
 * card had no button to answer it):
 * - `decide`: the operator stopped for a person's decision (`need-person`) and said what to decide (its `question`, outside
 *   text, one line ≤ 300). The card's first line is 「決めてほしいこと：…」 with ［そのまま進める］［やめる］, each **the
 *   member's own message to the consultation** (`stopAnswerMessage`), sent through the chat's ordinary send — no new way
 *   to the site: the consultation AI asks again, and the new run starts from its own read as every run does.
 * - `question`: the same question after the run already held a write: shown first, without the two answers (they start the
 *   work over as a new run, and the once-rules hold within a run only); the member asks again having seen what was written.
 * - `login`: the site showed its login (`need-login`): ［開いてログインする］, the window's existing 「開いてログインする」. `resume`
 *   (only a run that wrote nothing): after the press, the member coming back to ACB's window sends the consultation fixed words
 *   and the card's id once (`loginResumeMessage`), so the AI asks again and the work goes on — the member's own act, never
 *   a sign from the page (design memo 「ログインで止まったら続きから」 12-23, Codex review 2 and 5).
 * Any other stop asks nothing: its fixed words are the first line, and there is no button.
 */
export type BrowserStopNext =
  /** `answer`: the card takes the person's answer until then (browser-stop-answer.ts); absent: ［そのまま進める］ alone. */
  | { kind: 'decide'; question: string; answer?: { options: string[]; until: string } }
  | { kind: 'question'; question: string }
  | { kind: 'login'; resume?: true; look?: true }

/**
 * The screen at the moment a write task stopped to ask (agent-browser.md "The stopped card shows the screen"): the image the
 * operator last looked at, so the member sees what it saw. Held only in main's memory with its card and handed to the
 * renderer's card through the card's IPC (memory again): never in the chat history, on disk, at the server or in any AI's
 * words; gone when the app quits or the member signs out.
 */
export interface BrowserStopScreen { mediaType: 'image/jpeg'; base64: string }

/** The largest stop screen a card carries (base64 characters; a larger one is left off the card). */
export const BROWSER_STOP_SCREEN_MAX = 4 * 1024 * 1024
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

/** A stop screen as main keeps it for its card, or null when there is none to show (empty, too large). */
export function browserStopScreen(image: { mediaType: string; data: Uint8Array } | null | undefined, toBase64: (bytes: Uint8Array) => string): BrowserStopScreen | null {
  if (!image || image.mediaType !== 'image/jpeg' || image.data.length === 0) return null
  const base64 = toBase64(image.data)
  return base64.length <= BROWSER_STOP_SCREEN_MAX ? { mediaType: 'image/jpeg', base64 } : null
}

/** A stop screen as the renderer is handed it (exact keys, a JPEG in plain base64 within its cap), or null. */
export function readBrowserStopScreen(v: unknown): BrowserStopScreen | null {
  if (!isMap(v) || Object.keys(v).length !== 2 || v.mediaType !== 'image/jpeg' || typeof v.base64 !== 'string') return null
  return v.base64.length > 0 && v.base64.length <= BROWSER_STOP_SCREEN_MAX && v.base64.length % 4 === 0 && BASE64_RE.test(v.base64) ? { mediaType: 'image/jpeg', base64: v.base64 } : null
}

export const BROWSER_STOP_WORDS = {
  decide: '決めてほしいこと',
  /** The stop screen's caption and its image's text alternative. */
  screen: '止まったときの画面（ブラウザ操作の係の AI が見ていたもの）',
  proceed: 'そのまま進める',
  cancel: 'やめる',
  openSite: '開いてログインする',
  /** Under ［開いてログインする］ of a run that wrote nothing (`resume`): what happens after the login. */
  loginNote: 'ログインしたら ACB の画面に戻ってください。続きから再開します。',
  /** Under ［開いてログインする］ of a run that already wrote: no going on by itself. */
  loginAskAgain: 'ログインしてから、相談でもう一度頼んでください。',
  /** The login ran out at a send (`look`): the person looks and answers; never asked to ask again (it may be there already). */
  loginLook: 'ログインして、入っているかを見てください。そのあと、このカードの［済んでいた］か［されていなかった］を押してください。',
  /** Sent the continuation (never "ログインできました": the app cannot know, Codex review 2). */
  loginResuming: '続きから再開しています。',
  /**
   * Came back while the site's window still shows the sign-in page it stopped on (D-2, owner 12-23): the card keeps
   * waiting; said as what the app saw, never "ログインできていません" (it sees only the address).
   */
  loginNotYet: 'サイトの窓は、まだログインの画面のままです。ログインを済ませてから、ACB の画面に戻ってください。',
  /** The button under that line: goes on whatever the window's address says (a site that keeps its address after sign-in). */
  loginDoneGoOn: 'ログインが済んだので続ける',
  /** The wait ended (time, the card gone, already sent once): the member asks again. */
  loginGone: 'ログインの待ちが終わりました。ログインしてから、相談でもう一度頼んでください。',
  /** Under the two buttons: what they do (fixed words; the question itself is above). */
  /** Only under a run that wrote nothing (`decide`): the answer starts the work over from the site's own state. */
  sendsNote: '押すと、相談に返事を送ります。続きは、AI がサイトを読み直して最初から始めます。',
  /** The answer could not be kept (the card is gone: the app restarted, or another window answered otherwise). */
  notKept: '返事を受け取れませんでした。相談で頼み直してください。',
  /** Under the question of a run that held a write (`question`): no buttons. That write may have been kept back, so it claims no send. */
  askAgain: 'どうするかは、相談で頼み直してください。下に「済んだこと」があれば、同じものが二重にできないよう、それも書いてください。',
  sent: '相談に返事を送りました。',
} as const

/**
 * The member's message a button sends (agent-browser.md "The stopped card's answer"; Codex review point 6): **fixed words and
 * the card's id only — never the operator's question**, which a page could have shaped. The answer itself is kept in main
 * (`browserLines:decide`) bound to that card; to go on, the consultation AI names the card (`decision`) in its next request
 * and that run takes the answer into its promise and the question to its operator. To stop, fixed words only.
 */
/**
 * A run of the member's own draft that stopped where the draft itself can be mended (its steps or its writes) **before
 * anything reached the site**: the card's one press hands that to the AI in this consultation, as the 送らない試し's
 * ［AI に直してもらう］ did (owner 2026-12-23). A run that already wrote offers no press: its card says what was done and
 * what is left, and the member decides (a second send must never be one press away; independent review of #1652).
 * Fixed words only — no card number, no tool word, nothing the page showed.
 */
export const DRAFT_FIX_WORDS = {
  line: '手順の下書きを直すと、次はうまくいくかもしれません。',
  press: 'AI に手順を直してもらう',
  asked: '相談で AI に頼みました。',
  askHere: 'この相談で、AI に「手順を直して、もう一度」と頼んでください。',
} as const
/** `fixDraft` only as `true` (else left off: the card then offers no press). */
export const readFixDraft = (v: unknown): true | null => (v === true ? true : null)

export const draftFixMessage = (): string =>
  '手順の下書きで動かした作業が止まりました（サイトにはまだ何も送っていません）。止まったわけに合わせて手順の下書きを直してから、もう一度頼んでください。'

export function stopAnswerMessage(answer: 'proceed' | 'cancel'): string {
  if (answer === 'cancel') return 'ブラウザ操作の係の AI が止まった作業は、ここでやめます。続けないでください。'
  // No card number and no tool word in the member's own bubble: main finds the card they pressed in this consultation.
  return '［そのまま進める］を押しました。止まったところから、同じ頼みをもう一度進めてください。'
}

/**
 * The member's message when they come back to ACB after ［開いてログインする］ on a card of a run that wrote nothing: fixed
 * plain words and the site's name — shown in the member's own bubble, so no card id and no tool word (whole-picture check 4,
 * item 9). The id is not needed: a login card carries no decision of the person's, so the AI simply asks again. It does not
 * say the login worked (the app cannot know: a run that still finds the login page stops again).
 */
export function loginResumeMessage(site: string): string {
  return `${site} のログインの画面から ACB に戻りました。さっきの頼みを、続きから進めてください。`
}

/** The operator's question as the card may show it: one line, NFC, no control / bidirectional / zero-width character, ≤ 300; none → null. */
export function stopQuestion(v: unknown): string | null {
  if (typeof v !== 'string') return null
  return stopLine(v, L.question) || null
}

const readStopAnswerOffer = (v: unknown): { options: string[]; until: string } | null => {
  if (!isMap(v) || Object.keys(v).length !== 2 || !Array.isArray(v.options) || v.options.length > BROWSER_STOP_ANSWER_LIMITS.options) return null
  const options = stopOptions(v.options)
  if (options.length !== v.options.length || options.some((o, i) => o !== (v.options as unknown[])[i])) return null
  return typeof v.until === 'string' && Number.isFinite(Date.parse(v.until)) ? { options, until: v.until } : null
}

/** A stopped card's `next` as the renderer is handed it (exact keys, the question one clean line within its cap), or null. */
export function readBrowserStopNext(v: unknown): BrowserStopNext | null {
  if (!isMap(v)) return null
  if (v.kind === 'login' && Object.keys(v).length === 1) return { kind: 'login' }
  if (v.kind === 'login' && Object.keys(v).length === 2 && v.resume === true) return { kind: 'login', resume: true }
  if (v.kind === 'login' && Object.keys(v).length === 2 && v.look === true) return { kind: 'login', look: true }
  if ((v.kind === 'decide' || v.kind === 'question') && typeof v.question === 'string' && stopQuestion(v.question) === v.question) {
    if (Object.keys(v).length === 2) return { kind: v.kind, question: v.question }
    const answer = v.kind === 'decide' && Object.keys(v).length === 3 ? readStopAnswerOffer(v.answer) : null
    if (answer) return { kind: 'decide', question: v.question, answer }
  }
  return null
}
