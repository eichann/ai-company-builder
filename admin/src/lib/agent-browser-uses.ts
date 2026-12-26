// The words of 「だれがどのサイトを使ったか」: the AI's runs in the members' browsers (shared/types/browser-runs.ts), said for
// an owner / admin. Pure. A state or a reason without words fails the compiler (Record<…>); one a newer server sends is
// said only as "stopped". Nothing here knows a value a site showed: the records hold none.
import { BROWSER_RUN_LIMITS, type BrowserRunEndReason, type BrowserRunLogStep, type BrowserRunWriteStep } from '../../../shared/core/browser-run-log'
import { browserSkillPlaceWords, parseBrowserSkillPath } from '../../../shared/core/browser-skill'
import type { BadgeVariant } from '@/components/ui/badge'
import { PERIOD_LABELS, PERIODS, periodRange, type Period } from './agent-events'
import type { BrowserRunSend, BrowserRunView } from './api'

export const USES_TITLE = 'だれがどのサイトを使ったか'
export const USES_LINK_DESCRIPTION = 'AI がブラウザを動かした回ごとに、人・サイト・送った回数・結果を見る'
export const USES_INTRO =
  'メンバーの PC で AI がブラウザを動かした回の一覧です。入力した値や、画面に出ていた中身は残していません。連携サービスごとに用意した決まった操作は、ここには出ません。'
export const USES_NO_SKILL_NOTE = 'Skill の名前が出るのは、あなたが見られる場所の Skill を使った回だけです。'
export const USES_EMPTY = 'まだ記録はありません'
export const USES_EMPTY_DESCRIPTION = 'メンバーが AI にブラウザの仕事を頼むと、ここに出ます。'
export const USES_NO_MATCH = '条件に合う記録はありません'
export const USES_ONLY_UNANSWERED = 'ほかの記録はありません。'
export const USES_MORE = `これより古い記録があります。一度に出るのは、新しい${BROWSER_RUN_LIMITS.list}件までです。人・サイト・期間を選ぶと、古い分も見られます。`
export const UNANSWERED_TITLE = 'サイトに入ったか、まだ分からないもの'
export const UNANSWERED_DESCRIPTION =
  '送ったあと、サイトに入ったかどうかを確かめられていません。頼んだ本人に、サイトを見てもらってください。答えるのは本人のアプリで、この画面からは答えられません。期間を選んでも、ここには前の分も出ます。'
export const STEPS_NOTE = '番号や名前は残していないので、その所は ＊ で出ます。'
export const STEPS_NONE = 'この回の手順は残っていません。'
export const STEPS_RUNNING = 'まだ動いています。手順は、終わってから届きます。'

/** Where the log ran out of room; what the AI sent is a list of its own and still follows. */
export const stepsLeftOutWords = (n: number) => `手順が多かったため、ここから先の${n}手は記録していません`
/** Where the sends' own list is full (`BROWSER_RUN_LIMITS.writes`; the app keeps no more, and tells no count): `more` as the server's permits know it. */
export const sendsLeftOutWords = (more: number) => `ここに並ぶのは、送った分とアプリが止めた分を合わせて${BROWSER_RUN_LIMITS.writes}回までです${more > 0 ? `。ほかに${more}回送っています` : ''}`

export const USE_PERIODS = ['all', ...PERIODS] as const
export type UsePeriod = 'all' | Period
export const USE_PERIOD_LABELS: Record<UsePeriod, string> = { all: 'すべての期間', ...PERIOD_LABELS }

export interface UseFilters {
  user?: string
  host?: string
  period: UsePeriod
  fromDay?: string
  toDay?: string
}
export const NO_FILTERS: UseFilters = { period: 'all' }

/** The filters as the request's query; empty when nothing narrows. */
export function usesQuery(f: UseFilters, now: Date = new Date()): { user?: string; host?: string; from?: string; to?: string } {
  const range = f.period === 'all' ? {} : periodRange({ ...f, period: f.period }, now)
  return { ...(f.user ? { user: f.user } : {}), ...(f.host ? { host: f.host } : {}), ...range }
}

export const personName = (name: string | null) => name ?? '（いまはメンバーでない人）'

/** The Skill's name and where it belongs; null when there is none to say. */
export function skillWords(path: string | null): string | null {
  const place = path === null ? null : parseBrowserSkillPath(path)
  return place && `${place.name}（${browserSkillPlaceWords(place.department)}）`
}

const left = (s: BrowserRunSend) => s.outcome !== 'not-sent'
/** Nobody knows, and nobody answered (a run from before the server kept doubts across runs too). */
const unknown = (s: BrowserRunSend) => s.inDoubt || (s.outcome === 'unknown' && s.answer === null)

export type RunResult = 'unknown' | 'running' | 'refused' | 'done' | 'stopped'
export const RESULT_LOOK: Record<RunResult, { label: string; variant: BadgeVariant }> = {
  unknown: { label: '入ったか分からない', variant: 'warning' },
  running: { label: '動いています', variant: 'info' },
  refused: { label: '断られた', variant: 'danger' },
  done: { label: 'できた', variant: 'success' },
  stopped: { label: '途中で止まった', variant: 'neutral' },
}

/** How a run came out. What was sent speaks before how the AI ended: "done" is not said of a send the site refused. */
export function runResult(run: Pick<BrowserRunView, 'state' | 'reason' | 'sends'>): RunResult {
  const sent = run.sends.filter(left)
  if (sent.some(unknown)) return 'unknown'
  if (run.state === 'running') return 'running'
  if (run.state === 'refused' || run.reason === 'refused' || (sent.length > 0 && sent.every((s) => s.outcome === 'site-refused' && s.answer !== 'done'))) return 'refused'
  return run.state === 'done' ? 'done' : 'stopped'
}

