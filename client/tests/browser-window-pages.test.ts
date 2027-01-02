/**
 * The page the operator is shown (the site's own window, or the second one the site opened) and its real input: a press and
 * a key go only where the operator looked, whole or not at all, and once the page shown is another one, nothing seen before
 * counts. The shell's real code over a stand-in for Electron, so it runs in a pull request; that the input is taken as a
 * person's is the real Electron's to show (browser-second-window-electron.test.ts and its neighbours, macOS).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { withoutComments } from '../../shared/testing/module-imports'
import type * as Fake from './browser-window-fake/electron'
import { engine, newPartition, opened, operated, until } from './browser-window-fake/window'
import { BROWSE_CLICKED_SCRIPT, BROWSE_DATE_KIND_SCRIPT, BROWSER_FIELD_HEADINGS_SCRIPT, BROWSER_SNAPSHOT_SCRIPT, browseAimScript, browseDropScript, browseFileFieldScript, browseFileHeldScript, browseFocusScript, browsePointScript, browsePutDateScript, browseScrollScript, browseSelectScript } from '../shared/browser-browse-script'
import { BROWSER_CHOICES_SCRIPT } from '../shared/browser-choices'
import type { InputPage } from '../electron/browser-window-input'
import { BROWSER_POINT_SCRIPT, browserPointMarkScript } from '../shared/browser-point'
import { browserAccountMarkerScript, type BrowserBrowseAction, type BrowserPageSnapshot } from '../shared/browser-browse'
import { BROWSER_ENTERED_TOOK_SCRIPT, browserEnteredFromScript, browserEnteringScript, type EnteredField } from '../shared/browser-entered'
import { BROWSER_FILLED_PLACES_SCRIPT } from '../shared/browser-filled-picture'
import type { HeldPageWrite } from '../shared/browser-frame-writes'

const go = () => new AbortController().signal
const POINT = { x: 10, y: 20 }
/** A page with one button (1), that answers as the scripts of main's own world do. `name` is its one field's heading. */
function page(contents: Fake.FakeContents, path: string, more: { point?: unknown; heading?: string } = {}) {
  const answers: Record<string, unknown> = {
    [BROWSER_SNAPSHOT_SCRIPT]: { address: `https://op.test${path}`, elements: [{ ref: 1, role: 'button', name: '保存' }] },
    [browsePointScript(1)]: more.point ?? { ok: true, ...POINT },
    [browseAimScript({ do: 'click', x: 5, y: 6 })!]: { ok: true, role: 'button', logLabel: 'b' },
    [browseAimScript({ do: 'type' })!]: { ok: true, role: 'textbox', logLabel: 'b' },
    [browseAimScript({ do: 'key', key: 'Enter' })!]: { ok: true, role: 'button', logLabel: 'b' },
    [browseAimScript({ do: 'key', key: 'Tab' })!]: { ok: true, role: 'button', logLabel: 'b' },
    [BROWSE_CLICKED_SCRIPT]: { el: { role: 'button', name: '保存' } },
    [BROWSER_FIELD_HEADINGS_SCRIPT]: [['title', more.heading ?? '件名', false]],
  }
  contents.world = asked => {
    const code = asked.endsWith(BROWSER_SNAPSHOT_SCRIPT) ? BROWSER_SNAPSHOT_SCRIPT : asked
    return code === browseFocusScript(1) ? true : code in answers ? JSON.stringify(answers[code]) : null
  }
}
const kinds = (contents: Fake.FakeContents) => contents.inputs.map(i => i.type)
/** The site's second window, there with its page. */
async function withSecond(w: Awaited<ReturnType<typeof operated>>) {
  const s = w.second('https://op.test/pick')
  page(s.contents, '/pick')
  // Chromium opens its address itself, once the gate is on.
  await until(() => s.contents.debugger.commands.includes('Page.addScriptToEvaluateOnNewDocument'))
  await new Promise(r => setTimeout(r, 20))
  await s.contents.loadURL('https://op.test/pick')
  return s
}
const pictured = (contents: Fake.FakeContents) => contents.debugger.commands.filter(c => c === 'Page.captureScreenshot').length
const drawn = (method: string) => (method === 'Page.captureScreenshot' ? { data: 'AAAA' } : {})

void test('a press, a key and a typing are the window\'s real input, in a person\'s order, where the operator looked; none once it has the window no more', async () => {
  const w = await operated()
  page(w.contents, '/')
  const { browse } = w.window
  assert.equal((await browse.snapshot())?.address, '/')
  assert.equal((await browse.act({ do: 'click', ref: 1 }, go())).outcome, 'ok')
  const at = { ...POINT }
  assert.deepEqual(w.contents.inputs.splice(0), [{ type: 'mouseMove', ...at }, { type: 'mouseDown', ...at, button: 'left', clickCount: 1 }, { type: 'mouseUp', ...at, button: 'left', clickCount: 1 }])
  assert.equal((await browse.act({ do: 'click', x: 5, y: 6 }, go())).outcome, 'ok')
  assert.deepEqual(w.contents.inputs.splice(0).map(i => [i.type, i.x, i.y]), [['mouseMove', 5, 6], ['mouseDown', 5, 6], ['mouseUp', 5, 6]])
  assert.equal((await browse.act({ do: 'key', key: 'Enter' }, go())).outcome, 'ok')
  assert.equal((await browse.act({ do: 'key', key: 'Tab' }, go())).outcome, 'ok')
  assert.deepEqual(w.contents.inputs.splice(0).map(i => [i.type, i.keyCode]), [['keyDown', 'Return'], ['char', 'Return'], ['keyUp', 'Return'], ['keyDown', 'Tab'], ['keyUp', 'Tab']])
  assert.equal((await browse.act({ do: 'type', ref: 1, text: '山田' }, go())).outcome, 'ok')
  assert.deepEqual(w.contents.debugger.sent.filter(c => c.method === 'Input.insertText').map(c => c.params), [{ text: '山田' }])
  await browse.leave()
  for (const action of [{ do: 'click', ref: 1 }, { do: 'key', key: 'Enter' }, { do: 'type', ref: 1, text: 'a' }] as const) assert.equal((await browse.act(action, go())).outcome, 'failed')
  assert.equal(await browse.snapshot(), null, 'nor is anything read')
  assert.deepEqual(w.contents.inputs, [])
  assert.equal(w.contents.debugger.commands.filter(c => c === 'Input.insertText').length, 1)
  w.window.close()
})

void test('stopped in the middle of a press or a key: what went down comes up, and nothing more is pressed; a page that goes at it is not asked again', async () => {
  for (const [action, down, up] of [[{ do: 'click', ref: 1 }, 'mouseDown', 'mouseUp'], [{ do: 'key', key: 'Enter' }, 'keyDown', 'keyUp']] as const) {
    let stopped = false
    const w = await opened()
    assert.equal(await w.window.browse.enter(() => stopped), true)
    page(w.contents, '/')
    await w.window.browse.snapshot()
    const stop = new AbortController()
    w.contents.onInput = type => { if (type === down) { stopped = true; stop.abort() } }
    await w.window.browse.act(action, stop.signal)
    assert.equal(kinds(w.contents).filter(t => t === down).length, 1)
    assert.equal(kinds(w.contents).at(-1), up, 'nothing is left held down')
    const before = w.contents.inputs.length
    assert.equal((await w.window.browse.act(action, stop.signal)).outcome, 'failed')
    assert.equal(w.contents.inputs.length, before, 'a stopped one presses nothing')
    w.window.close()
  }
  for (const [action, at, came] of [[{ do: 'click', ref: 1 }, 'mouseDown', ['mouseMove', 'mouseDown']], [{ do: 'key', key: 'Enter' }, 'keyDown', ['keyDown']]] as const) {
    const w = await operated()
    page(w.contents, '/')
    await w.window.browse.snapshot()
    w.contents.onInput = type => { if (type === at) w.win.destroy() }
    assert.equal((await w.window.browse.act(action, go())).outcome, 'failed')
    assert.deepEqual(kinds(w.contents), came)
  }
})

