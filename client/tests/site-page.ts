/** A page of a site as its own reader gives it, from HTML. jsdom draws nothing: each block is a line of its own, each cell stands in its row. */
import { JSDOM } from 'jsdom'
import { BROWSER_POINT_SCRIPT, readBrowserPageWords } from '../shared/browser-point'

export function readHtml(html: string) {
  const { window } = new JSDOM(`<!doctype html><style>a, span, button { display: inline }</style><body>${html}`, { runScripts: 'outside-only' })
  window.Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0, height: 0 }) as DOMRect
  // jsdom knows no `::before`: nothing is drawn there.
  const styleOf = window.getComputedStyle.bind(window)
  window.getComputedStyle = (el, pseudo) => (pseudo ? { content: 'none', backgroundImage: 'none' } as CSSStyleDeclaration : styleOf(el))
  return readBrowserPageWords(window.eval(BROWSER_POINT_SCRIPT))
}
