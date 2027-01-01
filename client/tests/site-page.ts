/** A page of a site as its own reader gives it, from HTML. jsdom draws nothing: each block is a line of its own, each cell stands in its row. */
import { JSDOM } from 'jsdom'
import { BROWSER_POINT_SCRIPT, readBrowserPageWords } from '../shared/browser-point'

export function readHtml(html: string) {
  const { window } = new JSDOM(`<!doctype html><style>a, span, button { display: inline }</style><body>${html}`, { runScripts: 'outside-only' })
  // Words under `data-side="n"` are drawn at one height, so they are one line as on a screen.
  window.Range.prototype.getBoundingClientRect = function (this: Range) {
    const side = this.startContainer.parentElement?.closest('[data-side]')?.getAttribute('data-side')
    return (side ? { top: Number(side) * 20, bottom: Number(side) * 20 + 10, height: 10 } : { top: 0, bottom: 0, height: 0 }) as DOMRect
  }
  // jsdom knows no `::before`: nothing is drawn there.
  const styleOf = window.getComputedStyle.bind(window)
  window.getComputedStyle = (el, pseudo) => (pseudo ? { content: 'none', backgroundImage: 'none' } as CSSStyleDeclaration : styleOf(el))
  return readBrowserPageWords(window.eval(BROWSER_POINT_SCRIPT))
}