void test('the site opens its second window: the operator reads, sees and presses there from then on, and what it saw before presses nothing in it; once it closes, the same back in the first', async () => {
  const w = await operated()
  page(w.contents, '/')
  const { browse } = w.window
  await browse.snapshot()
  const s = await withSecond(w)
  w.contents.debugger.answers = s.contents.debugger.answers = drawn
  const seen = (await browse.snapshot())?.address
  assert.equal(seen, '/pick')
  assert.equal(browse.inSiteWindow?.(), true)
  assert.equal(browse.shownWindow?.(), s.contents)
  assert.ok(await browse.screenshot((await browse.snapshot())!))
  assert.deepEqual([pictured(w.contents), pictured(s.contents)], [0, 1])
  const pressed = await browse.act({ do: 'click', ref: 1 }, go())
  assert.deepEqual([pressed.outcome, pressed.window], ['ok', 'site-opened-new-window-now-shown'])
  assert.deepEqual([kinds(w.contents), kinds(s.contents)], [[], ['mouseMove', 'mouseDown', 'mouseUp']])
  assert.equal((await browse.act({ do: 'type', ref: 1, text: 'a' }, go())).window, undefined, 'told once')
  assert.deepEqual([w, s].map(x => x.contents.debugger.commands.includes('Input.insertText')), [false, true])
  assert.equal(w.win.focused + s.win.focused, 0)
  w.window.focus()
  assert.deepEqual([w.win.focused, s.win.focused], [0, 0], 'the person asks while the AI has it: never the keyboard')
  assert.deepEqual([w.win.shown.at(-1), s.win.shown.at(-1)], ['over the others', 'over the others'], 'they see where the AI is')

  // It closes itself between a look and a press.
  s.win.destroy()
  const shown = { address: '/pick', elements: [] } as unknown as Parameters<typeof browse.screenshot>[0]
  assert.equal(await browse.screenshot(shown), null, 'no picture with the marks of another page')
  for (const action of [{ do: 'click', ref: 1 }, { do: 'click', x: 5, y: 6 }, { do: 'key', key: 'Enter' }, { do: 'type', ref: 1, text: 'b' }, { do: 'select', ref: 1, option: 'x' }, { do: 'scroll', to: 'down' }] as const) {
    const r = await browse.act(action, go())
    assert.deepEqual([r.outcome, r.why], ['refused', 'moved'], JSON.stringify(action))
  }
  assert.deepEqual(kinds(w.contents), [])
  assert.equal((await browse.snapshot())?.address, '/')
  assert.ok(await browse.screenshot(shown))
  assert.equal(pictured(w.contents), 1)
  assert.equal((await browse.act({ do: 'click', ref: 1 }, go())).outcome, 'ok')
  assert.deepEqual(kinds(w.contents), ['mouseMove', 'mouseDown', 'mouseUp'])
  assert.equal(browse.inSiteWindow?.(), false)
  assert.equal((await withSecond(w)).win.destroyed, false, 'the site may open another')
  w.window.close()
})

void test('told that the second window closed; an address of the operator\'s, going back past its first page, giving the window back and closing the first one all end it', async () => {
  const w = await operated()
  page(w.contents, '/')
  const { browse } = w.window
  let s = await withSecond(w)
  await browse.snapshot()
  assert.equal((await browse.act({ do: 'click', ref: 1 }, go())).window, 'site-opened-new-window-now-shown')
  const back = await browse.act({ do: 'back' }, go())
  assert.deepEqual([s.win.destroyed, back.outcome, back.window], [true, 'ok', 'new-window-closed-first-window-shown'])
  s = await withSecond(w)
  assert.equal((await browse.act({ do: 'go', path: '/list' }, go())).outcome, 'ok')
  assert.deepEqual([s.win.destroyed, w.contents.loads.at(-1)], [true, 'https://op.test/list'])
  s = await withSecond(w)
  let goneFirst: boolean | null = null
  w.contents.once('did-navigate', () => { goneFirst = s.win.destroyed })
  await browse.leave()
  assert.equal(goneFirst, true, 'before the first one is made ready for the person')
  w.press()
  assert.equal(await browse.enter(() => false), true)
  assert.equal(w.contents.opens!({ url: 'https://op.test/pick', referrer: '' }).action, 'deny', 'a press before this use is none in it')
  s = await withSecond(w)
  await w.window.setMode('human')
  assert.equal(s.win.destroyed, true)
  assert.equal(await browse.enter(() => false), true)
  s = await withSecond(w)
  w.window.close()
  assert.equal(s.win.destroyed, true)
})

void test('the second window comes behind the person\'s work, and goes when its gate could not be made', async () => {
  const w = await operated(undefined, { show: true })
  const s = await withSecond(w)
  assert.deepEqual([s.win.shown, s.win.focused], [['behind'], 0])
  s.win.destroy()
  const ungated = w.second('https://op.test/pick')
  ungated.contents.debugger.answers = () => { throw new Error('no') }
  await until(() => ungated.win.destroyed)
  assert.deepEqual(ungated.contents.loads, [])
  w.window.close()
})

void test('the second window goes with a write of its page: the run hears only of one that may have gone out', async () => {
  const gone: boolean[] = []
  const w = await operated({ holdWrite: () => new Promise(() => {}), neverRead: () => false, detached: may => { gone.push(may) } })
  const save = { requestId: 'a', request: { url: 'https://op.test/save', method: 'POST', headers: {}, postData: 'a=1' }, resourceType: 'XHR' }
  let s = await withSecond(w)
  s.contents.debugger.tells('Fetch.requestPaused', save)
  await new Promise(r => setTimeout(r, 20))
  s.contents.debugger.goes()
  assert.deepEqual(gone, [], 'parked: it cannot leave')
  s.win.destroy()
  s = await withSecond(w)
  s.contents.debugger.answers = method => (method === 'Fetch.continueRequest' ? new Promise(() => {}) : {})
  s.contents.debugger.tells('Fetch.requestPaused', save)
  await new Promise(r => setTimeout(r, 20))
  s.contents.debugger.goes()
  assert.deepEqual(gone, [true])
  w.window.close()
})

void test('the window is the person\'s again while the operator\'s press is still being aimed: nothing is pressed', async () => {
  for (const [action, asked] of [[{ do: 'click', ref: 1 }, browsePointScript(1)], [{ do: 'click', x: 5, y: 6 }, browseAimScript({ do: 'click', x: 5, y: 6 })], [{ do: 'key', key: 'Enter' }, browseAimScript({ do: 'key', key: 'Enter' })]] as const) {
    const w = await operated()
    page(w.contents, '/')
    await w.window.browse.snapshot()
    const { world } = w.contents
    let left = false
    w.contents.world = async code => {
      if (code === asked) { left = true; await w.window.browse.leave() }
      return world(code)
    }
    assert.notEqual((await w.window.browse.act(action, go())).outcome, 'ok')
    assert.deepEqual([left, w.contents.inputs], [true, []], JSON.stringify(action))
    w.window.close()
  }
})

void test('the operator\'s use ends between the site\'s asking for a second window and its being made: it goes, whether or not another use has begun', async () => {
  for (const again of [false, true]) {
    const w = await operated()
    w.press()
    const answer = w.contents.opens!({ url: 'https://op.test/pick', referrer: '' })
    await w.window.browse.leave()
    if (again) assert.equal(await w.window.browse.enter(() => false), true)
    const own = new engine.FakeContents(w.ses)
    answer.createWindow!({ ...answer.overrideBrowserWindowOptions, webContents: own })
    await until(() => own.destroyed)
    w.window.close()
  }
})

void test('a use that ended in the second window leaves nothing to the next: its first act is not held against a page seen before it', async () => {
  const w = await operated()
  page(w.contents, '/')
  await withSecond(w)
  assert.equal((await w.window.browse.snapshot())?.address, '/pick')
  await w.window.browse.leave()
  assert.equal(await w.window.browse.enter(() => false), true)
  assert.equal((await w.window.browse.act({ do: 'key', key: 'Tab' }, go())).outcome, 'ok')
  w.window.close()
})

void test('a page of the second window that asks to stay is let go all the same, and once the window went the session answers nothing in its name', async () => {
  const w = await operated()
  const s = await withSecond(w)
  assert.equal(s.contents.tells('will-prevent-unload'), true)
  const moves = async () => !(await w.ses.asks({ webContentsId: s.contents.id, webContents: s.contents, frame: s.contents.mainFrame, url: 'https://op.test/list', method: 'GET', resourceType: 'mainFrame' })).cancel
  assert.equal(await moves(), true)
  s.win.destroy()
  assert.equal(await moves(), false)
  w.window.close()
})

void test('the person\'s wheel in the second window counts as in the first: the window is not taken for left over', async () => {
  for (const wheel of [false, true]) {
    const w = await operated(undefined, {}, { openedBy: 'ai' })
    const s = await withSecond(w)
    if (wheel) s.contents.emit('input-event', {}, { type: 'mouseWheel' })
    await w.window.browse.leave()
    w.window.browse.finished?.()
    w.win.emit('hide')
    assert.equal(w.window.leftOver?.(), !wheel)
    assert.equal(w.window.person?.(), wheel)
    w.window.close()
  }
})

/** Each of the operator's inputs, and the question asked of the page last before it goes in (`date`: the focus is in a date field). */
const INPUTS = [
  { action: { do: 'click', ref: 1 }, last: browsePointScript(1) },
  { action: { do: 'click', x: 5, y: 6 }, last: browseAimScript({ do: 'click', x: 5, y: 6 }) },
  { action: { do: 'type', ref: 1, text: 'a' }, last: browseFocusScript(1) },
  { action: { do: 'type', ref: 1, text: 'a' }, last: BROWSE_DATE_KIND_SCRIPT },
  { action: { do: 'type', text: 'a' }, last: browseAimScript({ do: 'type' }) },
  { action: { do: 'type', ref: 1, text: '2026-12-26' }, last: BROWSE_DATE_KIND_SCRIPT, date: true },
  { action: { do: 'key', key: 'Enter' }, last: browseAimScript({ do: 'key', key: 'Enter' }) },
  { action: { do: 'key', key: 'Tab' }, last: browseAimScript({ do: 'key', key: 'Tab' }) },
] as const
/** Everything the operator put into a page: real input, words, a date. */
const entered = (contents: Fake.FakeContents, ran: string[]) => [...kinds(contents), ...contents.debugger.commands.filter(c => c === 'Input.insertText'), ...ran.filter(code => code === browsePutDateScript('2026-12-26')).map(() => 'date')]
/** `contents` answers as before, and tells of what runs in it; `at` is what happens while `last` is being answered. */
function meanwhile(contents: Fake.FakeContents, { last, date }: { last: string | null; date?: boolean }, at: () => Promise<unknown> | void) {
  const ran: string[] = []
  const { world } = contents
  contents.world = async code => {
    ran.push(code)
    const answer = date && code === BROWSE_DATE_KIND_SCRIPT ? JSON.stringify('date') : code === browsePutDateScript('2026-12-26') ? true : world(code)
    if (last !== null && code.endsWith(last)) await at()
    return answer
  }
  return ran
}

