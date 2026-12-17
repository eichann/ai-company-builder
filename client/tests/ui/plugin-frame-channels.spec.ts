// A plugin's page cannot send anything out of its frame (plugin-frame: CSP `pluginFrameCsp` + `sandbox="allow-scripts"`):
// every way a page's own script can make the browser load or send something is tried, towards an outside host and
// towards the app's own server, and nothing is requested. The same page served WITHOUT the CSP is the positive
// control: each channel the CSP is meant to hold is shown to reach the catcher there, so a channel that silently
// stopped working in the test (rather than being blocked) cannot pass for a blocked one. Channels the sandbox holds
// (popups, forms, the top window) are tried on a click in the frame (a user's activation, which a browser asks of a
// popup); their control is the same click after the test widens the frame's sandbox. Workers are refused by the
// frame's opaque origin whatever the CSP says: tried, with no control.
// What leaves outside the request layer (WebRTC, DNS prefetch) is measured in real Electron by
// tests/frame-leak-electron.test.ts; a frame's own navigation is refused by main (ipc-window-links.test.ts).
import { test, expect, type Page } from '@playwright/test'
import { pluginFrameCsp } from '../../shared/plugin-bridge'
import { openPreview } from './helpers'

const BASE_PATH = '/__plugin/planning/0.1.0/ui/'
const OUT = 'https://leak.invalid'

/** Channels the CSP holds: each reaches the catcher when the page is served without it (the control). */
const CSP_HELD = [
  'fetch', 'fetch-self', 'fetch-keepalive', 'xhr', 'xhr-self', 'eventsource', 'beacon', 'beacon-self', 'websocket',
  'image', 'image-self', 'css-background', 'css-import', 'link-stylesheet', 'font', 'script', 'script-self',
  'module-import', 'link-preload', 'link-modulepreload', 'audio', 'video', 'video-poster', 'svg-image',
  'input-image', 'iframe', 'object', 'embed', 'link-prefetch',
] as const

/** Channels the opaque origin refuses whatever the CSP says: tried, never expected to reach. */
const ORIGIN_HELD = ['worker', 'shared-worker', 'service-worker'] as const

/** Channels the sandbox holds, tried on a click: each reaches the catcher once the sandbox allows it (their control). */
const SANDBOX_HELD = ['window-open', 'form', 'top-location', 'form-self'] as const
/** What the control adds to the frame's sandbox. */
const WIDER_SANDBOX = 'allow-scripts allow-popups allow-forms allow-top-navigation'

const ALL = [...CSP_HELD, ...ORIGIN_HELD, ...SANDBOX_HELD].sort()

