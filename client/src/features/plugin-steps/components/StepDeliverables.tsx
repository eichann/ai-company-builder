import type { ReactNode } from 'react'
import { Sparkle } from '@phosphor-icons/react'
import type { LinkedPath, RecordViewSummary } from '../../../../shared/record-views'
import type { StepDeliverablesView } from '../../../../shared/step-deliverables'
import { runCommand } from '../../../shared/commands/commands'

interface Props {
  /** Read by the caller (`useStepDeliverables`): 「確かめて送る」 above rests on the same read. */
  view: StepDeliverablesView | null
  /** The 確かめる点 stand above the press that sends this: not said twice. */
  questionsShown: boolean
  /** A mail draft (the consultation's own card: the person checks the attached files and sends) or an approval request. */
  renderPrepared: (record: RecordViewSummary) => ReactNode
  /** A file the step made (opens in the app). */
  renderFile: (file: LinkedPath) => ReactNode
}

/**
 * At the top of a record's card: what a business plugin's step made for it (plugin-steps.md "What
 * the step made"; tasks-ui.md 「AI が用意したもの」 — 成果物は相談をさかのぼらずに届く): the points to
 * check, the files and the cover-mail draft, from the やること the step handed over. Nothing shows
 * while there is none.
 */
export function StepDeliverables({ view, questionsShown, renderPrepared, renderFile }: Props) {
  if (!view) return null
  return (
    <section aria-label="AI が用意したもの" className="mx-5 mt-5 rounded-control border border-ai-border bg-ai-bg px-4 py-3 text-small">
      <h3 className="flex items-center gap-1.5 text-small font-medium text-gray-700 dark:text-zinc-200">
        <Sparkle size={13} className="text-ai-icon" />AI が用意したもの
      </h3>
      <button type="button" onClick={() => void runCommand('record.open', { recordId: view.taskId })}
        className="mt-1 text-left text-link hover:underline">{view.title}</button>
      {view.questions && !questionsShown && (
        <div className="mt-2">
          <p className="text-caption font-medium text-gray-600 dark:text-zinc-300">確かめる点</p>
          <p className="whitespace-pre-wrap text-gray-700 dark:text-zinc-200">{view.questions}</p>
        </div>
      )}
      {view.files.length > 0 && (
        <div className="mt-2">
          <p className="text-caption font-medium text-gray-600 dark:text-zinc-300">ファイル</p>
          {view.files.map(f => <div key={f.path}>{renderFile(f)}</div>)}
        </div>
      )}
      {view.prepared.map(p => <div key={p.id} className="mt-2">{renderPrepared(p)}</div>)}
    </section>
  )
}