void test('while an input is being aimed the run is stopped, its gate goes, or the page it was aimed at is not the one shown any more (a second window came, or went; the same window went on to another page): nothing goes into either', async () => {
  const wrong: unknown[] = []
  for (const input of INPUTS) for (const change of ['stopped', 'the gate goes', 'a second window comes', 'it goes', 'another page comes', 'another page comes in the second window'] as const) {
    const w = await operated()
    page(w.contents, '/')
    const inSecond = change === 'it goes' || change === 'another page comes in the second window' ? await withSecond(w) : null
    const on = inSecond?.contents ?? w.contents
    let came: Fake.FakeContents | null = null
    await w.window.browse.snapshot()
    const stop = new AbortController()
    const ran = meanwhile(on, input, async () => {
      if (change === 'stopped') stop.abort()
      else if (change === 'the gate goes') w.contents.debugger.emit('detach', {}, 'target closed')
      else if (change === 'a second window comes') came = (await withSecond(w)).contents
      else if (change === 'it goes') inSecond!.win.destroy()
      else on.emit('did-navigate', {}, 'https://op.test/next')
    })
    const { outcome, why } = await w.window.browse.act(input.action, stop.signal)
    const all = [...new Set([w.contents, on, came ?? on])].flatMap(c => entered(c, c === on ? ran : []))
    const said = change === 'stopped' || change === 'the gate goes' ? outcome === 'failed' : outcome === 'refused' && why === 'moved'
    if (!said || all.length > 0) wrong.push([change, input.action, input.last?.split('\n')[1]?.trim().slice(0, 60), outcome, why, all.join()])
    w.window.close()
  }
  assert.deepEqual(wrong, [])
})

void test('the same window went on to another page since the operator looked: what it saw presses, chooses, scrolls and marks nothing there; a move within the page is no other page', async () => {
  const w = await operated()
  page(w.contents, '/')
  w.contents.debugger.answers = drawn
  const { browse } = w.window
  const seen = (await browse.snapshot())!
  // A page that draws another part of itself and changes its address: each element is asked whether it is still the one seen.
  w.contents.emit('did-navigate-in-page', {}, 'https://op.test/#part', true)
  // Nor is a load broken off, or one of a frame in it.
  w.contents.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://op.test/next', true)
  w.contents.emit('did-fail-load', {}, -20, 'ERR_BLOCKED_BY_CLIENT', 'https://op.test/frame', false)
  assert.notEqual(await browse.screenshot(seen), null)
  assert.equal((await browse.act({ do: 'click', ref: 1 }, go())).outcome, 'ok')
  w.contents.inputs.length = 0
  const pictures = pictured(w.contents)

  w.contents.emit('did-navigate', {}, 'https://op.test/next')
  assert.equal(await browse.screenshot(seen), null, 'no old marks on a new page')
  assert.equal(pictured(w.contents), pictures)
  for (const action of [{ do: 'click', ref: 1 }, { do: 'click', x: 5, y: 6 }, { do: 'key', key: 'Enter' }, { do: 'type', ref: 1, text: 'b' }, { do: 'type', text: 'b' }, { do: 'select', ref: 1, option: 'x' }, { do: 'scroll', to: 'down' }] as const) {
    const ran = meanwhile(w.contents, { last: null }, () => {})
    const r = await browse.act(action, go())
    assert.deepEqual([r.outcome, r.why, ran, kinds(w.contents)], ['refused', 'moved', [], []], JSON.stringify(action))
  }
  // An error page in its place is another page too.
  const again = (await browse.snapshot())!
  assert.notEqual(await browse.screenshot(again), null)
  w.contents.emit('did-fail-load', {}, -20, 'ERR_BLOCKED_BY_CLIENT', 'https://op.test/next', true)
  assert.equal(await browse.screenshot(again), null)
  // Looked at again: as ever.
  assert.notEqual(await browse.screenshot((await browse.snapshot())!), null)
  assert.equal((await browse.act({ do: 'click', ref: 1 }, go())).outcome, 'ok')
  // A press that brings the next page is the ordinary way on, and the look after it is of that page.
  w.contents.onInput = type => { if (type === 'mouseUp') w.contents.emit('did-navigate', {}, 'https://op.test/third') }
  assert.equal((await browse.act({ do: 'click', ref: 1 }, go())).outcome, 'ok')
  w.contents.onInput = () => {}
  await browse.snapshot()
  assert.equal((await browse.act({ do: 'click', ref: 1 }, go())).outcome, 'ok')
  w.window.close()
})

/** What puts something into the page in one step sent to it: words, a date, a choice. `last`: that step (words: DevTools' own). */
const PUTS = [
  { action: { do: 'type', ref: 1, text: 'a' }, last: null },
  { action: { do: 'type', ref: 1, text: '2026-12-26' }, last: browsePutDateScript('2026-12-26'), date: true },
  { action: { do: 'select', ref: 1, option: 'x' }, last: browseSelectScript(1, 'x') },
] as const

void test('something sent to the page and never answered, the page having gone on: failed, for it may be in; "moved" says that nothing was put in', async () => {
  for (const { action, ...put } of PUTS) {
    const w = await operated()
    page(w.contents, '/')
    await w.window.browse.snapshot()
    const goes = () => { w.contents.emit('did-navigate', {}, 'https://op.test/next'); throw new Error('no answer') }
    w.contents.debugger.answers = method => (method === 'Input.insertText' ? goes() : {})
    meanwhile(w.contents, put, goes)
    const { outcome, why } = await w.window.browse.act(action, go())
    assert.deepEqual([outcome, why], ['failed', undefined], JSON.stringify(action))
    w.window.close()
  }
})

void test('while the page loads nothing waits in it to be put in later: once it has loaded, only into the same page and not after a stop', async () => {
  for (const { action, last, ...more } of PUTS.filter(p => p.last !== null)) for (const change of ['none', 'stopped', 'another page comes'] as const) {
    const w = await operated()
    page(w.contents, '/')
    await w.window.browse.snapshot()
    const stop = new AbortController()
    // It begins to load right before the step (the date), or before the action (the choice).
    const ran = meanwhile(w.contents, { ...more, last: BROWSE_DATE_KIND_SCRIPT }, () => { w.contents.loading = true })
    if (action.do === 'select') w.contents.loading = true
    const acted = w.window.browse.act(action, stop.signal)
    await until(() => w.contents.loading && w.contents.listenerCount('did-stop-loading') > 0)
    if (change === 'stopped') stop.abort()
    else if (change === 'another page comes') w.contents.emit('did-navigate', {}, 'https://op.test/next')
    w.contents.loaded()
    const { outcome, why } = await acted
    assert.deepEqual([ran.includes(last!), ...(change === 'none' ? [] : [outcome, why])], change === 'none' ? [true] : [false, ...(change === 'stopped' ? ['failed', undefined] : ['refused', 'moved'])], `${change}: ${JSON.stringify(action)}`)
    w.window.close()
  }
})

void test('the site\'s second window with its gate on waits for that no more', async t => {
  const w = await operated()
  page(w.contents, '/')
  const set = t.mock.method(globalThis, 'setTimeout')
  const cleared = t.mock.method(globalThis, 'clearTimeout')
  await withSecond(w)
  const gates = set.mock.calls.filter(c => c.arguments[1] === 10_000 && /browser-window-pages/.test(c.stack.stack ?? '')).map(c => c.result)
  assert.equal(gates.length, 1)
  assert.ok(cleared.mock.calls.some(c => c.arguments[0] === gates[0]), 'its timer is cleared')
  w.window.close()
})

void test('a page that goes on loading for longer than a script is waited for: nothing goes in, not later either', async () => {
  await Promise.all(PUTS.filter(p => p.last !== null).map(async ({ action, last, ...more }) => {
    const w = await operated()
    page(w.contents, '/')
    await w.window.browse.snapshot()
    const listeners = () => [w.contents.listenerCount('did-stop-loading'), w.contents.listenerCount('destroyed')]
    const before = listeners()
    const ran = meanwhile(w.contents, { ...more, last: BROWSE_DATE_KIND_SCRIPT }, () => { w.contents.loading = true })
    if (action.do === 'select') w.contents.loading = true
    assert.equal((await w.window.browse.act(action, go())).outcome, 'failed')
    assert.deepEqual(listeners(), before, 'nothing waits for its end any more')
    w.contents.loaded()
    await new Promise(r => setTimeout(r, 20))
    assert.equal(ran.includes(last!), false, JSON.stringify(action))
    w.window.close()
  }))
})