/** The server's own words for ending a run (services/browser-runs.ts), beside the app's. */
type ServerReason = 'setting' | 'not-granted' | 'device'
const REASONS: Record<BrowserRunEndReason | ServerReason, string> = {
  'not-found': '探しているものが見つかりませんでした',
  'need-login': 'ログインが必要でした',
  'need-person': '人が決める必要がありました',
  blocked: '開けないページか、できない操作でした',
  'stopped-by-person': '本人が止めました',
  'ai-stopped': 'AI が止められていました',
  'context-changed': '会社か人が切り替わりました',
  'window-closed': 'ブラウザの窓が閉じられました',
  timeout: '時間切れか、アプリからの連絡が途切れました',
  rounds: '決められた手数を使い切りました',
  'bad-answer': 'AI の答えが読み取れませんでした',
  'operator-failed': 'AI が動きませんでした',
  refused: '決まりに合わない操作でした',
  'no-answer': '本人の返事がありませんでした',
  'other-frames': '画面の中の別の部分は操作できませんでした',
  'write-unknown': '送ったあと、入ったか確かめられませんでした',
  'not-approved': '本人が、進めることを選びませんでした',
  setting: 'このサイトは、会社の設定で使えなくなっていました',
  'not-granted': '本人は、このサイトを使えることになっていませんでした',
  device: '使えることになっていない PC でした',
}

/** Why it did not end well, or null (nothing to say, or a word this page does not know). */
export function reasonWords(run: Pick<BrowserRunView, 'state' | 'reason' | 'sends'>): string | null {
  if (run.state === 'left') return '本人が会社を離れました'
  if (run.reason === 'write-unknown' && run.sends.some((s) => s.outcome === 'unknown')) return null // `sendWords` says it
  if (run.reason !== null && Object.hasOwn(REASONS, run.reason)) return REASONS[run.reason as keyof typeof REASONS]
  return null
}

/** What there is to say of one send beyond that it went: the member's answer, then a doubt, then the site's refusal. */
function sendNote(s: BrowserRunSend): string | null {
  if (s.outcome === 'done') return null
  if (s.answer !== null) return s.answer === 'done' ? '本人が「入っていた」と答えました' : '本人が「入っていなかった」と答えました'
  if (unknown(s)) return '入ったか分かりません'
  return s.outcome === 'site-refused' ? 'サイトが受け付けませんでした' : null
}

/** 「2回送った（うち1回は、サイトが受け付けませんでした）」. */
export function sendWords(sends: readonly BrowserRunSend[]): string {
  const sent = sends.filter(left)
  if (sent.length === 0) return '送っていません'
  const notes = sent.map(sendNote).filter((n) => n !== null)
  const said = [...new Set(notes)].map((words) => ({ words, count: notes.filter((n) => n === words).length }))
  if (said.length === 0) return `${sent.length}回送った`
  if (said[0].count === sent.length) return `${sent.length}回送った（${said[0].words}）`
  return `${sent.length}回送った（うち${said.map((x) => `${x.count}回は、${x.words}`).join('。')}）`
}

/** What the record masked (`{n}` a number, `{x}` …: shared/core/browser-recording.ts), as this page shows it. */
const masked = (text: string) => text.replace(/\{(n|x|k|mail)\}/g, '＊')

function stepWords({ action, label: kept }: BrowserRunLogStep): string {
  const label = kept && masked(kept)
  switch (action) {
    case 'click': return label ? `「${label}」を押した` : 'リンクなどを押した'
    case 'type': return label ? `「${label}」に入力した` : '入力した'
    case 'select': return label ? `「${label}」で選んだ` : '選んだ'
    case 'go': return 'ページを開いた'
    case 'back': return '前のページに戻った'
    case 'wait': return '待った'
  }
}
const WRITE_WORDS: Record<BrowserRunWriteStep['outcome'], string> = {
  done: '送った（サイトが受け取りました）',
  'not-sent': '送りませんでした',
  unknown: '送った（入ったか分かりません）',
  refused: '送ろうとしたので、アプリが止めました',
  'site-refused': '送った（サイトが受け付けませんでした）',
}

/** The run's steps with its sends where they came, in order; where the log ran out of room, a line says so. */
export function runLines(run: Pick<BrowserRunView, 'steps' | 'stepsLeftOut' | 'writes' | 'sends'>): Array<{ text: string; page: string; send: boolean }> {
  const writes = run.writes ?? []
  const sendsAfter = (n: number) => writes.filter((w) => w.after === n)
    .map((w) => ({ text: `${w.method === 'DELETE' ? '消す操作を' : ''}${WRITE_WORDS[w.outcome]}`, page: masked(w.page), send: true }))
  // The sends told after the last step kept may have come later still: they stand after the line that says so.
  const cut = run.stepsLeftOut ? [{ text: stepsLeftOutWords(run.stepsLeftOut), page: '', send: false }] : []
  const cutAfter = (n: number) => (n === run.steps.length ? cut : [])
  const full = writes.length >= BROWSER_RUN_LIMITS.writes
    ? [{ text: sendsLeftOutWords(run.sends.filter(left).length - writes.filter((w) => w.outcome !== 'not-sent' && w.outcome !== 'refused').length), page: '', send: false }] : []
  return [...cutAfter(0), ...sendsAfter(0), ...run.steps.flatMap((s, i) => [{ text: stepWords(s), page: masked(s.page), send: false }, ...cutAfter(i + 1), ...sendsAfter(i + 1)]), ...full]
}
