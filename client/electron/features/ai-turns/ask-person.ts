// 「人に聞いて続ける」 (shared/core/run-questions.ts), main's part of the asking: `ask_person` for the AI of a business
// plugin's run this app holds, while the server says it may still ask (the claim's `questionsLeft`: one door, so an older
// server, a timed run, the cloud's and a correction never have it). The server keeps the question and ends the run in one;
// it goes to nobody before the work's person presses.
//   - From the moment the question is on its way, the run does nothing new: every tool is refused (`over`), and once it is
//     kept — or when it cannot be told whether it was — its AI is stopped here. The server refuses its record writes too.
//   - No answer to the question's own request: the run is read. It waits → asked. It still runs under this very claim →
//     the AI is told it did not work. Anything else (answered already, another PC's, not known) → its AI stops; the settle
//     after it (claims.ts) finds out which it was.
import { z } from 'zod'
import { plainWords, RUN_QUESTION_MAX } from '../../../../shared/core/run-questions'
import type { PluginStepToolAccess } from '../../../shared/ai-turn-steps/plugin'
import { ASK_PERSON_TOOL } from '../../../shared/ai-turn-steps/ask-person'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'
import type { ExtraRecordTools, RecordToolDescriptor } from '../../records/tools'

const LOOKED_MAX = 300
const DONE_MAX = 1600
const ON_ITS_WAY = '質問を書いています。この回では、もう何もしないでください。'
const NOT_ASKED = '質問を書けませんでした。もう一度だけ試し、だめなら、分からないことを最後のお願いにまとめてください。'

/** A run whose AI may ask. */
export interface AskingRun {
  companyId: string
  runId: string
  generation: number
}

/** `waits`: for a person's answer. `running`: the generation whose claim it runs under, null when under none. */
export interface RunNow { waits: boolean; running: number | null }

export interface AskPersonDeps {
  session: (companyId: string, method: 'POST', path: string, body: unknown) => Promise<{ status: number; error?: string; code?: string } | null>
  /** The run as the server has it now; null: not known. */
  runNow: (companyId: string, runId: string) => Promise<RunNow | null>
  /** Stops the consultation's AI; `asked`: it wrote a question. */
  stopTurn: (conversationId: string, reason: 'asked-person' | 'job-ended') => void
}

export function createAskPerson(deps: AskPersonDeps) {
  const runs = new Map<string, AskingRun & { over: boolean }>()

  /** Why it was not asked, for the AI; null: it is over. */
  async function ask(conversationId: string, run: AskingRun & { over: boolean }, input: AskInput): Promise<string | null> {
    if (run.over) return ON_ITS_WAY
    run.over = true
    const { to } = input
    const r = await deps.session(run.companyId, 'POST', `/ai-runs/${encodeURIComponent(run.runId)}/question`, {
      generation: run.generation, to: to === null ? null : { name: to }, question: input.question, soFar: `探した所：${input.looked}\n済ませたこと：${input.done}`,
    })
    const refused = r !== null && r.status >= 400 && r.status < 500 && r.code !== 'RUN_SUPERSEDED'
    const kept = r !== null && r.status < 300
    const now = kept || refused ? null : await deps.runNow(run.companyId, run.runId)
    // Refused, or it never came there: the run goes on, while it is still this claim's.
    if (refused || now?.running === run.generation) {
      run.over = false
      return refused ? r.error ?? NOT_ASKED : NOT_ASKED
    }
    runs.delete(conversationId)
    deps.stopTurn(conversationId, kept || now?.waits ? 'asked-person' : 'job-ended')
    return null
  }

  return {
    /** A run whose AI may ask starts in the consultation: its tools, with `ask_person` and what ends them. */
    starts(conversationId: string, run: AskingRun, access: PluginStepToolAccess): PluginStepToolAccess {
      const entry = { ...run, over: false }
      runs.set(conversationId, entry)
      return { ...access, allowsRecordTool: name => name === ASK_PERSON_TOOL || access.allowsRecordTool(name), over: () => (entry.over ? ON_ITS_WAY : null) }
    },
    ended(conversationId: string): void { runs.delete(conversationId) },
    /** `ask_person` of the consultation's own run; null: its AI may not ask. */
    toolsOf(conversationId: string): ExtraRecordTools | null {
      const run = runs.get(conversationId)
      return run ? askPersonTools(input => ask(conversationId, run, input)) : null
    },
  }
}

interface AskInput { to: string | null; question: string; looked: string; done: string }

function askPersonTools(ask: (input: AskInput) => Promise<string | null>): ExtraRecordTools {
  const words = (max: number) => z.string().max(max).refine(v => plainWords(v, max) !== null)
  const spec: RecordToolDescriptor = {
    name: ASK_PERSON_TOOL, readOnly: false,
    display: recordToolDisplay(ASK_PERSON_TOOL),
    schema: z.object({
      to: z.string().min(1).max(60).nullable().describe('だれに聞くか：記録で見た人の id、または名前（1人）。だれが知っているか分からなければ null'),
      question: words(RUN_QUESTION_MAX).describe('聞くこと1つ。相手はこの仕事を見ていないので、読むだけで分かる文にする'),
      looked: words(LOOKED_MAX).describe('どこを探して、何が無かったか'),
      done: words(DONE_MAX).describe('ここまでに済ませたこと。作った記録・ファイルは、名前と id も。続きの回はこれを見て、済んだ所をやり直さない'),
    }).strict(),
    description: '探しても分からず、間違えると先の仕事が無駄になることを、知っていそうな人に1つだけ聞く。書くとこの回は終わる。担当者が確かめて送り、答えが来たら、続きの回が始まる。' +
      '手順書・記録・資料を探せば分かることや、小さな不足は聞かない。個人情報（お客さまの連絡先など）は聞かない。要るなら、その用事を代わりにしてもらう形で聞く。\n' +
      'Ask one colleague one fact you could not find and must not guess. Ends this run; a person sends it, and the work goes on with the answer.',
  }
  return {
    specs: [spec],
    instructions: '',
    async execute(name, input) {
      const parsed = name === spec.name ? spec.schema.safeParse(input ?? {}) : null
      if (!parsed?.success) return JSON.stringify({ error: `question（${RUN_QUESTION_MAX}文字まで）、looked（${LOOKED_MAX}文字まで）、done（${DONE_MAX}文字まで）を書き、to は人の id か名前か null にしてください。` })
      const error = await ask(parsed.data as unknown as AskInput)
      return JSON.stringify(error ? { error } : { ok: true, note: 'この回は、ここで終わりです。' })
    },
  }
}