void test('a scroll going on down for words stops with the page it began on: never the one that came in its place', async () => {
  const w = await operated()
  page(w.contents, '/')
  await w.window.browse.snapshot()
  const [words, down] = [browseScrollScript({ text: '見積' }), browseScrollScript({ to: 'down' })]
  const { world } = w.contents
  w.contents.world = code => (code === words ? JSON.stringify({ ok: false, why: 'no-such-text' }) : code === down ? JSON.stringify({ ok: true }) : world(code))
  let came: string[] | null = null
  meanwhile(w.contents, { last: down }, async () => { const s = await withSecond(w); came = meanwhile(s.contents, { last: null }, () => {}) })
  const r = await w.window.browse.act({ do: 'scroll', text: '見積' }, go())
  assert.deepEqual([r.outcome, r.why, came], ['refused', 'moved', []])
  w.window.close()
})

void test('a file goes only into the page it was found in: none once the run is stopped, a second window came or the window went on to another page meanwhile', async () => {
  const root = makeTempDir('acb-stand-ins-')
  const file = path.join(root, '添付.pdf')
  fs.writeFileSync(file, new Uint8Array(8))
  for (const change of ['none', 'stopped', 'a second window comes', 'another page comes'] as const) {
    const w = await operated(undefined, { standInRoot: () => root })
    page(w.contents, '/')
    const { world } = w.contents
    w.contents.world = code => (code === browseFileFieldScript(1) ? JSON.stringify({ ok: true, field: 'quote', index: 0, count: 1 }) : code === browseFileHeldScript(1, '添付.pdf', 8) ? true : world(code))
    await w.window.browse.snapshot()
    const stop = new AbortController()
    w.contents.debugger.answers = async method => {
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
      if (method !== 'DOM.querySelectorAll') return {}
      if (change === 'stopped') stop.abort()
      else if (change === 'a second window comes') await withSecond(w)
      else if (change === 'another page comes') w.contents.emit('did-navigate', {}, 'https://op.test/next')
      return { nodeIds: [5] }
    }
    const held: string[] = []
    const r = await w.window.browse.attach!(1, file, stop.signal, field => { held.push(field); return () => {} })
    const put = w.contents.debugger.commands.includes('DOM.setFileInputFiles')
    assert.deepEqual([r.ok ? 'ok' : r.why, held, put], change === 'none' ? ['ok', ['quote'], true] : [change === 'stopped' ? 'failed' : 'moved', [], false], change)
    w.window.close()
  }
})

void test('no file goes in while the site\'s second window is the one shown: files are for the window\'s own page', async () => {
  const root = makeTempDir('acb-stand-ins-')
  const file = path.join(root, '添付.pdf')
  fs.writeFileSync(file, new Uint8Array(8))
  const w = await operated(undefined, { standInRoot: () => root })
  page(w.contents, '/')
  const s = await withSecond(w)
  await w.window.browse.snapshot()
  const field = (code: string) => (code === browseFileFieldScript(1) ? JSON.stringify({ ok: true, field: 'quote', index: 0, count: 1 }) : true)
  w.contents.world = field
  s.contents.world = field
  w.contents.debugger.answers = method => (method === 'DOM.getDocument' ? { root: { nodeId: 1 } } : method === 'DOM.querySelectorAll' ? { nodeIds: [5] } : {})
  const r = await w.window.browse.attach!(1, file, go(), () => () => {})
  assert.deepEqual([r, [w, s].flatMap(x => x.contents.debugger.commands).filter(c => c.startsWith('DOM.'))], [{ ok: false, why: 'moved' }, []])
  w.window.close()
})

void test('the page goes on to another while it is drawn or read: no picture of the one with the marks of the other, and what was read is of one page', async () => {
  const w = await operated()
  page(w.contents, '/')
  const { browse } = w.window
  const seen = (await browse.snapshot())!
  w.contents.debugger.answers = method => { if (method === 'Page.captureScreenshot') w.contents.emit('did-navigate', {}, 'https://op.test/next'); return drawn(method) }
  assert.equal(await browse.screenshot(seen), null)
  w.contents.debugger.answers = drawn
  // Read while it changes: read again, so the next press is not held against the operator.
  let changes = 1
  meanwhile(w.contents, { last: BROWSER_SNAPSHOT_SCRIPT }, () => { if (changes-- > 0) { page(w.contents, '/later'); w.contents.emit('did-navigate', {}, 'https://op.test/later') } })
  assert.equal((await browse.snapshot())?.address, '/later')
  assert.equal((await browse.act({ do: 'click', ref: 1 }, go())).outcome, 'ok')
  w.window.close()
})

/** A page of real HTML, asked with the app's own scripts. jsdom has no layout: each button is as high as it comes, all on the screen. */
function realPage(contents: Fake.FakeContents, body: string, path = '/list') {
  const w = new JSDOM(`<!doctype html><body>${body}`, { runScripts: 'outside-only', url: `https://op.test${path}` }).window
  w.Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList
  w.Element.prototype.getBoundingClientRect = function () {
    const top = 10 + 20 * [...w.document.querySelectorAll('button')].indexOf(this as HTMLButtonElement)
    return { x: 10, y: top, left: 10, top, right: 30, bottom: top + 10, width: 20, height: 10 } as DOMRect
  }
  w.document.elementFromPoint = (_x, y) => w.document.querySelectorAll('button')[Math.floor((y - 10) / 20)] ?? null
  w.Element.prototype.scrollIntoView = () => {}
  w.requestAnimationFrame = f => { setTimeout(f); return 0 }
  w.Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
  contents.world = code => w.eval(code)
  return w.document
}
const row = (who: string) => `<li>${who} <button>編集</button></li>`
const refsOf = (page: BrowserPageSnapshot | null) => page!.elements.map(e => e.ref)

void test('a number stays its element\'s and is given to no other: what an earlier screen called 編集 of A never becomes 編集 of B', async () => {
  const w = await operated()
  const { browse } = w.window
  const doc = realPage(w.contents, `<ul>${row('A')}${row('B')}</ul>`)
  const [a, b] = refsOf(await browse.snapshot())
  // A row more, above the others: they keep their numbers, and it has one of its own.
  doc.querySelector('ul')!.insertAdjacentHTML('afterbegin', row('N'))
  const [n, ...kept] = refsOf(await browse.snapshot())
  assert.deepEqual([kept, [a, b].includes(n)], [[a, b], false])
  // The list scrolled, its rows used again for others: the same buttons, now another person's.
  const texts = [...doc.querySelectorAll('li')].map(li => li.firstChild!)
  texts.forEach((t, i) => { t.nodeValue = `${'BCD'[i]} ` })
  const now = refsOf(await browse.snapshot())
  assert.deepEqual(now.filter(r => [n, a, b].includes(r)), [])
  for (const old of [n, a, b]) {
    const r = await browse.act({ do: 'click', ref: old }, go())
    assert.deepEqual([r.outcome, r.why], ['refused', 'moved'])
  }
  assert.deepEqual(kinds(w.contents), [])
  assert.equal((await browse.act({ do: 'click', ref: now[0] }, go())).outcome, 'ok')
  w.window.close()
})

void test('a number of one page is no element\'s of the next, nor of the window the site opens beside it, nor of the first one again', async () => {
  const w = await operated()
  const { browse } = w.window
  realPage(w.contents, `<ul>${row('A')}${row('B')}</ul>`)
  const given = refsOf(await browse.snapshot())
  realPage(w.contents, `<ul>${row('A')}${row('B')}</ul>`, '/next')
  w.contents.emit('did-navigate', {}, 'https://op.test/next')
  const next = refsOf(await browse.snapshot())
  const s = await withSecond(w)
  realPage(s.contents, `<ul>${row('A')}</ul>`, '/pick')
  const beside = refsOf(await browse.snapshot())
  const all = [...given, ...next, ...beside]
  assert.deepEqual([all.length, new Set(all).size], [5, 5])
  const r = await browse.act({ do: 'click', ref: given[0] }, go())
  assert.deepEqual([r.outcome, r.why, kinds(s.contents)], ['refused', 'moved', []])
  w.window.close()
})

