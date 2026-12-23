import { useCallback, useRef, useState, type ReactNode } from 'react'
import { MAIL_WORDS } from '../../../../shared/outbound-mail'

/**
 * A mail's whole text (`children`: `text` as drawn, its 要確認 marks as boxes), in a box that scrolls when it is long. The send
 * button lies below the box, so a text with more below its edge says so, and says when its end was reached (the line stays: nothing under it moves while scrolling).
 */
export function MailBody({ text, children }: { text: string; children: ReactNode }) {
  const [below, setBelow] = useState<'fits' | 'more' | 'end'>('fits')
  const observer = useRef<ResizeObserver | null>(null)
  const measure = (el: HTMLElement) => setBelow(el.scrollHeight - el.clientHeight <= 1 ? 'fits' : el.scrollHeight - el.clientHeight - el.scrollTop > 4 ? 'more' : 'end')
  // A callback ref, not an effect: measured when it is drawn and whenever its size or its text's changes (a box at its
  // full height keeps its size while what is typed into a mark makes the text longer).
  const box = useCallback((el: HTMLPreElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!el) return
    measure(el)
    observer.current = new ResizeObserver(() => measure(el))
    observer.current.observe(el)
    if (el.firstElementChild) observer.current.observe(el.firstElementChild)
  }, [])
  return (
    <>
      <pre key={text} ref={box} aria-label="本文" onScroll={e => measure(e.currentTarget)} className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-control bg-gray-50 p-2 font-sans text-xs text-gray-800 dark:bg-zinc-900 dark:text-zinc-200"><span className="block">{children}</span></pre>
      {below !== 'fits' && <p data-body-below={below} className={`mt-1 text-small ${below === 'more' ? 'font-medium text-warning-text' : 'text-text-muted'}`}>{below === 'more' ? MAIL_WORDS.bodyMore : MAIL_WORDS.bodyEnd}</p>}
    </>
  )
}
