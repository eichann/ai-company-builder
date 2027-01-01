/**
 * The window's side of a file a press brings: the run that receives files is asked at the one place a download starts, only
 * while the gate holds its window, and hears of the press, the reads, the site's second window and the person's input as
 * they happen. The shell's real code over a stand-in for Electron; which file is then the press's is
 * browser-receive-file.test.ts's, what Chromium does with it browser-receive-electron.test.ts's (macOS).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type * as Fake from './browser-window-fake/electron'
import { engine, opened, until } from './browser-window-fake/window'
import { NO_PAGE_WRITES, operatePage } from '../electron/features/browser/page-operation'
import { parseWorkAnswer } from '../shared/browser-frame-writes'
import { BROWSE_CLICKED_SCRIPT, BROWSE_TYPED_VALUE_SCRIPT, BROWSER_SNAPSHOT_SCRIPT, browseAimScript, browseFieldsNowScript, browseFocusScript, browsePointScript } from '../shared/browser-browse-script'
import { createOperatorTrail } from '../shared/browser-operator-trail'
import type { BrowserFileDoor } from '../shared/browser-receive'
import type { BrowserWorkHooks } from '../shared/browser-frame-writes'

const go = () => new AbortController().signal

/** A run that would receive everything, and writes down what it is told. */
function door() {
  const told: string[] = []
  const say = (what: string) => (...args: unknown[]) => { told.push([what, ...args].join(' ')) }
  const files: BrowserFileDoor = {
    over: say('over'), press: say('press'), opened: say('opened'), answered: say('answered'), input: say('input'), end: say('end'),
    read: r => { told.push(`read ${r.window} ${r.url} ${r.type}`) },
    take: (item, from) => { told.push(`take ${from.window} ${from.origin} ${from.onSite('https://op.test/a')} ${from.onSite('https://parts.test/a')} ${from.onSite('blob:https://op.test/a')} ${item.getFilename()}`); return true },
  }
  return { files, told }
}
function page(contents: Fake.FakeContents) {
  const answers: Record<string, unknown> = {
    [BROWSER_SNAPSHOT_SCRIPT]: { address: 'https://op.test/', elements: [{ ref: 1, role: 'button', name: '出力' }] },
    [browsePointScript(1)]: { ok: true, x: 10, y: 20 },
    [browseAimScript({ do: 'key', key: 'Enter' })!]: { ok: true, role: 'button', logLabel: 'b' },
    [BROWSE_CLICKED_SCRIPT]: { el: { role: 'button', name: '出力' } },
  }
  contents.world = asked => {
    const code = asked.endsWith(BROWSER_SNAPSHOT_SCRIPT) ? BROWSER_SNAPSHOT_SCRIPT : asked
    return code in answers ? JSON.stringify(answers[code]) : null
  }
}
/** Whether a download of that window goes on. */
function downloads(w: { ses: Fake.FakeSession }, contents: Fake.FakeContents | undefined): boolean {
  let refused = false
  w.ses.emit('will-download', { preventDefault: () => { refused = true } }, { getURL: () => 'https://op.test/f', getFilename: () => 'f.csv' }, contents)
  return !refused
}
async function reading(work?: BrowserWorkHooks) {
  const w = await opened()
  const d = door()
  page(w.contents)
  assert.equal(await w.window.browse.enter(() => false, work, d.files), true)
  d.told.length = 0
  return { ...w, ...d }
}

void test('a download goes on only for a run that reads and receives, while the gate holds its window', async () => {
  const w = await reading()
  assert.equal(downloads(w, w.contents), true)
  assert.deepEqual(w.told, [`take ${w.contents.id} https://op.test true false false f.csv`])
  assert.equal(downloads(w, undefined), false, 'of no page')
  assert.equal(downloads(w, new engine.FakeContents(w.ses)), false, 'of a page that is not the site\'s window')
  await w.window.browse.act({ do: 'go', path: '/a' }, go())
  const leaving = w.window.browse.leave()
  assert.equal(w.told.at(-1), 'end', 'before the page is opened afresh')
  await leaving
  assert.equal(downloads(w, w.contents), false, 'the person has it')
  assert.equal(w.told.filter(t => t === 'end').length, 1)
  w.window.close()

  const writes = await reading({ holdWrite: async () => ({ kind: 'fail' }), neverRead: () => false } as BrowserWorkHooks)
  assert.equal(downloads(writes, writes.contents), false, 'a run that may write')
  assert.deepEqual(writes.told, [])
  writes.window.close()
  const none = await opened()
  assert.equal(await none.window.browse.enter(() => false), true)
  assert.equal(downloads(none, none.contents), false, 'a run that receives none')
  none.window.close()
})

