// 「人に聞いて続ける」 on the app's side (rules: server services/run-questions.ts): a question another's AI asks the member, and
// what the member's own works wait for. Pure: the words, the server's answer read strictly, the presses, the rows.
import { RUN_QUESTION_REMINDERS, RUN_ANSWER_MAX, RUN_ASKED_NAME_MAX, RUN_QUESTION_MAX, RUN_QUESTION_STATES, RUN_SO_FAR_MAX, calledPerson as called, parseRunAsked, plainWords, type RunAsked } from '../../shared/core/run-questions'
import { RUN_QUESTION_REMINDER_STATES, type AskedQuestionView, type MemberQuestions, type WaitingQuestionView } from '../../shared/types/run-questions'

/** One question as the member sees it now: asked of them, or one their own work waits for. */
export type ShownQuestion = { side: 'asked'; q: AskedQuestionView } | { side: 'waiting'; q: WaitingQuestionView }

export type RunQuestionPress =
  | { kind: 'read' }
  /** ［聞く］, on exactly what the card shows. `reminders`: it says that ACB reminds the one asked. */
  | { kind: 'send'; to: RunAsked; question: string; reminders?: true }
  /** ［聞く］ of another member, whom the work's person chose on the card. */
  | { kind: 'sendTo'; member: string; question: string; reminders?: true }
  /** ［知らせを止める］. */
  | { kind: 'stopReminders' }
  | { kind: 'answerSelf'; text: string; heard: boolean }
  | { kind: 'takeBack' }
  | { kind: 'answer'; text: string }
  | { kind: 'handBack'; why: 'unknown' | 'not_mine' }

/** `now` null: no longer the member's. `used`: an answer the work goes on with. */
export type RunQuestionResult =
  | { ok: true; now: ShownQuestion | null; used?: boolean }
  | { ok: false; said: string; now?: ShownQuestion | null }

export const RUN_QUESTION_ID_RE = /^[A-Za-z0-9_-]{1,120}$/
const RECORD_ID = /^[a-z][a-z0-9_]{0,39}-[0-9a-z]{6,32}$/

type Map = Record<string, unknown>
const isMap = (v: unknown): v is Map => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const orNull = (v: unknown, max: number): v is string | null => v === null || text(v, max)
const NAME_MAX = 200

function askedOf(v: unknown): AskedQuestionView[] {
  if (!isMap(v) || !text(v.id, 120) || !RUN_QUESTION_ID_RE.test(v.id) || !text(v.from, 200) || !orNull(v.fromName, NAME_MAX) || !text(v.question, RUN_QUESTION_MAX) || !text(v.sentAt, 40)) return []
  const w = v.work
  const work = isMap(w) && text(w.id, 80) && RECORD_ID.test(w.id) && typeof w.title === 'string' ? { id: w.id, title: w.title.slice(0, 200) } : null
  return [{ id: v.id, from: v.from, fromName: v.fromName, question: v.question, work, sentAt: v.sentAt }]
}

function waitingOf(v: unknown): WaitingQuestionView[] {
  if (!isMap(v) || !text(v.id, 120) || !RUN_QUESTION_ID_RE.test(v.id) || !text(v.recordId, 80) || !RECORD_ID.test(v.recordId) || typeof v.workTitle !== 'string') return []
  const to = parseRunAsked(v.to)
  const state = RUN_QUESTION_STATES.find(s => s === v.state)
  if (to === undefined || !state || state === 'answered' || !orNull(v.toName, Math.max(NAME_MAX, RUN_ASKED_NAME_MAX)) || !orNull(v.question, RUN_QUESTION_MAX)
    || !orNull(v.soFar, RUN_SO_FAR_MAX) || !text(v.createdAt, 40) || !orNull(v.sentAt, 40)) return []
  const notTo = Array.isArray(v.notTo) && v.notTo.every(id => text(id, 200)) ? { notTo: v.notTo as string[] } : {}
  const reminders = RUN_QUESTION_REMINDER_STATES.find(r => r === v.reminders)
  return [{
    id: v.id, recordId: v.recordId, workTitle: v.workTitle.slice(0, 200), to, toName: v.toName, state, question: v.question, soFar: v.soFar, createdAt: v.createdAt, sentAt: v.sentAt,
    canSend: v.canSend === true, canCopy: v.canCopy === true, ...notTo, ...(v.aiGoesOn === true ? { aiGoesOn: true } : {}), ...(reminders ? { reminders } : {}),
  }]
}

