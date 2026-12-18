import { useState } from 'react'
import { TOMARI_ASKED_WORDS as W, type TomariAskedRow } from '../../../../shared/tomari-asked'
import { TomariAnswerBox } from './TomariAskedPanel'

interface Props {
  row: TomariAskedRow
  /** The line says the consultation asks (`yourTurn`): its question and ［答える］ show here while it still asks. */
  asks: boolean
  onAnswer: (requestId: string, words: string) => Promise<{ text: string; ok: boolean }>
  onOpen: (row: TomariAskedRow) => void
}

/**
 * Under an app line of とまり's conversation (orchestrator design 2026-12-04 §2-3 (b) 2, stage 1): which handed
 * consultation the line is about, read now from 「頼んだこと」 (`tomariAskedRows`), and — on a line saying it asks — its
 * question with the same ［答える］ as the row's (the member's words as they are, to its next turn). Nothing of it is kept
 * in the line; once the request is no longer listed, the line shows its fixed words only.
 */
export function TomariLineAbout({ row, asks, onAnswer, onOpen }: Props) {
  const [answering, setAnswering] = useState(false)
  const [said, setSaid] = useState<{ text: string; ok: boolean } | null>(null)
  const showAsk = asks && !!row.question
  return (
    <div data-tomari-line-about={row.id} className="flex flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2">
        <span data-line-name className="min-w-0 truncate text-small text-text">{row.name}</span>
        {showAsk && row.answerable && (
          <button type="button" data-line-answer aria-expanded={answering} onClick={() => { setAnswering(a => !a); setSaid(null) }}
            className="shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised">［{W.answer}］</button>
        )}
        {!row.answerable && row.open?.kind === 'consultation' && (
          <button type="button" data-line-open onClick={() => onOpen(row)}
            className="shrink-0 rounded-control px-1.5 py-0.5 text-small text-link hover:bg-surface-raised">［{row.openWord}］</button>
        )}
      </div>
      {showAsk && !answering && <p data-line-question className="truncate text-caption font-normal text-text-muted">{W.question(row.name)}{row.question}</p>}
      {showAsk && row.answerable && answering && (
        <TomariAnswerBox row={row} onAnswer={onAnswer} onDone={outcome => { setSaid(outcome); if (outcome.ok) setAnswering(false) }} />
      )}
      {said && <p role={said.ok ? 'status' : 'alert'} className={`text-caption font-normal ${said.ok ? 'text-text-muted' : 'text-danger-text'}`}>{said.text}</p>}
    </div>
  )
}
