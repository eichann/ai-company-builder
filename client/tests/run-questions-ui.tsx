/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for one question of 「人に聞いて続ける」 (src/features/run-questions; client/shared/run-questions.ts) over a fake main.
// `?case=` picks the question, `?long=1` the longest words there can be, `?width=` the pane's width in px, `?theme=dark`. What reached main
// shows in `#calls`. `window.__acbQuestion`: `refuse(words)` the next press is refused, `elsewhere()` the question is gone, `back(state)` handed back,
// `slowRead()` / `readsGo()` a read on its way, `lostRead()` the next read finds no server, `readAgain()` it is told to read.
// Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { RunQuestionCard } from '../src/features/run-questions/RunQuestionCard'
import { WENT_BACK } from '../shared/ai-turn-steps/ask-person'
import { RUN_QUESTION_WORDS } from '../shared/run-questions'
import type { MemberQuestions } from '../../shared/types/run-questions'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'
import { askedQuestion, questionsWorld, waitingQuestion } from './ui/fixtures/run-questions'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const long = params.get('long') === '1'
const LONG = '前回の研修で問題になったことについて、受講した方からの声と、当日の進め方で変えたことを教えてください。'.repeat(8).slice(0, 300)
const NAME = '株式会社みどり工業ホールディングス 人材開発本部 研修企画グループ 田中 太郎'
const LAST_WORDS = 'AI の最後の言葉：\n前回の問題は、まだ分かっていません。教材と案内メールの下書きはできています。\nお願い：先方の人事の方に「前回の研修で問題になった点を教えてください」と聞いてください。\n\nその前までに済ませたこと：\n議事録を3件読み、日程の案まで作りました。'
const words = long ? { question: LONG } : {}
const MEMBERS = [{ id: 'u-sato', name: '佐藤 花' }, { id: 'u-tanaka', name: '田中 太郎' }, { id: 'u-suzuki', name: long ? NAME.replace('田中 太郎', '鈴木 健') : '鈴木 健' }, { id: 'u-ito', name: '伊藤 めぐみ' }]
const CASES: Record<string, () => Partial<MemberQuestions>> = {
  send: () => ({ waiting: [waitingQuestion(words)] }),
  yourself: () => ({ waiting: [waitingQuestion({ canSend: false, to: { name: long ? NAME : '田中さん' }, toName: long ? NAME : '田中さん', ...words })] }),
  ownwords: () => ({ waiting: [waitingQuestion({ canSend: false, canCopy: false, ...words })] }),
  findout: () => ({ waiting: [waitingQuestion({ canSend: false, to: null, toName: null, ...words })] }),
  // The AI ended the turn after a question short of the end.
  wentback: () => ({ waiting: [waitingQuestion({ canSend: false, to: null, toName: null, question: WENT_BACK.unseen, soFar: LAST_WORDS })] }),
  open: () => ({ waiting: [waitingQuestion({ canSend: false, state: 'open', sentAt: '2026-12-26T01:00:00.000Z', ...words })] }),
  // ACB reminds the one asked.
  reminds: () => ({ waiting: [waitingQuestion({ reminders: 'offered', ...words })] }),
  unanswered: () => ({ waiting: [waitingQuestion({ canSend: false, state: 'open', sentAt: '2026-12-21T01:00:00.000Z', reminders: 'unanswered', ...words })] }),
  unknown: () => ({ waiting: [waitingQuestion({ canSend: false, state: 'unknown', ...words })] }),
  notmine: () => ({ waiting: [waitingQuestion({ canSend: false, state: 'not_mine', ...words })] }),
  // Everyone was asked already; the work was handed to its person after the AI asked.
  nobody: () => ({ waiting: [waitingQuestion({ canSend: false, state: 'unknown', notTo: MEMBERS.map(m => m.id), ...words })] }),
  handedover: () => ({ waiting: [waitingQuestion({ canSend: false, state: 'open', sentAt: '2026-12-26T01:00:00.000Z', soFar: null, aiGoesOn: true, ...words })] }),
  withheld: () => ({ waiting: [waitingQuestion({ canSend: false, canCopy: false, question: null, soFar: null })] }),
  asked: () => ({ asked: [askedQuestion(long ? { question: LONG, work: { id: 'task-visit001', title: 'みどり工業ホールディングス 新任管理職研修（東日本・西日本 合同開催）の準備と当日の進行' } } : {})] }),
  askedhidden: () => ({ asked: [askedQuestion({ work: null, fromName: null })] }),
  gone: () => ({}),
}
const mine: MemberQuestions = { asked: [], waiting: [], ...CASES[params.get('case') ?? 'send']() }
const id = mine.asked[0]?.id ?? mine.waiting[0]?.id ?? 'rq-gone'
const changed = emitter<{ companyId: string }>()
let report: (line: string) => void = () => {}
const world = questionsWorld(mine, press => report(JSON.stringify(press)))
let refusal: string | null = null
let lost = false
let held: Array<() => void> | null = null
installElectronAPI({
  onRecordsChanged: changed.subscribe,
  onNotificationsChanged: () => () => {},
  runQuestion: async (companyId, questionId, press) => {
    if (refusal !== null && press.kind !== 'read') {
      const said = refusal
      refusal = null
      return { ok: false, said, now: mine.waiting[0] ? { side: 'waiting', q: mine.waiting[0] } : null }
    }
    if (press.kind === 'read' && lost) { lost = false; return { ok: false, said: RUN_QUESTION_WORDS.failed } }
    if (press.kind === 'read' && held) await new Promise<void>(go => held!.push(go))
    return world.card(companyId, questionId, press)
  },
})
const tell = () => changed.emit({ companyId: 'co-preview' })
Object.assign(window, { __acbQuestion: {
  refuse: (said: string) => { refusal = said },
  elsewhere: () => { mine.asked = []; mine.waiting = []; tell() },
  back: (state: 'unknown' | 'not_mine') => { mine.waiting = mine.waiting.map(q => ({ ...q, state, canSend: false })); tell() },
  /** The card is told to read again, and that read waits until `readsGo`. */
  slowRead: () => { held = []; tell() },
  lostRead: () => { lost = true; tell() },
  readAgain: tell,
  readsGo: () => { held?.forEach(go => go()); held = null },
} })

function Preview() {
  const [calls, setCalls] = useState<string[]>([])
  report = line => setCalls(c => [...c, line])
  return (
    <main className="min-h-screen bg-bg p-4 text-text">
      <section data-shot className="mx-auto" style={{ width: Number(params.get('width') ?? 560) }}>
        <RunQuestionCard companyId="co-preview" questionId={id} members={MEMBERS} onOpenRecord={r => report(`open ${r}`)} />
      </section>
      <ul id="calls" className="mt-8 text-small text-text-muted">{calls.map((c, i) => <li key={i} className="break-all">{c}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