/** The server's lists, each one kept only when well formed; undefined: not said (an older server). */
export function questionsOf(v: unknown): MemberQuestions | undefined {
  if (!isMap(v) || !Array.isArray(v.asked) || !Array.isArray(v.waiting)) return undefined
  const asked = v.asked.flatMap(askedOf)
  // Asked of the member whose work it has become meanwhile: one question, to answer.
  return { asked, waiting: v.waiting.flatMap(waitingOf).filter(w => !asked.some(a => a.id === w.id)) }
}

export function questionIn(all: MemberQuestions, id: string): ShownQuestion | null {
  const asked = all.asked.find(q => q.id === id)
  if (asked) return { side: 'asked', q: asked }
  const waiting = all.waiting.find(q => q.id === id)
  return waiting ? { side: 'waiting', q: waiting } : null
}

/** A press as the window sent it, read strictly; null: not one. */
export function readQuestionPress(v: unknown): RunQuestionPress | null {
  if (!isMap(v)) return null
  const said = plainWords(v.text, RUN_ANSWER_MAX)
  const reminders = v.reminders === true ? { reminders: true as const } : {}
  switch (v.kind) {
    case 'read': case 'takeBack': case 'stopReminders': return { kind: v.kind }
    case 'send': {
      const to = parseRunAsked(v.to)
      return to !== undefined && text(v.question, RUN_QUESTION_MAX) ? { kind: 'send', to, question: v.question, ...reminders } : null
    }
    case 'sendTo': return text(v.member, 100) && text(v.question, RUN_QUESTION_MAX) ? { kind: 'sendTo', member: v.member, question: v.question, ...reminders } : null
    case 'answerSelf': return said !== null && typeof v.heard === 'boolean' ? { kind: 'answerSelf', text: said, heard: v.heard } : null
    case 'answer': return said !== null ? { kind: 'answer', text: said } : null
    case 'handBack': return v.why === 'unknown' || v.why === 'not_mine' ? { kind: 'handBack', why: v.why } : null
    default: return null
  }
}

