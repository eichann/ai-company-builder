import { ChatCircleDots } from '@phosphor-icons/react'
import type { AskedQuestionView } from '../../../../shared/types/run-questions'
import { RUN_QUESTION_WORDS as W } from '../../../shared/run-questions'

/**
 * What others' AIs ask the member, a line each at the top of the やること list: the same question as in 受け箱, opened to
 * its card. Nothing to tick (the answer ends it) and no count (受け箱's has it).
 */
export function AskedQuestions({ asked, onOpen }: { asked: readonly AskedQuestionView[]; onOpen: (questionId: string) => void }) {
  return (
    <ul data-asked-questions className="space-y-0.5">
      {asked.map(q => (
        <li key={q.id}>
          <button type="button" onClick={() => onOpen(q.id)} className="flex w-full items-start gap-2 rounded-control px-2.5 py-1.5 text-left hover:bg-surface-hover">
            <ChatCircleDots size={15} aria-hidden className="mt-[2px] shrink-0 text-text-muted" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body text-text">{q.question}</span>
              <span className="block truncate text-caption text-text-muted">{W.asked(W.someone(q.fromName))}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
