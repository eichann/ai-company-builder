// The fictional questions of 「人に聞いて続ける」 for the previews and tests: the reader is 佐藤 (the work's person) or 田中 (asked).
import type { AskedQuestionView, MemberQuestions, WaitingQuestionView } from '../../../../shared/types/run-questions'
import { questionIn, type RunQuestionPress, type RunQuestionResult } from '../../../shared/run-questions'

export const QUESTION = '前回の研修で問題になったことは何でしたか？ 今回、気をつけることがあれば教えてください。'
const AT = '2026-12-26T01:00:00.000Z'
export const waitingQuestion = (over: Partial<WaitingQuestionView> = {}): WaitingQuestionView => ({
  id: 'rq-1', recordId: 'task-visit001', workTitle: 'みどり工業 研修の準備', to: { member: 'u-tanaka' }, toName: '田中 太郎', state: 'proposed', canSend: true, canCopy: true,
  question: QUESTION, notTo: ['u-sato', 'u-tanaka'], soFar: '議事録を3件読み、日程の案まで作りました。', createdAt: AT, sentAt: null, ...over,
})
export const askedQuestion = (over: Partial<AskedQuestionView> = {}): AskedQuestionView => ({
  id: 'rq-9', from: 'u-sato', fromName: '佐藤 花', question: QUESTION, work: { id: 'task-visit001', title: 'みどり工業 研修の準備' }, sentAt: AT, ...over,
})

/** What the server and main do with the presses, over one member's questions. */
export function questionsWorld(all: MemberQuestions, onPress: (press: RunQuestionPress) => void = () => {}) {
  const card = async (_companyId: string, id: string, press: RunQuestionPress): Promise<RunQuestionResult> => {
    if (press.kind !== 'read') onPress(press)
    const reminders = (p: { reminders?: true }) => ({ reminders: p.reminders ? 'on' as const : 'none' as const })
    if (press.kind === 'send') all.waiting = all.waiting.map(q => (q.id === id ? { ...q, state: 'open', canSend: false, sentAt: AT, ...reminders(press) } : q))
    else if (press.kind === 'stopReminders') all.waiting = all.waiting.map(q => (q.id === id ? { ...q, reminders: 'none' } : q))
    // A new question in place of the one that came back.
    else if (press.kind === 'sendTo') all.waiting = all.waiting.map(q => (q.id === id ? { ...q, id: `${id}-2`, to: { member: press.member }, toName: '鈴木 健', state: 'open', sentAt: AT, ...reminders(press) } : q))
    else if (press.kind !== 'read') {
      all.waiting = all.waiting.filter(q => q.id !== id)
      all.asked = all.asked.filter(q => q.id !== id)
    }
    return { ok: true, now: questionIn(all, id), ...(press.kind === 'answer' || press.kind === 'answerSelf' ? { used: true } : {}) }
  }
  return { all, card }
}
