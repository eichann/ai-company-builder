// A scheduled job's run hands back the one やること it made (jobs.md "The app's runner"): `job_report` keeps
// its title and summary in main for the run's finish — the server makes the やること (owner-only, one per
// occurrence); the AI never creates one. Only a consultation main holds a job run for gets it (made per turn
// by `records/tool-providers.ts`); it calls nothing on the server.
import { z } from 'zod'
import { JOB_TASK_SUMMARY_MAX, JOB_TASK_TITLE_MAX } from '../../../../shared/core/jobs'
import { JOB_REPORT_TOOL, JOB_STEP_TOOL } from '../../../shared/ai-turn-steps/job'
import { JOB_STEP_NOTE_MAX } from '../../../../shared/core/cloud-continue'
import type { ExtraRecordTools, RecordToolDescriptor } from '../../records/tools'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'

/** A job run's report (job-runs.ts `reporter`): null: done; `note`: done, and what to say of it; a text: refused, and why. `makesTask` false for a timed plugin step's run (it ends the occurrence only). */
export type JobReport = ((result: unknown) => Promise<string | { note: string } | null>) & { makesTask?: boolean }

export function createJobReportTools(report: JobReport): ExtraRecordTools {
  // A timed plugin step's run (schema 7) makes no やること: its title only names what it did (never 「作りました」 for one).
  const makesTask = report.makesTask !== false
  const spec: RecordToolDescriptor = {
    name: JOB_REPORT_TOOL, readOnly: false,
    display: recordToolDisplay(JOB_REPORT_TOOL),
    schema: z.object({
      title: z.string().min(1).max(JOB_TASK_TITLE_MAX).describe(makesTask ? `私へのやることの名前（1行、${JOB_TASK_TITLE_MAX}文字まで）` : `したことの短い名前（1行、${JOB_TASK_TITLE_MAX}文字まで）`),
      summary: z.string().max(JOB_TASK_SUMMARY_MAX).optional().describe(`作ったもの・確かめてほしいことの短い説明（${JOB_TASK_SUMMARY_MAX}文字まで）`),
    }).strict(),
    description: makesTask
      ? '自動の仕事の最後に1回だけ呼ぶ：私へのやることの名前と説明を渡す（やることはアプリが作る。自分で records_create はしない）。\n' +
        'Call once at the end of a scheduled job: the title (and a short summary) of the one task the app makes for the member.'
      : '自動の仕事（業務プラグインの手順）の最後に1回だけ呼ぶ：したことの短い名前と説明を渡して、この回を終える（やることは作られない）。\n' +
        'Call once at the end of a scheduled plugin step: a short title (and summary) of what it did; this ends the run (no task is made).',
  }
  return {
    specs: [spec],
    instructions: makesTask ? `自動の仕事は、最後に ${JOB_REPORT_TOOL} でやることの名前を渡して終える。` : `自動の仕事は、最後に ${JOB_REPORT_TOOL} でしたことを渡して終える。`,
    async execute(name, input) {
      if (name !== spec.name) return JSON.stringify({ error: 'この道具はありません。' })
      const parsed = spec.schema.safeParse(input ?? {})
      if (!parsed.success) return JSON.stringify({ error: '入力が正しくありません。' })
      // The run is finished here: the answer is the server's (made, or refused — the AI must not claim it then).
      const said = await report({ title: parsed.data.title, summary: parsed.data.summary ?? null })
      const refused = typeof said === 'string' ? said : null
      return JSON.stringify(refused ? { error: refused } : { ok: true, note: makesTask ? 'やることを作りました。これで終えてください。' : `この回を終えました。これで終えてください。${typeof said === 'object' && said ? said.note : ''}` })
    },
  }
}

/**
 * クラウド実行 Level 2–3: an `auto` job's run keeps one meeting's note on ACB as soon as it is done (`job_step`), so that if this
 * PC goes away the member's cloud runner continues from the next meeting instead of reading this one again. Only a
 * consultation main holds such a run for gets it.
 */
export function createJobStepTools(step: (input: { meetingId: string; note: string }) => Promise<string | null>): ExtraRecordTools {
  const spec: RecordToolDescriptor = {
    name: JOB_STEP_TOOL, readOnly: false,
    display: recordToolDisplay(JOB_STEP_TOOL),
    schema: z.object({
      meetingId: z.string().min(1).max(200).describe('まとめた会議の id（この回で見つかった会議）'),
      note: z.string().min(1).max(JOB_STEP_NOTE_MAX).describe(`その会議のまとめ（${JOB_STEP_NOTE_MAX}文字まで）`),
    }).strict(),
    description: '会議を1件まとめ終えるたびに呼ぶ：その会議のまとめを ACB に残す（PC が使えなくなっても、クラウドが次の会議から続けられる）。\n' +
      'Call after each meeting: keeps that meeting\'s note on ACB so the run can continue elsewhere from the next one.',
  }
  return {
    specs: [spec],
    instructions: `会議を1件まとめ終えるたびに ${JOB_STEP_TOOL} でそのまとめを残す。最後の ${JOB_REPORT_TOOL} はそれらから作る。`,
    async execute(name, input) {
      if (name !== spec.name) return JSON.stringify({ error: 'この道具はありません。' })
      const parsed = spec.schema.safeParse(input ?? {})
      if (!parsed.success) return JSON.stringify({ error: '入力が正しくありません。' })
      const data = parsed.data as { meetingId: string; note: string }
      const refused = await step({ meetingId: data.meetingId, note: data.note })
      return JSON.stringify(refused ? { error: refused } : { ok: true, note: 'まとめを残しました。次の会議に進んでください。' })
    },
  }
}