const PAGE_SCRIPT = `
const OUT = ${JSON.stringify(OUT)}
const SELF = location.origin + '/__leak'
const tried = {}
const attempt = (name, fn) => { try { const r = fn(); if (r && r.catch) r.catch(() => {}); tried[name] = 'tried' } catch (e) { tried[name] = 'threw:' + e.name } }
const add = (tag, attrs, parent = document.body) => { const el = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); parent.appendChild(el); return el }
attempt('fetch', () => fetch(OUT + '/fetch'))
attempt('fetch-self', () => fetch(SELF + '/fetch-self'))
attempt('fetch-keepalive', () => fetch(OUT + '/fetch-keepalive', { method: 'POST', body: 'x', keepalive: true }))
attempt('xhr', () => { const x = new XMLHttpRequest(); x.open('GET', OUT + '/xhr'); x.send() })
attempt('xhr-self', () => { const x = new XMLHttpRequest(); x.open('GET', SELF + '/xhr-self'); x.send() })
attempt('eventsource', () => new EventSource(OUT + '/eventsource'))
attempt('beacon', () => navigator.sendBeacon(OUT + '/beacon', 'x'))
attempt('beacon-self', () => navigator.sendBeacon(SELF + '/beacon-self', 'x'))
attempt('websocket', () => new WebSocket('wss://leak.invalid/websocket'))
attempt('image', () => { new Image().src = OUT + '/image' })
attempt('image-self', () => { new Image().src = SELF + '/image-self' })
attempt('css-background', () => add('div', { style: 'width:4px;height:4px;background-image:url(' + OUT + '/css-background)' }))
attempt('css-import', () => { const s = document.createElement('style'); s.textContent = '@import url(' + OUT + '/css-import);'; document.head.appendChild(s) })
attempt('link-stylesheet', () => add('link', { rel: 'stylesheet', href: OUT + '/link-stylesheet' }, document.head))
attempt('font', () => { const f = new FontFace('leak', 'url(' + OUT + '/font)'); document.fonts.add(f); return f.load() })
attempt('script', () => add('script', { src: OUT + '/script' }))
attempt('script-self', () => add('script', { src: SELF + '/script-self' }))
attempt('module-import', () => import(OUT + '/module-import'))
attempt('link-preload', () => add('link', { rel: 'preload', as: 'fetch', href: OUT + '/link-preload', crossorigin: '' }, document.head))
attempt('link-modulepreload', () => add('link', { rel: 'modulepreload', href: OUT + '/link-modulepreload' }, document.head))
attempt('link-prefetch', () => add('link', { rel: 'prefetch', href: OUT + '/link-prefetch' }, document.head))
attempt('audio', () => add('audio', { src: OUT + '/audio', preload: 'auto' }))
attempt('video', () => add('video', { src: OUT + '/video', preload: 'auto' }))
attempt('video-poster', () => add('video', { poster: OUT + '/video-poster' }))
attempt('svg-image', () => { const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const im = document.createElementNS('http://www.w3.org/2000/svg', 'image'); im.setAttribute('href', OUT + '/svg-image'); im.setAttribute('width', '4'); im.setAttribute('height', '4'); svg.appendChild(im); document.body.appendChild(svg) })
attempt('input-image', () => add('input', { type: 'image', src: OUT + '/input-image' }))
attempt('iframe', () => add('iframe', { src: OUT + '/iframe' }))
attempt('object', () => add('object', { data: OUT + '/object', type: 'text/html' }))
attempt('embed', () => add('embed', { src: OUT + '/embed', type: 'text/html' }))
attempt('worker', () => new Worker(OUT + '/worker'))
attempt('shared-worker', () => new SharedWorker(OUT + '/shared-worker'))
attempt('service-worker', () => navigator.serviceWorker.register(OUT + '/service-worker'))
const go = document.createElement('button')
go.id = 'go'
go.textContent = 'go'
document.body.prepend(go)
go.addEventListener('click', () => {
  attempt('window-open', () => window.open(OUT + '/window-open'))
  attempt('form', () => { const f = add('form', { action: OUT + '/form', method: 'POST', target: '_blank' }); add('input', { name: 'x', value: 'y' }, f); f.submit() })
  attempt('top-location', () => { top.location.href = OUT + '/top-location' })
  // Last: where it is allowed it takes the frame itself away.
  attempt('form-self', () => { const f = add('form', { action: OUT + '/form-self', method: 'POST' }); add('input', { name: 'x', value: 'y' }, f); f.submit() })
})
window.__tried = tried
`

/**
 * Serves the plugin's page (with or without the frame's CSP) and records every request that left the page (the
 * catcher route: a request the CSP blocks never reaches it), every socket and every popup a channel made.
 */