export const RUN_QUESTION_WORDS = {
  label: 'AI からの質問',
  loading: '読み込んでいます…',
  failed: 'サーバーとつながりませんでした。もう一度お試しください。',
  notHere: 'この画面からは押せません。',
  again: 'もう一度',
  busy: '送っています…',
  tooEarly: '表示されたばかりなので、まだ送っていません。確かめてから、もう一度押してください。',
  gone: 'この質問は、もうここにはありません',
  goneLine: 'することはありません。',
  unsure: '届いたか分からなかったので、今の状態を読み直しました。',
  sent: '聞きました',
  written: '書いた答え',
  someone: called,
  // The work's person.
  ask: (to: string) => `${to}に聞きたいことがあります`,
  askYourself: (to: string) => `${to}に聞いて、答えを入れてください`,
  askInOwnWords: (to: string) => `${to}に自分の言葉で聞いて、答えを入れてください`,
  findOut: '確かめて、分かったことを入れてください',
  asking: (to: string) => `${to}に聞いています`,
  since: (day: string) => `${day} から待っています`,
  // ACB's own reminders to the one asked.
  willRemind: `返事が無い時は、${RUN_QUESTION_REMINDERS}回まで ACB で知らせます`,
  stopReminding: '知らせを止める',
  noAnswer: (to: string) => `${to}から、まだ返事がありません`,
  unknown: (to: string) => `${to}は分からないとのことです`,
  notMine: (to: string) => `${to}の担当ではないとのことです`,
  withheld: 'この質問は使えません',
  withheldLine: '取り下げると、仕事を先へ進められます。',
  send: '聞く',
  another: 'ほかの人に聞く…',
  answerSelf: '自分で答える',
  putIn: '答えを入れる',
  stop: 'やめる',
  takeBack: '取り下げる',
  // What a press of ［取り下げる］［やめる］ (`press`) does to the work: the AI goes on only when another than whom it stopped for presses.
  aiGoesOn: (press: string) => `${press}と、AI が仕事の続きを進めます`,
  ifTakenBack: '取り下げると',
  staysStopped: 'AI は仕事の続きをしません。自分で進めるか、もう一度 AI に頼んでください。',
  back: '戻る',
  awayTitle: '返事を待っているもの',
  besideNote: '仕事の途中で、AI だけでは分からなかったことです。',
  copy: '文をコピー',
  copied: 'コピーしました',
  copyFailed: 'コピーできませんでした。文を選んでコピーしてください。',
  heard: (from: string) => `${from}から聞いた`,
  field: '答え',
  soFar: 'ここまでに AI がしたこと',
  // The one asked.
  asked: (from: string) => `${from}の AI からの質問です`,
  work: '仕事',
  open: '開く',
  answer: '答える',
  dontKnow: '分からない',
  notMyPart: '自分の担当ではない',
  /** Under every box an answer is written in: it stays, for everyone who sees the work. */
  whoReads: 'お客さまなどの個人情報は書かないでください。答えは、この仕事を見られる人と AI が、あとからも読めます',
  // Done.
  answered: '答えを入れました',
  answeredLine: '仕事の続きに使います。',
  unusedLine: '仕事はもう先へ進んでいたので、今は使われません。',
  handedBack: (from: string) => `${from}に戻しました`,
  tookBack: '取り下げました',
  stopped: '聞くのをやめました',
} as const
const W = RUN_QUESTION_WORDS

/** Whom its person may ask instead, of the company's members: while it is with nobody, and the server asks another. */
export function othersToAsk<M extends { id: string }>(q: WaitingQuestionView, members: readonly M[]): M[] {
  const { notTo } = q
  return notTo && q.state !== 'open' && q.question !== null && !q.canSend ? members.filter(m => !notTo.includes(m.id)) : []
}

/** With the one asked, who was reminded and has not answered: its person looks at it again. */
export const backWithPerson = (q: WaitingQuestionView): boolean => q.state === 'open' && q.reminders === 'unanswered'

/** What the next step of a question is, on its row. */
export function questionLine(s: ShownQuestion): string {
  if (s.side === 'asked') return '答える'
  const { q } = s
  if (q.question === null) return '取り下げる'
  if (q.state === 'unknown') return '分からないとのこと'
  if (q.state === 'not_mine') return '担当ではないとのこと'
  if (backWithPerson(q)) return 'まだ返事がない'
  return q.canSend ? '確かめて聞く' : q.to === null ? '調べて答える' : '聞いて答えを入れる'
}

/** The questions the member acts on now: each is a row of 決めること. One already with a colleague is not (`questionsAway`). */
export const questionsToAct = (all: MemberQuestions): ShownQuestion[] => [
  ...all.asked.map((q): ShownQuestion => ({ side: 'asked', q })),
  ...all.waiting.filter(q => q.state !== 'open' || q.question === null || backWithPerson(q)).map((q): ShownQuestion => ({ side: 'waiting', q })),
]

/** The questions a colleague has now, oldest first. */
export const questionsAway = (all: MemberQuestions | undefined): WaitingQuestionView[] => (all?.waiting ?? []).filter(q => q.state === 'open' && q.question !== null && !backWithPerson(q))

export const awayWords = (q: WaitingQuestionView): string => W.asking(called(q.toName))