void test('the run hears at once that the window is not its own any more: the gate gone, the window closed, given back or opened anew', async () => {
  const ends: Array<(w: Awaited<ReturnType<typeof reading>>) => unknown> = [
    w => w.contents.debugger.goes(),
    w => w.window.close(),
    w => w.win.destroy(),
    w => { void w.window.browse.leave() },
    w => w.window.setMode('human'),
    w => w.shell.open({ partition: w.partition, site: { host: 'op.test', level: 'write', assetHosts: [] }, openedBy: 'person', onClosed: () => {} }),
  ]
  for (const [i, end] of ends.entries()) {
    const w = await reading()
    await end(w)
    assert.ok(w.told.includes('end'), `way ${i}`)
    assert.equal(downloads(w, w.contents), false, `way ${i}`)
    w.window.close()
  }
})

void test('a press is told right before it goes in, whatever makes it; everything the AI does but waiting ends the one before', async () => {
  const w = await reading()
  const id = w.contents.id
  await w.window.browse.snapshot()
  await w.window.browse.act({ do: 'click', ref: 1 }, go())
  assert.deepEqual(w.told.splice(0), ['over', `press ${id} mouse`, `input ${id} mouseMove`, `input ${id} mouseDown`, `input ${id} mouseUp`])
  await w.window.browse.act({ do: 'key', key: 'Enter' }, go())
  assert.deepEqual(w.told.splice(0), ['over', `press ${id} key`, `input ${id} keyDown`, `input ${id} char`, `input ${id} keyUp`])
  await w.window.browse.act({ do: 'wait', seconds: 0 }, go())
  assert.deepEqual(w.told.splice(0), [])
  for (const action of [{ do: 'scroll', to: 'down' }, { do: 'back' }, { do: 'go', path: '/a' }] as const) {
    await w.window.browse.act(action, go())
    assert.equal(w.told.splice(0)[0], 'over', action.do)
  }
  w.window.close()
})

void test('a press that did not go in is no press: what the person does next is not taken for the AI\'s', async () => {
  for (const [action, by] of [[{ do: 'click', ref: 1 }, 'mouse'], [{ do: 'key', key: 'Enter' }, 'key']] as const) {
    const w = await reading()
    await w.window.browse.snapshot()
    w.told.length = 0
    const stop = new AbortController()
    const { press } = w.files
    // Stopped at the last moment there is: told of, and not in yet.
    w.files.press = (...told) => { press(...told); stop.abort() }
    await w.window.browse.act(action, stop.signal)
    assert.deepEqual(w.told, ['over', `press ${w.contents.id} ${by}`, 'over'])
    w.window.close()
  }
})

void test('many fields filled in one answer end the press before like any other action, and are no press themselves', async () => {
  const w = await reading()
  const world = w.contents.world
  const looked = JSON.stringify({ address: 'https://op.test/', elements: [{ ref: 1, role: 'button', name: '出力' }, { ref: 2, role: 'textbox', name: '店' }, { ref: 3, role: 'textbox', name: '品' }] })
  w.contents.world = code => code.endsWith(BROWSER_SNAPSHOT_SCRIPT) ? looked
    : code === browseFocusScript(2) || code === browseFocusScript(3) ? true
      : code === BROWSE_TYPED_VALUE_SCRIPT ? JSON.stringify({ value: 'みほん' }) : code === browseFieldsNowScript([2, 3]) ? '["みほん","みほん"]' : world(code)
  const answers = ['{"do":"click","ref":1}', '{"do":"fill","fields":[{"ref":2,"text":"みほん"},{"ref":3,"text":"みほん"}]}', '{"do":"wait","seconds":1}']
  const trail = createOperatorTrail('browse', 'bulk')
  await operatePage({
    win: w.window.browse, writes: NO_PAGE_WRITES, record: { trail, log: [] },
    operator: { toolset: 'bulk', ask: async () => ({ ok: true, text: answers.shift()! }) },
    task: { host: 'op.test', items: 0, values: [], material: () => null, read: (text, snapshot) => parseWorkAnswer(text, { snapshot, items: 0, phase: 'work', adhoc: true, domain: 'op.test' }) },
    going: { current: () => true, whyNot: () => 'context-changed', nextStep: async () => null, nextField: async () => null, steps: 3, stalled: () => false, timeLeft: () => 60_000, signal: go() },
  })
  const steps = w.told.filter(t => /^(over|press|end)/.test(t))
  assert.deepEqual(trail.view().steps.map(s => [s.action, s.fill?.names.length]), [['click', undefined], ['fill', 2], ['wait', undefined]])
  assert.deepEqual(steps, ['over', `press ${w.contents.id} mouse`, 'over', 'over'])
  w.window.close()
})