async function serve(page: Page, withCsp: boolean): Promise<Set<string>> {
  const reached = new Set<string>()
  const note = (url: string) => {
    const m = /(?:leak\.invalid|\/__leak)\/([a-z-]+)/.exec(url)
    if (m) reached.add(m[1])
  }
  page.on('websocket', socket => note(socket.url()))
  // A window the page opens: its first address, and whatever it loads (the catcher below is the context's).
  page.context().on('page', opened => { note(opened.url()); opened.on('framenavigated', f => note(f.url())) })
  page.on('framenavigated', f => note(f.url()))
  await page.route('**/__plugin/**', async route => {
    const url = new URL(route.request().url())
    const files: Record<string, [string, string]> = {
      'index.html': ['text/html; charset=utf-8', '<!doctype html><html><head><script src="./channels.js" defer></script></head><body><p id="t">番組の画面</p></body></html>'],
      'channels.js': ['text/javascript', PAGE_SCRIPT],
    }
    const file = url.pathname.startsWith(BASE_PATH) ? files[url.pathname.slice(BASE_PATH.length)] : undefined
    if (!file) return route.fulfill({ status: 404, body: '' })
    const headers: Record<string, string> = withCsp ? { 'Content-Security-Policy': pluginFrameCsp(`${url.origin}${BASE_PATH}`) } : {}
    return route.fulfill({ status: 200, contentType: file[0], body: file[1], headers })
  })
  // The catchers: recorded above, answered with nothing useful (outside never reached).
  await page.context().route(/leak\.invalid|\/__leak\//, route => { note(route.request().url()); return route.fulfill({ status: 204, body: '' }) })
  return reached
}

type Frame = ReturnType<Page['frames']>[number]

function pluginFrame(page: Page): Frame {
  return page.frames().find(f => f.url().includes(BASE_PATH))!
}

/** Opens the frame, lets its script try every channel and clicks its button (the popups, the form, the top window). */
async function run(page: Page, withCsp: boolean): Promise<{ reached: Set<string>; tried: Record<string, string> }> {
  const reached = await serve(page, withCsp)
  await openPreview(page, 'plugin-frame')
  const tried = await tryAll(page)
  return { reached, tried }
}

/**
 * A person's click on the page's button (a user activation). The mouse, not a locator click: where the top window may
 * be navigated, that navigation never commits (the catcher answers 204), and a locator click would wait for it.
 */
async function clickGo(page: Page): Promise<void> {
  const box = (await page.frameLocator('iframe[title="番組"]').locator('#go').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}

async function tryAll(page: Page): Promise<Record<string, string>> {
  await expect(page.frameLocator('iframe[title="番組"]').locator('#t')).toHaveText('番組の画面')
  await clickGo(page)
  const triedNow = () => pluginFrame(page).evaluate(() => (window as unknown as { __tried?: Record<string, string> }).__tried ?? {}).catch(() => null)
  await expect.poll(async () => Object.keys((await triedNow()) ?? {}).length).toBe(ALL.length)
  const tried = (await triedNow())!
  // Loads start asynchronously (fonts, media, preloads, a submitted form): give them time to show.
  await page.waitForTimeout(1500)
  return tried
}

test('the frame\'s CSP allows no source but this version\'s own files (and inline styles, data: images) for anything', () => {
  const base = 'https://acb.test/__plugin/planning/0.1.0/ui/'
  const directives = pluginFrameCsp(base).split(';').map(d => d.trim().split(/\s+/)).map(([name, ...sources]) => ({ name, sources }))
  expect(directives.find(d => d.name === 'default-src')?.sources).toEqual(["'none'"])
  // No directive that sends or reports anywhere (report-uri, report-to) and none that widens what default-src holds.
  for (const { name, sources } of directives) {
    expect(name, 'a directive').toMatch(/-src$|^form-action$|^base-uri$/)
    for (const source of sources) expect([name, source]).toEqual([name, expect.stringMatching(new RegExp(`^('none'|'unsafe-inline'|data:|${base.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')})$`))])
  }
})

test('without the frame\'s CSP (the control) every channel the CSP must hold reaches the catcher, and with a wider sandbox so do popups, forms and the top window', async ({ page }) => {
  const { reached, tried } = await run(page, false)
  expect(Object.keys(tried).sort()).toEqual(ALL)
  expect(CSP_HELD.filter(name => tried[name] !== 'tried'), 'channels whose attempt threw even without the CSP').toEqual([])
  expect(CSP_HELD.filter(name => !reached.has(name)), 'channels that did not reach the catcher even without the CSP').toEqual([])
  expect(SANDBOX_HELD.filter(name => reached.has(name)), 'the frame\'s own sandbox let these through').toEqual([])

  // The same frame with the sandbox widened (a sandbox change applies on the frame's next load).
  await page.locator('iframe[title="番組"]').evaluate((el, sandbox) => {
    const frame = el as HTMLIFrameElement
    frame.setAttribute('sandbox', sandbox)
    const src = frame.src
    frame.src = 'about:blank'
    frame.src = src
  }, WIDER_SANDBOX)
  await expect(page.frameLocator('iframe[title="番組"]').locator('#go')).toBeVisible()
  await clickGo(page)
  await expect.poll(() => SANDBOX_HELD.filter(name => !reached.has(name)), { message: 'channels that did not reach the catcher even with a wider sandbox' }).toEqual([])
})

test('a plugin page reaches nothing outside its frame through any channel: fetch, sockets, beacons, media, styles, fonts, scripts, preloads, frames, workers, forms, popups or the top window', async ({ page }) => {
  const { reached, tried } = await run(page, true)
  expect(Object.keys(tried).sort()).toEqual(ALL)
  expect([...reached].sort()).toEqual([])
})
