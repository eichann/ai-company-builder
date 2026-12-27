// A plugin's screen in Chromium (plugin-frame.md): the real frame (`sandbox="allow-scripts"`, no
// same-origin) with the CSP `acb-plugin://` gives (`pluginFrameCsp`) reaches no network, not the
// app's window, electronAPI or storage, gets its bridge port once, and only calls on it reach main. The page is served from this preview server's own origin on purpose: even
// same-origin, the sandbox makes it a stranger.
import { test, expect, type Frame, type Page } from '@playwright/test'
import { pluginFrameCsp } from '../../shared/plugin-bridge'
import { NOT_PRESSED_TEXT } from '../../shared/plugin-bridge-ops'
import { expectNoPageErrors, openPreview } from './helpers'

const BASE_PATH = '/__plugin/planning/0.1.0/ui/'

const FILES: Record<string, [string, string]> = {
  'index.html': ['text/html; charset=utf-8', '<!doctype html><html><head><link rel="stylesheet" href="./app.css"><script src="./app.js"></script><script>window.__inline = 1</script><script src="/__plugin/planning/0.2.0/ui/app.js"></script></head><body><p id="t">番組の画面</p><img src="https://example.com/pixel.png"></body></html>'],
  'app.js': ['text/javascript', `window.__ports = 0
window.addEventListener('message', event => {
  if (!event.ports[0]) return
  window.__ports += 1
  window.__hello = event.data
  window.__port = event.ports[0]
  window.__answers = []
  window.__port.onmessage = e => window.__answers.push(e.data)
})`],
  'app.css': ['text/css', 'p { color: rgb(1, 2, 3); }'],
  // A screen with ［外で開く］ that also asks on its own load, with nobody pressing.
  'press.html': ['text/html; charset=utf-8', '<!doctype html><html><head><script src="./press.js"></script></head><body><p id="t">番組の画面</p><button id="open" type="button">外で開く</button></body></html>'],
  'press.js': ['text/javascript', `window.__answers = []
window.addEventListener('message', event => {
  // The app's window asks the screen to ask (a stand-in for the screen's own timer: no read of Playwright's in the frame).
  if (event.data && typeof event.data.askAs === 'number') { window.__open(event.data.askAs); return }
  const port = event.ports[0]
  if (!port) return
  // A save goes with each ask (id + 100; its answers are not kept): main says whether the person's press came with it.
  port.onmessage = e => { if (e.data.id < 100) window.__answers.push(e.data) }
  window.__open = id => {
    port.postMessage({ id, op: 'ui.open', args: { target: 'outside', recordId: 'program_plan-abc123' } })
    port.postMessage({ id: id + 100, op: 'records.act', args: { n: id } })
  }
  // The screen asks by itself, with nobody pressing: later than a press lasts (5 s in Chromium), so the activation
  // Playwright's own page reads give the window (they run as a gesture) has lapsed by then.
  setTimeout(() => window.__open(1), 7000)
  document.getElementById('open').onclick = () => window.__open(2)
})`],
  // A screen that takes its record on and, once that is saved, starts the AI: one press for both (`wait`: a slow save, in ms).
  'proceed.html': ['text/html; charset=utf-8', '<!doctype html><html><head><script src="./proceed.js"></script></head><body><p id="t">番組の画面</p><button id="go" type="button">依頼を出す</button><button id="slow" type="button">遅い時</button><p id="said"></p></body></html>'],
  'proceed.js': ['text/javascript', `window.addEventListener('message', event => {
  const port = event.ports[0]
  if (!port) return
  let last = 0
  const waiting = new Map()
  port.onmessage = e => { waiting.get(e.data.id)?.(e.data); waiting.delete(e.data.id) }
  const ask = (op, args) => new Promise(done => { const id = ++last; waiting.set(id, done); port.postMessage({ id, op, args }) })
  const proceed = async wait => {
    await ask('records.act', { recordId: 'program_plan-abc123', action: 'proceed' })
    await new Promise(done => setTimeout(done, wait))
    const started = await ask('runs.start', { recordId: 'program_plan-abc123', step: 'apply' })
    document.getElementById('said').textContent = started.ok ? '始まりました' : started.error.code
  }
  document.getElementById('go').onclick = () => proceed(1000)
  document.getElementById('slow').onclick = () => proceed(7000)
})`],
}

