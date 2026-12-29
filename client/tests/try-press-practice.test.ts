// 「試し場」の `pnpm try ui press-practice` (staging/try/press.cjs) against the real browser cards, drawn by the
// app's own components with their real press guard (useSettledPress): it counts a press on a card that sends to
// the practice site, and presses nothing for any other site, whatever windows are open.
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import React from 'react'

const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', { url: 'http://localhost:14103/' })
const w = dom.window
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'getComputedStyle'] as const) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: name === 'window' ? w : name === 'getComputedStyle' ? w.getComputedStyle.bind(w) : (w as unknown as Record<string, unknown>)[name] })
}
Object.assign(w.HTMLElement.prototype, { scrollIntoView() {} })
w.Element.prototype.getClientRects = function () { return [this.getBoundingClientRect()] as unknown as DOMRectList }
// Everything is on screen; the window is in front only while the focus is emulated, as in the app behind another.
let focused = false
w.document.hasFocus = () => focused
let pointed: Element | null = null
w.document.elementFromPoint = () => pointed
class Seen {
  constructor(private readonly tell: IntersectionObserverCallback) {}
  observe(target: Element) { queueMicrotask(() => this.tell([{ target, isIntersecting: true, intersectionRatio: 1 } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver)) }
  unobserve() {}
  disconnect() {}
}
Object.assign(globalThis, { IntersectionObserver: Seen, IS_REACT_ACT_ENVIRONMENT: false })
Object.assign(w, { IntersectionObserver: Seen })

const require = createRequire(import.meta.url)
const press = require('../../staging/try/press.cjs')
const { createRoot } = await import('react-dom/client')
const { PressAsk, SettledButton } = await import('../src/features/browser-plans/components/PressAsk')
const { InfoCard } = await import('../src/shared/ui/InfoCard')
const { BROWSER_WRITE_CARD_WORDS: W } = await import('../shared/browser-line-writes')

const HOST = press.PRACTICE.host as string
const APP = { isDestroyed: () => false, getURL: () => 'http://localhost:14103/' }
const site = (url: string, frames: string[] = []) => ({ isDestroyed: () => false, getURL: () => url, mainFrame: { framesInSubtree: [url, ...frames].map(u => ({ url: u })) } })

function appPage() {
  const log: string[] = []
  return {
    ...APP,
    log,
    debugger: {
      isAttached: () => false,
      attach: () => { log.push('attach') },
      detach: () => { log.push('detach') },
      sendCommand: async (_name: string, { enabled }: { enabled: boolean }) => { focused = enabled; log.push(`focus ${enabled}`) },
    },
    setBackgroundThrottling: () => {},
    mainFrame: {
      framesInSubtree: [],
      // As Electron does: the function arrives as text and runs in the page alone.
      executeJavaScript: async (code: string) => {
        pointed = [...w.document.querySelectorAll('button')].find(b => code.includes(JSON.stringify(b.textContent))) ?? null
        return (0, eval)(code)
      },
    },
  }
}

let root: ReturnType<typeof createRoot> | null = null
beforeEach(() => { root?.unmount(); focused = false; root = createRoot(w.document.getElementById('root') as HTMLElement) })
after(() => { root?.unmount(); w.close() })

async function draw(element: React.ReactElement) {
  root!.render(element)
  await new Promise(r => setTimeout(r, 30))
}

const sends: string[] = []
type Items = Array<{ label: string; value: string; byAi: boolean }>
/** As BrowserWriteCard holds it: a press that counted makes the card busy at once. */
function Held({ siteLabel, items }: { siteLabel: string; items: Items }) {
  const [busy, setBusy] = React.useState(false)
  return React.createElement(PressAsk, {
    label: '申請', press: { seq: 1, does: '申請を送る', address: '/api/apply', verb: '申請する', items }, picture: undefined,
    site: siteLabel, mine: [], readAt: () => '', written: [], until: null, problem: null, busy, blockRef: () => {}, more: null,
    onAnswer: (yes: boolean) => { setBusy(true); sends.push(`${siteLabel} ${yes}`) },
  })
}
const pressCard = (siteLabel: string, items: Items = [{ label: '件名', value: '名刺の印刷', byAi: true }]) => React.createElement(Held, { key: siteLabel, siteLabel, items })
const entrustCard = (siteLabel: string, onPress: () => void, withSite = true) => React.createElement(InfoCard, {
  label: '書き込み', state: 'ask', title: W.readyTitle, data: { 'data-write-phase': 'ready' },
  values: withSite ? [{ label: W.sendsTo, value: siteLabel }] : [],
  primary: React.createElement(SettledButton, { disabled: false, onPress, children: W.entrust }),
})

const run = (label: string, contents: unknown[], page = appPage(), tries = 30) =>
  press.pressPractice({ appWc: page, contents: () => [page, ...contents], isApp: (wc: unknown) => wc === page, label, tries, wait: () => new Promise(r => setTimeout(r, 150)) })

const PRACTICE_SITE = site(`https://${HOST}/`)

test('the card’s own words for where it sends are the ones the tool reads', () => {
  assert.equal(press.WORDS.sendsTo, W.sendsTo)
  assert.equal(press.WORDS.address, W.address)
  for (const said of [W.tooEarly, W.pressTooEarly, W.pressUnseen]) assert.ok(said.startsWith(press.WORDS.notYet), said)
})

test('［申請する］ on a card that sends to the practice site is counted once, with the focus given back', async () => {
  sends.length = 0
  await draw(pressCard(HOST))
  const page = appPage()
  assert.deepEqual(await run('申請する', [PRACTICE_SITE], page), { ok: true, pressed: '申請する', sendsTo: HOST })
  assert.deepEqual(sends, [`${HOST} true`])
  assert.deepEqual(page.log, ['attach', 'focus true', 'focus false', 'detach'])
})

test('［任せる］ too', async () => {
  let pressed = 0
  await draw(entrustCard(HOST, () => { pressed++; (w.document.querySelector('button') as HTMLButtonElement).disabled = true }))
  await run('任せる', [PRACTICE_SITE])
  assert.equal(pressed, 1)
})

test('a card for a real site is never pressed, also with a practice window open', async () => {
  for (const real of ['shop.example.com', `${HOST}.example.com`, `other.${HOST}`, '社内の申請', `${HOST}:8443`]) {
    sends.length = 0
    await draw(pressCard(real))
    await assert.rejects(run('申請する', [PRACTICE_SITE]), /送り先が練習用のサイト/, real)
    assert.deepEqual(sends, [], real)
  }
})

test('a real site’s window open refuses the press, whatever the card says, and the page is not touched', async () => {
  sends.length = 0
  await draw(pressCard(HOST))
  const windows = [
    [PRACTICE_SITE, site('https://shop.example.com/orders')],
    [site('https://shop.example.com/')],
    [site(`http://${HOST}/`)],
    [site(`https://${HOST}:8443/`)],
    [site('about:blank')],
    [site(`https://${HOST}/`, ['https://shop.example.com/frame'])],
    [],
  ]
  for (const contents of windows) {
    const page = appPage()
    await assert.rejects(run('申請する', contents, page), /練習用/)
    assert.deepEqual(page.log, [])
  }
  assert.deepEqual(sends, [])
})

test('a window that opens between two tries stops the press', async () => {
  sends.length = 0
  await draw(pressCard(HOST))
  const page = appPage()
  let looks = 0
  await assert.rejects(press.pressPractice({
    appWc: page, isApp: (wc: unknown) => wc === page, label: '申請する', wait: async () => {},
    contents: () => (++looks > 2 ? [page, PRACTICE_SITE, site('https://shop.example.com/')] : [page, PRACTICE_SITE]),
  }), /練習用でない画面/)
  assert.deepEqual(sends, [])
})

test('a card whose content changed after it was first looked at is not pressed', async () => {
  sends.length = 0
  await draw(pressCard(HOST))
  const page = appPage()
  await assert.rejects(press.pressPractice({
    appWc: page, contents: () => [page, PRACTICE_SITE], isApp: (wc: unknown) => wc === page, label: '申請する',
    wait: () => draw(pressCard(HOST, [{ label: '件名', value: '別の中身', byAi: true }])),
  }), /中身が変わりました/)
  assert.deepEqual(sends, [])
})

test('only a button of a browser card, and only when there is one of that name', async () => {
  let pressed = 0
  const outside = React.createElement('button', { onClick: () => { pressed++ } }, '送る')
  await draw(React.createElement('div', null, outside, pressCard(HOST)))
  await assert.rejects(run('送る', [PRACTICE_SITE]), /ボタンがありません/)
  await draw(React.createElement('div', null, pressCard(HOST), pressCard(HOST)))
  await assert.rejects(run('申請する', [PRACTICE_SITE]), /2個/)
  await draw(entrustCard(HOST, () => { pressed++ }, false))
  await assert.rejects(run('任せる', [PRACTICE_SITE]), /送り先が書かれていない/)
  assert.equal(pressed, 0)
})

test('a button that stays as it was, with nothing said, is pressed once only', async () => {
  let pressed = 0
  await draw(entrustCard(HOST, () => { pressed++ }))
  await run('任せる', [PRACTICE_SITE])
  assert.equal(pressed, 1)
})

test('a press the card did not count is said, not taken for sent', async () => {
  let asked = 0
  // The card's own press guard, with something on it never shown: it says 「まだ…」 and nothing goes.
  await draw(React.createElement(InfoCard, {
    label: '書き込み', state: 'ask', title: W.readyTitle, data: { 'data-write-phase': 'ready' }, values: [{ label: W.sendsTo, value: HOST }],
    primary: React.createElement(SettledButton, { disabled: false, goToUnseen: () => { asked++; return true }, onPress: () => assert.fail('pressed'), children: W.entrust }),
  }))
  await assert.rejects(run('任せる', [PRACTICE_SITE], appPage(), 20), /数えられませんでした/)
  assert.ok(asked > 1)
})

test('the door’s plain click and Enter leave a browser card’s buttons alone, except ［やめる］', async () => {
  const control = require('../../staging/try/control.cjs')
  // What jsdom lacks of what the door's in-page code uses.
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { configurable: true, get() { return (this as HTMLElement).textContent } })
  Object.assign(globalThis, { PointerEvent: w.MouseEvent, MouseEvent: w.MouseEvent })
  sends.length = 0
  await draw(pressCard('shop.example.com'))
  const button = [...w.document.querySelectorAll('button')].find(b => b.textContent === '申請する') as HTMLButtonElement
  assert.deepEqual(control.inPage({ act: 'click', target: '申請する', keep: press.CARD_BUTTONS }), { ok: false, card: true })
  assert.equal(control.inPage({ act: 'click', target: 'やめる', keep: press.CARD_BUTTONS }).ok, true)
  const run = async (_frame: unknown, code: string) => (0, eval)(code)
  const page = {
    isDestroyed: () => false, getURL: () => 'http://localhost:14103/', sendInputEvent: () => assert.fail('the key went'),
    executeJavaScript: (code: string) => run(null, code),
    mainFrame: { framesInSubtree: [{ executeJavaScript: (code: string) => run(null, code) }] },
  }
  const door = control.commands({ webContents: { getAllWebContents: () => [page] }, root: '/nowhere', devServerUrl: 'http://localhost:14103', turns: new EventTarget(), bringFront: () => {} })
  await assert.rejects(door.click({ args: ['申請する'] }), /press-practice/)
  button.focus()
  for (const key of ['Enter', 'Space']) await assert.rejects(door.press({ args: [key] }), /press-practice/, key)
  assert.deepEqual(sends, ['shop.example.com false'])
})