/** A drag or a key on a page of one button (1): what of it went in, by the window's own input and by the gate's connection. */
async function handed(action: BrowserBrowseAction, o: { drags?: boolean; stops?: boolean; shut?: boolean; stuck?: boolean; late?: boolean; goneOn?: boolean; zoom?: number; code?: (code: string) => unknown } = {}) {
  const w = await operated()
  page(w.contents, '/')
  w.contents.zoom = o.zoom ?? 1
  const { world } = w.contents
  w.contents.world = code => {
    if (code.includes(browseDropScript(50, 60))) return !o.shut
    return o.code?.(code) ?? (/a\.(at|focus|key)\(/.test(code) ? JSON.stringify({ ok: true, role: 'button', logLabel: 'b' }) : world(code))
  }
  await w.window.browse.snapshot()
  if (o.goneOn) w.contents.emit('did-navigate', {}, 'https://op.test/next')
  if (o.stuck) w.contents.debugger.answers = method => { if (method === 'Input.dispatchMouseEvent') throw new Error('not taken'); return {} }
  const order: string[] = []
  const answers = w.contents.debugger.answers
  w.contents.debugger.answers = (method, params) => { if (method.startsWith('Input.')) order.push(method); return answers(method, params) }
  const stop = new AbortController()
  const { sendInputEvent } = w.contents
  w.contents.sendInputEvent = input => {
    sendInputEvent.call(w.contents, input)
    order.push(String(input.type))
    if (input.type === 'mouseMove' && input.button === 'left' && !stop.signal.aborted) {
      if (o.drags) w.contents.debugger.tells('Input.dragIntercepted', { data: { items: [], dragOperationsMask: 1, files: ['/etc/hosts'] } })
      if (o.stops) stop.abort()
    }
    if (o.late && input.type === 'mouseUp') w.contents.debugger.tells('Input.dragIntercepted', { data: { items: [], dragOperationsMask: 1 } })
  }
  const r = await w.window.browse.act(action, stop.signal)
  const sent = w.contents.debugger.sent.filter(c => c.method.startsWith('Input.')).map(c => ({ ...c.params, method: c.method.slice(6) }) as Record<string, unknown>)
  w.window.close()
  return { ...r, inputs: w.contents.inputs, sent, order }
}

void test('a drag is let go whatever happens: where it was meant, or outside the page when it is stopped or may not be dropped; a page\'s own drag never leaves the page, and carries no file of this computer', async () => {
  const drag = { do: 'drag', x: 5, y: 6, toX: 50, toY: 60 } as const
  const of = (sent: Array<Record<string, unknown>>, method: string, key: string) => sent.filter(c => c.method === method).map(c => c[key])
  for (const drags of [false, true]) {
    const done = await handed(drag, { drags })
    const last = done.inputs.at(-1)!
    assert.deepEqual([done.outcome, done.pageWrite, last.type, last.x, last.y], ['ok', false, 'mouseUp', 50, 60])
    assert.deepEqual(of(done.sent, 'dispatchDragEvent', 'type'), drags ? ['dragEnter', 'dragOver', 'drop'] : [])
    assert.deepEqual(of(done.sent, 'dispatchDragEvent', 'data').map(d => (d as { files: string[] }).files), drags ? [[], [], []] : [])
    // The computer's own drag is kept off for as long as this one lasts, and no longer.
    assert.deepEqual(of(done.sent, 'setInterceptDrags', 'enabled'), [true, false])
    const cut = await handed(drag, { drags, stops: true })
    const up = cut.inputs.at(-1)!
    assert.deepEqual([cut.outcome, up.type, Number(up.x) < 0, of(cut.sent, 'dispatchDragEvent', 'type').includes('drop')], ['failed', 'mouseUp', true, false])
  }
  // A zoomed window: every event of a drag, its release too, at the window's point; the page's own stay as they were.
  const zoomed = await handed(drag, { drags: true, zoom: 2 })
  assert.deepEqual([zoomed.inputs.at(0)!.x, zoomed.inputs.at(-1)!.type, zoomed.inputs.at(-1)!.x, zoomed.inputs.at(-1)!.y], [10, 'mouseUp', 100, 120])
  assert.deepEqual(of(zoomed.sent, 'dispatchDragEvent', 'x'), [50, 50, 50])
  // A drag the page only tells of as it takes the release is ended, not left held.
  assert.deepEqual(of((await handed(drag, { late: true, stops: true })).sent, 'dispatchDragEvent', 'type'), ['dragCancel'])
  const shut = await handed(drag, { drags: true, shut: true })
  assert.deepEqual([shut.outcome, of(shut.sent, 'dispatchDragEvent', 'type'), Number(shut.inputs.at(-1)!.x) < 0], ['failed', ['dragCancel'], true])
  // A page that never takes the moves is not taken to carry nothing, and one that has not taken the release keeps the
  // computer's drag off.
  const stuck = await handed(drag, { stuck: true })
  assert.deepEqual([stuck.outcome, Number(stuck.inputs.at(-1)!.x) < 0, of(stuck.sent, 'setInterceptDrags', 'enabled')], ['failed', true, [true]])
  const ordered = await handed(drag, {})
  const release = ordered.order.indexOf('mouseUp')
  assert.deepEqual(ordered.order.slice(release), ['mouseUp', 'Input.dispatchMouseEvent', 'Input.setInterceptDrags'])
  // The other end is looked at before anything goes in: another site's frame there takes nothing.
  const there = await handed(drag, { code: code => (/a\.at\(50, 60\)/.test(code) ? JSON.stringify({ ok: false, why: 'frame' }) : undefined) })
  assert.deepEqual([there.outcome, there.why, there.inputs], ['refused', 'frame', []])
})

void test('a key that selects or deletes goes in by the gate\'s connection alone, never as input the app\'s menu hears; a delete key tells whether the page wrote; neither goes into another document', async () => {
  for (const [key, wrote] of [['Mod+A', undefined], ['Delete', false], ['Backspace', false]] as const) {
    const done = await handed({ do: 'key', key })
    assert.deepEqual([done.outcome, done.inputs, done.sent.map(c => c.method), done.pageWrite], ['ok', [], ['dispatchKeyEvent', 'dispatchKeyEvent'], wrote], key)
    const gone = await handed({ do: 'key', key }, { goneOn: true })
    assert.deepEqual([gone.outcome, gone.why, gone.sent], ['refused', 'moved', []], key)
  }
})

void test('the system\'s editing command goes with a key only where a key alone does not edit, and the command key is that system\'s', async () => {
  for (const [mac, modifiers, commands] of [[true, 4, ['selectAll']], [false, 2, undefined]] as const) {
    const sent: Array<Record<string, unknown>> = []
    const p = { still: () => true, debugger: { command: async (_m: string, params: Record<string, unknown>) => { sent.push(params); return true } } } as unknown as InputPage
    // Loaded here: it reaches `electron`, which the stand-in has to be in place for.
    const { pressEditKey } = await import('../electron/browser-window-input')
    assert.equal(await pressEditKey(p, 'Mod+A', mac), true)
    assert.deepEqual([sent[0].type, sent[0].modifiers, sent[0].commands, sent[1].type], ['rawKeyDown', modifiers, commands, 'keyUp'])
  }
})

void test('an element that is not any more what the operator was shown (the page moved on) is not pressed', async () => {
  const w = await operated()
  page(w.contents, '/')
  await w.window.browse.snapshot()
  page(w.contents, '/next', { point: { ok: false, why: 'moved' } })
  w.contents.emit('did-navigate', {}, 'https://op.test/next')
  const r = await w.window.browse.act({ do: 'click', ref: 1 }, go())
  assert.deepEqual([r.outcome, r.why], ['refused', 'moved'])
  assert.deepEqual(kinds(w.contents), [])
  w.window.close()
})

void test('a held write names its fields as its own page did when last looked at: not as the page that came after it, nor the other window\'s', async () => {
  const held: HeldPageWrite[] = []
  const w = await operated({ holdWrite: h => { held.push(h); return new Promise(() => {}) }, neverRead: () => false })
  page(w.contents, '/')
  const writes = async (contents: Fake.FakeContents, id: string) => {
    const n = held.length
    contents.debugger.tells('Fetch.requestPaused', { requestId: id, request: { url: 'https://op.test/save', method: 'POST', headers: {}, postData: 'title=a' }, resourceType: 'XHR' })
    contents.debugger.tells('Fetch.requestPaused', { requestId: id, request: {}, responseErrorReason: 'UnsafePort' })
    await until(() => held.length > n)
    return held.at(-1)!.page!
  }
  const heading = async (p: NonNullable<HeldPageWrite['page']>) => (await p.headings())?.get('title')?.heading
  await w.window.browse.snapshot()
  const first = await writes(w.contents, 'a')
  assert.deepEqual([first.siteWindow, first.behind(), first.gone(), first.window], [false, false, false, w.contents])
  page(w.contents, '/', { heading: '件名（必須）' })
  assert.equal(await heading(first), '件名（必須）', 'as it answers now')
  await w.window.browse.snapshot()
  page(w.contents, '/next', { heading: '別の欄' })
  w.contents.emit('did-navigate', {}, 'https://op.test/next')
  assert.equal(await heading(first), '件名（必須）')

  const s = await withSecond(w)
  page(s.contents, '/pick', { heading: '選ぶ' })
  await w.window.browse.snapshot()
  const second = await writes(s.contents, 'b')
  assert.deepEqual([second.siteWindow, second.behind(), first.behind()], [true, false, true])
  // It goes on to another page at each reading of a look: what that one calls its fields is not taken for the earlier one's.
  const { world } = s.contents
  let last = second
  let reading = 0
  s.contents.world = async code => {
    if (code !== BROWSER_FIELD_HEADINGS_SCRIPT) return world(code)
    last = await writes(s.contents, `c${++reading}`)
    s.contents.emit('did-navigate', {}, 'https://op.test/pick2')
    return JSON.stringify([['title', '別の窓の欄', false]])
  }
  await w.window.browse.snapshot()
  s.win.destroy()
  assert.deepEqual([second.gone(), await heading(second), reading, await heading(last)], [true, '選ぶ', 2, undefined])
  w.window.close()
})

/** What a page whose form is held is asked: the login's mark and its words. */
function marked(c: Fake.FakeContents, who: string, total = '1,200') {
  page(c, '/')
  const { world } = c
  c.world = code => (code === browserAccountMarkerScript('login') ? who : code === BROWSER_POINT_SCRIPT ? JSON.stringify({ lines: [{ row: true, places: ['合計', total] }], truncated: false, frames: false }) : world(code))
}
/** The page sends: a form of it, held, has it count as loading. */
const sends = (c: Fake.FakeContents, id: string, form = true) => {
  c.debugger.tells('Fetch.requestPaused', { requestId: id, request: { url: 'https://op.test/save', method: 'POST', headers: {}, postData: 'title=a' }, resourceType: form ? 'Document' : 'Fetch' })
  c.debugger.tells('Fetch.requestPaused', { requestId: id, request: {}, responseErrorReason: 'UnsafePort' })
  c.loading = form
}
/** A run that holds each write until it is answered. */
function holding() {
  const held: HeldPageWrite[] = []
  const answers: Array<() => void> = []
  return { held, answer: () => answers.shift()!(), work: { holdWrite: (h: HeldPageWrite) => { held.push(h); return new Promise<{ kind: 'fail' }>(resolve => { answers.push(() => resolve({ kind: 'fail' })) }) }, neverRead: () => false, accountMarker: 'login' } }
}
/** A window whose page has a login's mark and words, and whose form is held by the operator's own press, as Electron then has it. */
async function heldForm(options: Parameters<typeof operated>[1] = {}) {
  const { held, answer, work } = holding()
  const w = await operated(work, options)
  const c = w.contents
  const shows = (who: string, total?: string) => marked(c, who, total)
  shows('u1')
  const { browse } = w.window
  await browse.snapshot()
  const login = await browse.accountMarker!('login')
  const writes = (id: string, loading: boolean) => sends(c, id, loading)
  /** The operator's press, at which the page sends. */
  const press = (id: string, loading = true) => {
    c.onInput = type => { if (type === 'mouseUp') { c.onInput = () => {}; writes(id, loading) } }
    const stop = new AbortController()
    const done = browse.act({ do: 'click', ref: 1 }, stop.signal)
    return { stop: async () => { stop.abort(); await done } }
  }
  return { w, c, browse, held, login, shows, writes, press, answer }
}

void test('the first form of the work is read as any later one, though the login was read in the preview alone; without the mark told at the start it is not', { timeout: 10_000 }, async () => {
  for (const told of [true, false]) {
    const { held, work } = holding()
    const preview = { holdWrite: async () => ({ kind: 'fail' as const }), neverRead: () => false, accountMarker: 'login' }
    const w = await operated(preview)
    const { browse } = w.window
    marked(w.contents, 'u1')
    const login = await browse.accountMarker!('login')
    assert.equal(typeof login, 'string')
    await browse.leave()
    assert.equal(await browse.enter(() => false, told ? work : { ...work, accountMarker: undefined }), true)
    await browse.snapshot()
    w.contents.onInput = type => { if (type === 'mouseUp') sends(w.contents, 'f') }
    const stop = new AbortController()
    const pressed = browse.act({ do: 'click', ref: 1 }, stop.signal)
    await until(() => held.length === 1)
    assert.equal(await browse.accountMarker!('login'), told ? login : null)
    w.contents.loaded()
    stop.abort()
    await pressed
    w.window.close()
  }
})

void test('a form held in the site\'s second window is read there; one of a page that was still loading as the action began, and one sent as a file goes in, are read too', { timeout: 10_000 }, async () => {
  const { held, work } = holding()
  const w = await operated(work)
  page(w.contents, '/')
  const { browse } = w.window
  await browse.snapshot()
  const s = await withSecond(w)
  marked(s.contents, 'u1', '9,999')
  await browse.snapshot()
  s.contents.onInput = type => { if (type === 'mouseUp') sends(s.contents, 's') }
  const stop = new AbortController()
  const pressed = browse.act({ do: 'click', ref: 1 }, stop.signal)
  await until(() => held.length === 1)
  assert.equal((await held[0].page!.words())?.lines[0].places[1], '9,999')
  s.contents.loaded()
  stop.abort()
  await pressed
  w.window.close()

  const slow = await heldForm()
  slow.c.loading = true
  const late = slow.press('f')
  await new Promise(r => setTimeout(r, 30))
  assert.deepEqual([slow.held.length, slow.c.inputs], [0, []])
  slow.c.loaded()
  await until(() => slow.held.length === 1)
  assert.equal(await slow.browse.accountMarker!('login'), slow.login)
  slow.c.loaded()
  await late.stop()
  slow.w.window.close()

  const root = makeTempDir('acb-stand-ins-')
  const file = path.join(root, '添付.pdf')
  fs.writeFileSync(file, new Uint8Array(8))
  const f = await heldForm({ standInRoot: () => root })
  const { world } = f.c
  f.c.world = code => (code === browseFileFieldScript(1) ? JSON.stringify({ ok: true, field: 'quote', index: 0, count: 1 }) : code === browseFileHeldScript(1, '添付.pdf', 8) ? true : world(code))
  f.c.debugger.answers = method => {
    if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
    if (method === 'DOM.setFileInputFiles') sends(f.c, 'f')
    return method === 'DOM.querySelectorAll' ? { nodeIds: [5] } : {}
  }
  const put = f.browse.attach!(1, file, go(), () => () => {})
  await until(() => f.held.length === 1)
  assert.equal(await f.browse.accountMarker!('login'), f.login)
  f.c.debugger.answers = () => ({})
  f.c.loaded()
  await put
  f.w.window.close()
})

void test('while a form\'s write is held its page counts as loading, and all that is asked of it is answered at once, as it is then: the fields\' names, its words, whose login it is', { timeout: 4_000 }, async () => {
  const { w, c, browse, held, login, shows, press } = await heldForm()
  const pressed = press('f')
  await until(() => held.length === 1)
  const from = held[0].page!
  assert.deepEqual(Object.keys(from).sort(), ['behind', 'choices', 'entered', 'gone', 'headings', 'picture', 'siteWindow', 'snapshot', 'window', 'words'], 'a new reading is asked here too')
  assert.equal((await from.headings())?.get('title')?.heading, '件名')
  assert.equal((await from.words())?.lines[0].places[1], '1,200')
  assert.equal(typeof login, 'string')
  assert.equal(await browse.accountMarker!('login'), login)
  // Each time as the page is then, never what was read before.
  shows('u2', '9,999')
  assert.notEqual(await browse.accountMarker!('login'), login)
  assert.equal((await from.words())?.lines[0].places[1], '9,999')
  // What was not made ready is not read, and nothing waits for it.
  assert.equal(await from.snapshot(), null)
  assert.equal(await browse.accountMarker!('another'), null)
  c.loaded()
  await pressed.stop()
  w.window.close()
})

void test('the picture of a page whose form is held: closed parts are told from before the press, for the page answers nothing of itself then; one with fields in them, or never looked at, gives none', { timeout: 20_000 }, async () => {
  const input = { localName: 'input', backendNodeId: 7 }
  for (const [root, filled, shown] of [
    [{ localName: 'html', children: [input] }, true, true],
    [{ localName: 'div', shadowRoots: [{ shadowRootType: 'closed', children: [input] }] }, true, false],
    [{ localName: 'html' }, false, false],
  ] as const) {
    const { w, c, held, press } = await heldForm()
    const { world } = c
    const fields: EnteredField[] = filled ? [{ key: 'title', name: 'title', heading: '件名', how: 'typed', value: 'a', words: 'a', here: true }] : []
    c.world = code => (code === BROWSER_FILLED_PLACES_SCRIPT ? JSON.stringify({ view: [400, 300], scroll: [0, 0], fields: [{ name: 'title', box: [10, 10, 100, 20], around: null }], hidden: [] })
      : code === browserEnteringScript({ do: 'press', ref: 1 }) ? JSON.stringify({ fields, words: '' }) : world(code))
    // Chromium keeps what is asked of a page itself until its held navigation is over.
    c.debugger.answers = method => (method === 'Page.captureScreenshot' ? { data: 'AAAA' } : method !== 'DOM.getDocument' ? {} : c.loading ? new Promise(() => {}) : { root })
    const pressed = press('f')
    await until(() => held.length === 1)
    const picture = await held[0].page!.picture!(new Set(['title']))
    assert.equal(typeof picture === 'object' && picture !== null, shown, JSON.stringify(picture))
    c.loaded()
    await pressed.stop()
    w.window.close()
  }
})

void test('what a page does with the call for a reading: kept, too late, or guessed before it came, nothing is read; what the page answers itself is used for nothing', async () => {
  const { w, c, browse, held, login, press } = await heldForm()
  const pressed = press('f')
  await until(() => held.length === 1)
  const names: string[] = []
  const named = (code: string) => { names.push(/Event\("([^"]+)"\)/.exec(code)![1]) }
  c.called = code => { named(code); return c.inPage(code), 'u9' }
  assert.equal(await browse.accountMarker!('login'), login, 'the page\'s own answer is not it')
  c.called = code => { named(code); return 'u1' }
  assert.equal(await browse.accountMarker!('login'), null)
  c.called = code => { named(code); setTimeout(() => c.inPage(code), 3_300) }
  assert.equal(await browse.accountMarker!('login'), null)
  // One call says nothing of the next: another name each time, none of them used again.
  c.called = code => { named(code); return c.inPage(code) }
  assert.equal(await browse.accountMarker!('login'), login)
  assert.equal(new Set(names).size, 4)
  assert.ok(names.every(n => /^[0-9a-f-]{36}$/.test(n)))
  // Answered as another document comes: whose words those are is not known.
  c.called = code => { c.inPage(code); c.emit('did-navigate', {}, 'https://op.test/next') }
  assert.equal(await browse.accountMarker!('login'), null)
  c.loaded()
  await pressed.stop()
  w.window.close()

  // The window went while it was read: nobody has it any more.
  const goes = await heldForm()
  const going = goes.press('f')
  await until(() => goes.held.length === 1)
  goes.c.called = code => { goes.c.inPage(code); goes.w.win.destroy() }
  assert.equal(await goes.browse.accountMarker!('login'), null)
  await going.stop()

  // Answered before the app called: not taken, though it may say the same.
  const early = await heldForm()
  const run = early.c.executeJavaScriptInIsolatedWorld.bind(early.c)
  early.c.executeJavaScriptInIsolatedWorld = async (n, scripts) => (scripts[0].code.startsWith('window.__acbHeld.on(') ? 'u1' : run(n, scripts))
  const again = early.press('f')
  await until(() => early.held.length === 1)
  assert.equal(await early.browse.accountMarker!('login'), null)
  early.c.loaded()
  await again.stop()
  early.w.window.close()
})

void test('nothing stays ready in a page: gone once the action sent nothing, the held write is answered, another document came or the operator\'s use is over', async () => {
  const { w, c, browse, held, login, writes, press, answer } = await heldForm()
  assert.equal(c.waiting, 0, 'none before an action')
  let during = 0
  c.onInput = () => { during = c.waiting }
  assert.equal((await browse.act({ do: 'click', ref: 1 }, go())).outcome, 'ok')
  assert.ok(during > 0)
  assert.equal(c.waiting, 0, 'it sent nothing')
  // A form the page sends by itself later: nothing was ready, so nothing is read, and at once.
  writes('late', true)
  await until(() => held.length === 1)
  const from = Date.now()
  assert.equal(await browse.accountMarker!('login'), null)
  assert.ok(Date.now() - from < 1_000)
  answer()
  c.loaded()
  // The action is over while its write is still held: kept until that is answered.
  const pressed = press('f')
  await until(() => held.length === 2)
  await pressed.stop()
  assert.ok(c.waiting > 0)
  assert.equal(await browse.accountMarker!('login'), login)
  answer()
  c.loaded()
  await until(() => c.waiting === 0)
  // Another document: the one before answers for nothing.
  const moved = press('g')
  await until(() => held.length === 3)
  c.emit('did-navigate', {}, 'https://op.test/next')
  assert.equal(await browse.accountMarker!('login'), null)
  await moved.stop()
  answer()
  c.loaded()
  // A preview, whose writes are never held, makes nothing ready.
  w.window.close()
  const look = await operated()
  page(look.contents, '/')
  await look.window.browse.snapshot()
  look.contents.onInput = () => { during = look.contents.waiting }
  await look.window.browse.act({ do: 'click', ref: 1 }, go())
  assert.equal(during, 0)
  look.window.close()
  const ends = await heldForm()
  const last = ends.press('f')
  await until(() => ends.held.length === 1)
  ends.c.loading = false
  await Promise.all([last.stop(), ends.browse.leave()])
  await until(() => ends.c.waiting === 0)
  ends.w.window.close()
})

void test('what the fields hold is not asked of a page loading behind its held write: not read, at once, with nothing sent to it', { timeout: 10_000 }, async () => {
  const { w, c, browse, held, press, answer } = await heldForm()
  const sent = press('f')
  await until(() => held.length === 1)
  const { world } = c
  const asked: string[] = []
  c.world = code => { asked.push(code); return world(code) }
  const waiting = c.waiting
  const now = await Promise.race([browse.fieldsNow!([1]), new Promise(r => setTimeout(() => r('waited'), 1_000))])
  const got = [now, [...asked], c.waiting]
  c.world = world
  answer()
  c.loaded()
  await sent.stop()
  w.window.close()
  assert.deepEqual(got, [null, [], waiting])
})

void test('asked to be opened again, a page keeps what follows its `#`, by way of an empty page; any other address, and the operator\'s own, is gone to as it is', { timeout: 10_000 }, async () => {
  const w = await operated()
  const c = w.contents
  const goes = async (from: string, path: string, how?: { reopen: boolean }) => {
    c.url = `https://op.test${from}`
    const before = c.loads.length
    const { outcome } = await w.window.browse.act({ do: 'go', path }, go(), how)
    return [outcome, ...c.loads.slice(before).map(u => u.replace('https://op.test', ''))]
  }
  const got = [
    await goes('/items?tab=1#/7', '/items?tab=1', { reopen: true }), await goes('/items?tab=1#/7', '/items?tab=1'), await goes('/items?tab=1#/7', '/items?tab=1', { reopen: false }),
    await goes('/items?tab=1#/7', '/items', { reopen: true }), await goes('/items', '/items', { reopen: true }),
  ]
  // One that does not open again: the operator is told it was not done.
  c.loadURL = async url => { throw new Error(url) }
  got.push(await goes('/items#/7', '/items', { reopen: true }))
  w.window.close()
  assert.deepEqual(got, [['ok', 'about:blank', '/items?tab=1#/7'], ['ok', '/items?tab=1'], ['ok', '/items?tab=1'], ['ok', '/items'], ['ok', '/items'], ['failed']])
})

void test('a page whose fetch is held is read as any other, and what the operator looks at is never what was made ready for a held one', async () => {
  const { w, c, browse, held, login, shows, press, answer } = await heldForm()
  const calls: string[] = []
  c.called = code => { calls.push(code); return c.inPage(code) }
  const fetched = press('x', false)
  await until(() => held.length === 1)
  assert.equal(await browse.accountMarker!('login'), login)
  assert.equal((await held[0].page!.snapshot())?.address, '/')
  assert.deepEqual(calls, [])
  await fetched.stop()
  // The operator's look waits for the page to be there: a page about to go is not what came after.
  c.loading = true
  const words = browse.words!()
  await new Promise(r => setTimeout(r, 30))
  shows('u1', '3,400')
  c.loaded()
  assert.equal((await words)?.lines[0].places[1], '3,400')
  // So does the login's mark when nothing of the page is held.
  answer()
  await new Promise(r => setTimeout(r, 20))
  c.loading = true
  const mark = browse.accountMarker!('login')
  await new Promise(r => setTimeout(r, 30))
  c.loaded()
  assert.equal(await mark, login)
  assert.deepEqual(calls, [])
  w.window.close()
})

void test('a look\'s picture is of the page its words were read on: none when another came while it was drawn', async () => {
  for (const moves of [false, true]) {
    const w = await opened({ look: { path: '/page' } })
    page(w.contents, '/page')
    const { world } = w.contents
    const words = { lines: [{ row: true, places: ['合計', '1,200'] }], truncated: false, frames: false }
    w.contents.world = code => (code === browserPointMarkScript([0]) ? JSON.stringify({ ...words, shown: [true] }) : world(code))
    const looked = await (w.window as unknown as { look(signal: AbortSignal): Promise<{ pictures(lines: number[], words: unknown): Promise<string[] | null> }> }).look(go())
    w.contents.debugger.answers = method => { if (moves && method === 'Page.captureScreenshot') w.contents.emit('did-navigate', {}, 'https://op.test/next'); return drawn(method) }
    assert.equal((await looked.pictures([0], words))?.length ?? null, moves ? null : 1)
    w.window.close()
  }
})

void test('no second window beside one opened to show work, nor beside a look\'s', async () => {
  const asks = (contents: Fake.FakeContents) => { contents.emit('input-event', {}, { type: 'mouseDown' }); return contents.opens!({ url: 'https://op.test/pick', referrer: '' }).action }
  const shows = await opened({ loginFrom: newPartition() })
  assert.equal(await shows.window.browse.enter(() => false), true)
  assert.equal(asks(shows.contents), 'deny')
  const looks = await opened({ look: { path: '/page' } })
  page(looks.contents, '/page')
  const looked = await (looks.window as unknown as { look(signal: AbortSignal): Promise<unknown> }).look(go())
  assert.ok(looked && looked !== 'need-login')
  assert.equal(asks(looks.contents), 'deny')
  for (const w of [shows, looks]) w.window.close()
})

void test('real input into a site\'s page is made in one file, and which of a site\'s pages is shown is told in one: the rest of the window asks them', () => {
  const dir = new URL('../electron/', import.meta.url)
  const code = (f: string) => withoutComments(fs.readFileSync(new URL(f, dir), 'utf8'), f)
  const files = fs.readdirSync(dir).filter(f => /^browser-.*\.ts$/.test(f))
  assert.deepEqual(files.filter(f => /\bsendInputEvent\b|['"`]Input\b|\bInput\.[a-z]/.test(code(f))), ['browser-window-input.ts'])
  assert.deepEqual(files.filter(f => /\bstill\s*:/.test(code(f))), [], 'and whether the page is still the one aimed at is never said by whoever presses')
  assert.deepEqual(files.filter(f => /\bstill\s*=/.test(code(f))), ['browser-window-pages.ts'])
  assert.deepEqual(files.filter(f => /browser-window-input['"]/.test(code(f))), ['browser-window.ts'], 'the operator\'s actions alone press')
  assert.deepEqual(files.filter(f => /\bexecuteJavaScriptInIsolatedWorld\([^)]*BROWSER_BROWSE_WORLD/.test(code(f))), ['browser-window-pages.ts'])
  // A page whose write may be held is asked by one way, and that way is for such a page alone.
  assert.deepEqual(files.filter(f => /\bmainFrame\s*\.\s*executeJavaScript\b/.test(code(f))), ['browser-window-pages.ts'])
  const pages = code('browser-window-pages.ts')
  const heldPage = pages.slice(pages.indexOf('const heldPage ='), pages.indexOf('let shownDocument'))
  assert.match(heldPage, /\bwhileHeld\(/)
  assert.doesNotMatch(heldPage, /\binWorld\b/)
  assert.equal(pages.match(/\bwhileHeld\(/g)?.length, 1)
  const shell = code('browser-window.ts')
  assert.equal(shell.match(/\bwhileHeld\b/g)?.length, 1)
  assert.match(shell, /whileHeld\(browserAccountMarkerScript\(/)
  assert.doesNotMatch(shell, /inWorld\([^\n]*browserAccountMarkerScript/)
})

void test('what the actions entered is known at the write: as the held page says it then, with an earlier page\'s, the later value of the same field; a new use knows none of it', { timeout: 10_000 }, async () => {
  const { held, work } = holding()
  const w = await operated(work)
  const { browse } = w.window
  const field = (name: string, value: string): EnteredField => ({ key: name, name, heading: '', how: 'typed', value, words: value, here: true })
  /** The page says these are entered, when it was told of the press before it. */
  const holds = (c: Fake.FakeContents, ...fields: EnteredField[]) => {
    page(c, '/')
    const { world } = c
    let told = false
    c.world = code => {
      if (code === browserEnteringScript({ do: 'press', ref: 1 })) { told = true; return JSON.stringify({ fields: [], words: '見本 花子' }) }
      return code === BROWSER_ENTERED_TOOK_SCRIPT ? told ? JSON.stringify(fields) : null : world(code)
    }
  }
  const press = async (form?: string) => {
    if (form) w.contents.onInput = type => { if (type === 'mouseUp') { w.contents.onInput = () => {}; sends(w.contents, form) } }
    await browse.snapshot()
    const stop = new AbortController()
    const done = browse.act({ do: 'click', ref: 1 }, stop.signal)
    if (!form) { await done; return async () => {} }
    await until(() => held.length > 0)
    return async () => { w.contents.loaded(); stop.abort(); await done }
  }
  holds(w.contents, field('name', '前'), field('amount', '100'))
  await press()
  w.contents.emit('did-navigate', {}, 'https://op.test/confirm')
  holds(w.contents, field('amount', '200'))
  const done = await press('f')
  const said = async () => (await held.at(-1)!.page!.entered!())?.map(e => [e.name, e.value, e.here]) ?? null
  assert.deepEqual(await said(), [['name', '前', false], ['amount', '200', true]])
  await done()
  await browse.leave()
  assert.equal(await browse.enter(() => false, work), true)
  held.splice(0)
  page(w.contents, '/')
  await (await press('g'))()
  // Nothing seen and the page does not say: not the same as nothing entered (browser-entered.ts compares more then).
  assert.equal(await said(), null)
  w.window.close()
})

void test('a choice made in the site\'s second window, which closes over it, is asked of the page it was left on, by the words pressed', async () => {
  const { held, work } = holding()
  const w = await operated(work)
  page(w.contents, '/')
  const { browse } = w.window
  await browse.snapshot()
  const s = await withSecond(w)
  const { world } = s.contents
  s.contents.world = code => (code === browserEnteringScript({ do: 'press', ref: 1 }) ? JSON.stringify({ fields: [], words: '見本 花子 選択' }) : world(code))
  const first = w.contents.world
  const picked: EnteredField = { key: 'to', name: '', heading: '相手', how: 'picked', value: '見本 花子', words: '見本 花子', here: true }
  w.contents.world = code => (code === browserEnteredFromScript('見本 花子 選択') ? JSON.stringify([picked]) : first(code))
  await browse.snapshot()
  s.contents.onInput = type => { if (type === 'mouseUp') s.win.destroy() }
  await browse.act({ do: 'click', ref: 1 }, go())
  sends(w.contents, 'p', false)
  await until(() => held.length === 1)
  assert.deepEqual(await held[0].page!.entered!(), [picked])
  w.window.close()
})

void test('what a field offers to choose from is as its page says it at the write; a page that only repeats the choice has the last one seen, and a page that does not answer has none', { timeout: 10_000 }, async () => {
  const { held, work } = holding()
  const w = await operated(work)
  const { browse } = w.window
  const offers = (c: Fake.FakeContents, answer: string | null) => {
    page(c, '/')
    const { world } = c
    c.world = code => (code === BROWSER_CHOICES_SCRIPT ? answer : world(code))
  }
  const now = async () => { const v = await held.at(-1)!.page!.choices!(); return v && [...v] }
  offers(w.contents, '{"offers":[["what",[["前の言葉","1"]]]],"repeats":[]}')
  await browse.snapshot()
  offers(w.contents, '{"offers":[["what",[["安全の基本","1"]]]],"repeats":[]}')
  sends(w.contents, 'a', false)
  await until(() => held.length === 1)
  assert.deepEqual(await now(), [['what', [['安全の基本', '1']]]])
  offers(w.contents, null)
  assert.equal(await now(), null, 'it has a choice, and does not say what it offers')
  offers(w.contents, '{"offers":[],"repeats":[]}')
  assert.deepEqual(await now(), [], 'it had the field as its write was held, and has it no more')
  offers(w.contents, '{"offers":[["what",[["安全の基本","1"]]]],"repeats":[]}')
  await browse.snapshot()
  // Its confirmation only repeats it.
  w.contents.emit('did-navigate', {}, 'https://op.test/confirm')
  offers(w.contents, '{"offers":[],"repeats":["what"]}')
  await browse.snapshot()
  sends(w.contents, 'b', false)
  await until(() => held.length === 2)
  assert.deepEqual(await now(), [['what', [['安全の基本', '1']]]])
  assert.deepEqual([...browse.choices!()], [['what', [['安全の基本', '1']]]])
  // A later page with a field of its own by that name, which offers nothing.
  w.contents.emit('did-navigate', {}, 'https://op.test/other')
  offers(w.contents, '{"offers":[],"repeats":[]}')
  sends(w.contents, 'c', false)
  await until(() => held.length === 3)
  assert.deepEqual(await now(), [], 'what another page offered is not taken for it')
  await browse.leave()
  assert.equal(await browse.enter(() => false, work), true)
  assert.deepEqual([...browse.choices!()], [], 'a new use knows none of it')
  w.window.close()
})

// Measured in Electron: sent 400,200 into a window at zoom 1.25, the page got 320,160 — a press checked on one thing landed
// on another. A site's window keeps the zoom its member set (⌘+ / ⌘−).
void test('a press is put where the page has the point, whatever the zoom of the window', async () => {
  const w = await operated()
  page(w.contents, '/')
  w.contents.zoom = 1.25
  await w.window.browse.snapshot()
  assert.equal((await w.window.browse.act({ do: 'click', ref: 1 }, go())).outcome, 'ok')
  assert.deepEqual(w.contents.inputs.map(i => [i.type, i.x, i.y]), ['mouseMove', 'mouseDown', 'mouseUp'].map(type => [type, Math.round(POINT.x * 1.25), Math.round(POINT.y * 1.25)]))
  await w.window.browse.leave()
})

void test('seen on the screen, a window the AI is done with is left over only when that is let pass; one the person touched never is', async () => {
  for (const wheel of [false, true]) {
    const w = await operated(undefined, {}, { openedBy: 'ai' })
    if (wheel) w.contents.emit('input-event', {}, { type: 'mouseWheel' })
    await w.window.browse.leave()
    w.window.browse.finished?.()
    assert.equal(w.window.leftOver?.(), false)
    assert.equal(w.window.leftOver?.(true), !wheel)
    w.window.close()
  }
})
