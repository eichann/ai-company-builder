/**
 * The demo is one HTML file, opened two ways: straight in a browser, and in the app's own HTML viewer
 * (client/shared/doc-frame.ts `docFrameCsp`), whose rules are narrower. This file is what makes the second work, with no
 * rule of the viewer loosened. Imported first by main.tsx: the app's stores read the storage as they load.
 *
 * - Storage: the viewer gives a page no origin, and reading `localStorage` there throws. A stand-in in memory takes its
 *   place, for this page only and gone with it.
 * - Frames: the viewer lets a page open no address in a frame (`blob:` included). A frame whose document is written in
 *   the page itself (`srcdoc`) opens no address, so that is how the plugin's screens are shown.
 */
const memory = (): Storage => {
  const kept = new Map<string, string>()
  // Kept values are the object's own keys too, as in a real one (main.tsx reads them with Object.keys).
  const methods: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'clear' | 'key'> = {
    getItem: k => kept.get(String(k)) ?? null,
    setItem: (k, v) => { kept.set(String(k), String(v)) },
    removeItem: k => { kept.delete(String(k)) },
    clear: () => { kept.clear() },
    key: i => [...kept.keys()][i] ?? null,
  }
  return new Proxy(methods as Storage, {
    get: (t, k) => (k === 'length' ? kept.size : Reflect.get(t, k) ?? (typeof k === 'string' ? kept.get(k) : undefined)),
    ownKeys: () => [...kept.keys()],
    getOwnPropertyDescriptor: (_t, k) => (kept.has(String(k)) ? { value: kept.get(String(k)), writable: true, enumerable: true, configurable: true } : undefined),
  })
}
const readable = (name: 'localStorage' | 'sessionStorage') => { try { void window[name].length; return true } catch { return false } }
/** The page has an origin of its own: what it keeps outlives a reload, and it may save a file. False in the app's viewer. */
export const HAS_ORIGIN = readable('localStorage') && readable('sessionStorage')
if (!HAS_ORIGIN) for (const name of ['localStorage', 'sessionStorage'] as const) Object.defineProperty(window, name, { value: memory(), configurable: true })

const pages = new Map<string, string>()
let made = 0
/** An address for one screen's document, for the app's plugin frame (`frameUrl`): each call is a new one. */
export function pageAddress(html: string): string {
  const at = `demo-screen:${++made}`
  pages.set(at, html)
  return at
}
/** The frame that shows the document of an address given by `pageAddress` (once it is in the page). */
export const SHOWN_AT = 'data-demo-page'
// The real plugin frame knows only an address (`src`), and the app is not changed for a demo: the address of a page kept
// here becomes the document itself as it is set. Were it set another way, the frame would show nothing and the export's
// trial would refuse the demo (plugin-kit/src/demo/play.ts).
const setAttribute = Element.prototype.setAttribute
HTMLIFrameElement.prototype.setAttribute = function (this: HTMLIFrameElement, name: string, value: string) {
  const html = name === 'src' ? pages.get(value) : undefined
  if (html === undefined) return setAttribute.call(this, name, value)
  setAttribute.call(this, SHOWN_AT, value)
  setAttribute.call(this, 'srcdoc', html)
}