async function servePlugin(page: Page) {
  const network: string[] = []
  await page.route('**/__plugin/**', async route => {
    const url = new URL(route.request().url())
    const name = url.pathname.startsWith(BASE_PATH) ? url.pathname.slice(BASE_PATH.length) : ''
    const file = FILES[name]
    if (!file) { network.push(url.pathname); return route.fulfill({ status: 404, body: '' }) }
    return route.fulfill({ status: 200, contentType: file[0], body: file[1], headers: { 'Content-Security-Policy': pluginFrameCsp(`${url.origin}${BASE_PATH}`) } })
  })
  // Anything else the frame might reach: recorded, never answered from outside.
  await page.route(/example\.com|\/api\//, route => { network.push(route.request().url()); return route.abort() })
  return network
}

async function pluginFrame(page: Page): Promise<Frame> {
  await expect(page.frameLocator('iframe[title="番組"]').locator('#t')).toHaveText('番組の画面')
  const frame = page.frames().find(f => f.url().includes(BASE_PATH))!
  await expect.poll(() => frame.evaluate(() => (window as unknown as { __ports: number }).__ports)).toBe(1)
  return frame
}

test('the frame reaches no network, not the app\'s window, electronAPI, storage or cookies', async ({ page }) => {
  const network = await servePlugin(page)
  const state = await openPreview(page, 'plugin-frame')
  const frame = await pluginFrame(page)

  const tried = await frame.evaluate(async () => {
    const w = window as unknown as Record<string, unknown>
    const out: Record<string, string> = {}
    const attempt = async (name: string, fn: () => unknown) => { try { await fn(); out[name] = 'reached' } catch (e) { out[name] = `refused:${(e as Error).name}` } }
    await attempt('fetch same server', () => fetch('/api/companies'))
    await attempt('fetch outside', () => fetch('https://example.com/'))
    await attempt('xhr', () => new Promise((resolve, reject) => { const x = new XMLHttpRequest(); x.onload = resolve; x.onerror = () => reject(new TypeError('xhr')); x.open('GET', '/api/x'); x.send() }))
    await attempt('websocket', () => new Promise((resolve, reject) => { const s = new WebSocket('wss://example.com/'); s.onopen = resolve; s.onerror = () => reject(new TypeError('ws')) }))
    await attempt('localStorage', () => localStorage.getItem('acb-secret'))
    await attempt('indexedDB', () => indexedDB.open('x'))
    await attempt('cookie', () => document.cookie)
    await attempt('parent electronAPI', () => { if (!(parent as unknown as { electronAPI?: unknown }).electronAPI) throw new TypeError('none') })
    await attempt('parent document', () => parent.document.title)
    out.ownElectronAPI = typeof w.electronAPI
    out.inline = String(w.__inline)
    out.popup = String(window.open('https://example.com/'))
    // A beacon is queued (true) and then refused by the CSP: the network list below stays empty.
    navigator.sendBeacon('/api/beacon', 'x')
    out.style = getComputedStyle(document.getElementById('t')!).color
    return out
  })
  expect(tried['fetch same server']).toBe('refused:TypeError')
  expect(tried['fetch outside']).toBe('refused:TypeError')
  expect(tried.xhr).toBe('refused:TypeError')
  expect(tried.websocket).toBe('refused:TypeError')
  for (const k of ['localStorage', 'indexedDB', 'cookie', 'parent electronAPI', 'parent document']) expect(tried[k], k).toBe('refused:SecurityError')
  expect(tried.ownElectronAPI).toBe('undefined')
  // An inline script and another version's script never ran; the package's own style applied.
  expect(tried.inline).toBe('undefined')
  expect(tried.popup).toBe('null')
  expect(tried.style).toBe('rgb(1, 2, 3)')
  await page.waitForTimeout(200)
  expect(network).toEqual([])
  expectNoPageErrors(state)
})

test('the port is handed once; only calls on it reach main, the window\'s messages reach nothing', async ({ page }) => {
  await servePlugin(page)
  await openPreview(page, 'plugin-frame')
  const frame = await pluginFrame(page)
  expect(await frame.evaluate(() => (window as unknown as { __hello: unknown }).__hello)).toEqual({ type: 'acb-bridge', bridge: 1, appOps: ['ui.open', 'screen.context', 'consult.events', 'documents.read', 'consult.open', 'ui.confirm', 'ui.open_mail', 'documents.make'] })

  await frame.evaluate(() => {
    const port = (window as unknown as { __port: MessagePort }).__port
    port.postMessage({ id: 1, op: 'records.query', args: { type: 'program_plan' } })
    port.postMessage({ id: 2, op: 'approvals.approve', args: { approvalId: 'x' } })
    port.postMessage({ id: 3, op: 'ui.open', args: { target: 'record', recordId: 'program_plan-abc123' } })
    // Outside the port: nothing listens.
    parent.postMessage({ id: 4, op: 'records.get', args: { recordId: 'program_plan-abc123' } }, '*')
  })
  const received = page.getByRole('list', { name: '本体が受け取ったもの' })
  await expect(received.getByRole('listitem')).toHaveText([
    'main co-preview planning@0.1.0 records.query {"type":"program_plan"}',
    'main co-preview planning@0.1.0 approvals.approve {"approvalId":"x"}',
    'open {"target":"record","recordId":"program_plan-abc123"}',
  ])
  await expect.poll(() => frame.evaluate(() => (window as unknown as { __answers: unknown[] }).__answers.length)).toBe(3)
  const answers = await frame.evaluate(() => (window as unknown as { __answers: Array<{ id: number }> }).__answers.sort((a, b) => a.id - b.id))
  expect(answers).toEqual([
    { id: 1, ok: true, data: { total: 0, records: [] } },
    { id: 2, ok: false, error: { code: 'UNKNOWN_OP', message: 'unknown op' } },
    { id: 3, ok: true, data: null },
  ])
  // The server has no such operation: the person reads it above the screen, which goes on (the same frame, its port kept).
  await expect(page.getByText('この画面の一部は、いまは使えません。管理者に相談してください。')).toBeVisible()
  await frame.evaluate(() => { (window as unknown as { __port: MessagePort }).__port.postMessage({ id: 5, op: 'me.roles' }) })
  await expect.poll(() => frame.evaluate(() => (window as unknown as { __answers: unknown[] }).__answers.length)).toBe(4)

  // The frame loads again (in the app a frame's navigation is refused; here the reload goes through): no second port.
  await frame.evaluate(() => location.reload())
  await expect(page.frameLocator('iframe[title="番組"]').locator('#t')).toHaveText('番組の画面')
  const reloaded = page.frames().find(f => f.url().includes(BASE_PATH))!
  await page.waitForTimeout(200)
  expect(await reloaded.evaluate(() => (window as unknown as { __ports: number }).__ports)).toBe(0)
})

test('a screen opens the browser, and its save is marked pressed, only on a press inside it while it is seen: not on its own load, not while the person types elsewhere in ACB, not once hidden', async ({ page }) => {
  const network = await servePlugin(page)
  // A screen of ui.app 3: its saves are marked when the person's press comes with them.
  const state = await openPreview(page, 'plugin-frame', { entry: 'press.html', app: '3' })
  // Nothing touches the page until the screen has asked by itself: every read of Playwright's counts as a press.
  await page.waitForTimeout(8000)
  const inFrame = page.frameLocator('iframe[title="番組"]')
  const frame = page.frames().find(f => f.url().includes(`${BASE_PATH}press.html`))!
  type Answer = { id: number }
  const answers = () => frame.evaluate(() => (window as unknown as { __answers: Answer[] }).__answers)
  const received = page.getByRole('list', { name: '本体が受け取ったもの' })
  const opened = received.getByRole('listitem').filter({ hasText: /^outside / })
  const saves = received.getByRole('listitem').filter({ hasText: /records\.act/ })
  const save = (n: number, pressed: boolean) => `main co-preview planning@0.1.0 records.act {"n":${n}}${pressed ? ' pressed' : ''}`
  const refused = (id: number) => ({ id, ok: false, error: { code: 'NOT_PRESSED', message: NOT_PRESSED_TEXT } })
  // The app's window asks the screen to ask now (no read inside the frame, nothing moves the focus).
  const screenAsks = (id: number) => page.evaluate(n => (document.querySelector('iframe[title="番組"]') as HTMLIFrameElement).contentWindow!.postMessage({ askAs: n }, '*'), id)

  // On its own, nobody pressing: refused with the fixed words, nothing reached main.
  await expect.poll(answers).toEqual([refused(1)])
  await expect(saves).toHaveText([save(1, false)])
  await expect(opened).toHaveCount(0)

  // A real press inside the sandboxed frame, with nothing read before it for longer than a press lasts: main is asked.
  const box = (await inFrame.getByRole('button', { name: '外で開く' }).boundingBox())!
  await page.waitForTimeout(6000)
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(opened).toHaveText(['outside co-preview planning@0.1.0 program_plan-abc123'])
  await expect(saves).toHaveText([save(1, false), save(2, true)])
  expect((await answers())[1]).toEqual({ id: 2, ok: true, data: null })

  // The person types in ACB beside the screen (the window is active), and the screen asks then: refused.
  await page.getByLabel('相談の入力').click()
  await page.keyboard.type('来週の予定')
  await screenAsks(3)
  await expect.poll(async () => (await answers()).length).toBe(3)
  expect((await answers())[2]).toEqual(refused(3))
  await expect(saves).toHaveText([save(1, false), save(2, true), save(3, false)])

  // Right after a press inside the screen, but the screen is no longer seen (opacity 0; its frame keeps the focus): refused.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(opened).toHaveCount(2)
  await page.locator('iframe[title="番組"]').evaluate(el => { (el as HTMLElement).style.opacity = '0' })
  await screenAsks(4)
  await expect.poll(async () => (await answers()).length).toBe(5)
  expect((await answers())[4]).toEqual(refused(4))
  await expect(opened).toHaveCount(2)
  await expect(saves).toHaveText([save(1, false), save(2, true), save(3, false), save(2, true), save(4, false)])
  expect(network).toEqual([])
  expectNoPageErrors(state)
})

test('one press takes a record on and then starts the AI: both are marked pressed; after a save longer than a press lasts, the start is not', async ({ page }) => {
  await servePlugin(page)
  const state = await openPreview(page, 'plugin-frame', { entry: 'proceed.html', app: '3' })
  const inFrame = page.frameLocator('iframe[title="番組"]')
  const received = page.getByRole('list', { name: '本体が受け取ったもの' }).getByRole('listitem')
  const [go, slow] = [await inFrame.getByRole('button', { name: '依頼を出す' }).boundingBox(), await inFrame.getByRole('button', { name: '遅い時' }).boundingBox()]
  const press = (at: typeof go) => page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2)
  const act = 'main co-preview planning@0.1.0 records.act {"recordId":"program_plan-abc123","action":"proceed"} pressed'
  const start = 'main co-preview planning@0.1.0 runs.start {"recordId":"program_plan-abc123","step":"apply"}'

  // Reads of Playwright's in the page count as a press: none until both calls have had their time.
  await page.waitForTimeout(6000)
  await press(go)
  await page.waitForTimeout(2000)
  await expect(received).toHaveText([act, `${start} pressed`])

  await page.waitForTimeout(6000)
  await press(slow)
  await page.waitForTimeout(8000)
  await expect(received).toHaveText([act, `${start} pressed`, act, start])
  expectNoPageErrors(state)
})
