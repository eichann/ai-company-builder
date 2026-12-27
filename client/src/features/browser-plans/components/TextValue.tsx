import { BROWSER_WRITE_CARD_WORDS as W } from '../../../../shared/browser-line-writes'
import { inPieces } from './SeenPieces'

/** A value of the member's own: a short one as it is, a long one or one of several lines by its length, whole one press away. */
export function TextValue({ text }: { text: string }) {
  const length = [...text].length
  if (length <= 80 && !text.includes('\n')) return <>{inPieces(text)}</>
  return (
    <details>
      <summary data-row-piece className="cursor-pointer text-small text-text-muted hover:text-text">{W.ownValueLength(length)}</summary>
      <p className="mt-1 whitespace-pre-wrap break-words">{text}</p>
    </details>
  )
}