void test('a read that was let go is told with its window and its end; one refused, and a write, are not', async () => {
  const w = await reading()
  assert.equal((await w.ses.asks(w.from({ id: 71, url: 'https://op.test/export', resourceType: 'mainFrame' }))).cancel, false)
  await w.ses.asks(w.from({ url: 'http://evil.test/x' }))
  await w.ses.asks(w.from({ url: 'https://op.test/save', method: 'POST' }))
  w.ses.hooks.onCompleted({ id: 71 }, () => {})
  w.ses.hooks.onErrorOccurred({ id: 72 }, () => {})
  assert.deepEqual(w.told, [`read ${w.contents.id} https://op.test/export mainFrame`, 'answered 71', 'answered 72'])
  w.window.close()
})

void test('a second window whose first page turns out to be a file stays until the file was asked for, so it is known whose it is', async () => {
  const w = await reading()
  w.contents.emit('input-event', {}, { type: 'mouseDown' })
  const answer = w.contents.opens!({ url: 'https://op.test/tab.csv', referrer: '' })
  const second = new engine.FakeContents(w.ses)
  let brokenOff = false
  second.loadURL = async () => { brokenOff = true; throw Object.assign(new Error('ERR_ABORTED (-3)'), { code: 'ERR_ABORTED' }) }
  answer.createWindow!({ ...answer.overrideBrowserWindowOptions, webContents: second })
  second.tells('will-frame-navigate', { isMainFrame: true, url: 'https://op.test/tab.csv' })
  await w.ses.asks({ url: 'https://op.test/tab.csv', resourceType: 'mainFrame', method: 'GET', webContentsId: second.id, webContents: second, frame: second.mainFrame })
  await until(() => brokenOff)
  await new Promise(r => setTimeout(r, 50))
  assert.equal(second.isDestroyed(), false)
  assert.equal(downloads(w, second), true)
  for (let i = 0; i < 20; i++) await Promise.resolve()
  assert.equal(second.isDestroyed(), false, 'not inside the browser\'s own event for the file')
  await until(() => second.isDestroyed())
  assert.ok(!w.told.includes('end'))
  w.window.close()
})

void test('the site\'s second window: told as it opens, received from only behind its own gate, and its going is not the run\'s end', async () => {
  const w = await reading()
  w.contents.emit('input-event', {}, { type: 'mouseDown' })
  const answer = w.contents.opens!({ url: 'https://op.test/tab.csv', referrer: '' })
  const second = new engine.FakeContents(w.ses)
  answer.createWindow!({ ...answer.overrideBrowserWindowOptions, webContents: second })
  assert.ok(w.told.includes(`opened ${second.id}`))
  assert.equal(downloads(w, second), false, 'its gate is not on yet')
  await until(() => second.debugger.commands.includes('Page.addScriptToEvaluateOnNewDocument'))
  await new Promise(r => setTimeout(r, 20))
  await w.ses.asks({ url: 'https://op.test/tab.csv', resourceType: 'mainFrame', webContentsId: second.id, webContents: second, frame: second.mainFrame })
  assert.ok(w.told.includes(`read ${second.id} https://op.test/tab.csv mainFrame`))
  second.emit('input-event', {}, { type: 'mouseDown' })
  assert.ok(w.told.includes(`input ${second.id} mouseDown`))
  assert.equal(downloads(w, second), true)
  second.debugger.goes()
  assert.equal(downloads(w, second), false, 'its gate went')
  assert.ok(!w.told.includes('end'))
  assert.equal(downloads(w, w.contents), true)
  w.window.close()
})
