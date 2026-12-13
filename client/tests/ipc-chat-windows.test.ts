// IPC characterization of 「別ウィンドウで開く」 (electron/features/chat-windows
// wired in main.ts): a consultation window is as hardened as the main window,
// the handlers that check their sender accept exactly the windows they are
// for, conversation events reach the consultation windows, and sign-out
// closes them. The window registry's rules: chat-windows.test.ts.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { loadMain, writeFiles, type MainHarness } from './ipc-harness/main-harness.ts'
import { BrowserWindow, type FakeWebContents } from './ipc-harness/fake-electron.ts'
import type { ChatSession } from '../shared/chat-history'

let h: MainHarness
let root: string

before(async () => {
  h = await loadMain()
  await h.startApp()
  root = h.companyDir('acme')
  await h.allowRoot(root)
})
after(() => h.shutdown())

const request = (title = 'A社の見積') => ({ companyId: 'acme', companyName: 'Acme', rootPath: root, title })
const windowsNow = () => BrowserWindow.getAllWindows()
type Prefs = { webPreferences: Record<string, unknown> }

async function openWindow(sessionId: string): Promise<BrowserWindow> {
  const before = windowsNow().length
  assert.deepEqual(await h.invoke('chatWindow:open', sessionId, request()), { ok: true, focused: false })
  assert.equal(windowsNow().length, before + 1)
  return windowsNow().at(-1)!
}

test('a consultation window gets the main window\'s hardened web preferences, loads only the chat page and opens no popups', async () => {
  const win = await openWindow('session-prefs')
  const main = BrowserWindow.all[0].options as Prefs
  const prefs = (win.options as Prefs).webPreferences
  // Only the main window keeps full speed behind other apps: 「AI の番」 runs there (ai-turns.md).
  const { backgroundThrottling, ...mainHardened } = main.webPreferences
  assert.equal(backgroundThrottling, false)
  assert.deepEqual(prefs, mainHardened)
  assert.equal(prefs.contextIsolation, true)
  assert.equal(prefs.nodeIntegration, false)
  assert.equal(prefs.sandbox, true)
  assert.match(String(prefs.preload), /preload\.js$/)
  // Same page as the main window (its CSP), told to show only the chat.
  assert.equal(win.webContents.loaded, BrowserWindow.all[0].webContents.loaded)
  assert.deepEqual(win.webContents.loadOptions, { query: { window: 'chat' } })
  assert.deepEqual(win.webContents.windowOpenHandler?.({ url: 'javascript:alert(1)' }), { action: 'deny' })
  assert.equal(win.webContents.navigate('https://example.com/'), true)
  win.close()
})

test('the sender checks accept exactly the windows they are for: the main window manages, a consultation window reads only its own', async () => {
  const win = await openWindow('session-senders')
  const page: FakeWebContents = win.webContents
  assert.deepEqual(await h.invokeAs(page, 'chatWindow:getContext'), { ...request(), sessionId: 'session-senders' })
  assert.equal(await h.invoke('chatWindow:getContext'), null)
  assert.equal(await h.invokeAs(page, 'chatWindow:reportStatus', { state: 'working', line: '調べています' }), true)
  assert.equal(await h.invoke('chatWindow:reportStatus', { state: 'working', line: '' }), false)
  // The main window's list hears the other window's status.
  assert.deepEqual(h.renderer().sentOn('chatWindow:changed').at(-1)?.[0], {
    windows: [{ companyId: 'acme', sessionId: 'session-senders', status: { state: 'working', line: '調べています' } }],
  })
  const opened = windowsNow().length
  assert.equal((await h.invokeAs<{ ok: boolean }>(page, 'chatWindow:open', 'other', request())).ok, false)
  assert.equal(windowsNow().length, opened)
  // Opening it again from the main window focuses the window that has it.
  assert.deepEqual(await h.invoke('chatWindow:open', 'session-senders', request()), { ok: true, focused: true })
  assert.equal(win.focused, 1)
  assert.equal(windowsNow().length, opened)
  h.fake.messageBoxResponses.push(1) // キャンセル
  win.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(win.isDestroyed(), false, 'closing mid-turn asks first; キャンセル keeps the window')
  assert.match(JSON.stringify(h.fake.messageBoxes.at(-1)), /AIが作業中です。閉じると止まります/)
  h.fake.messageBoxResponses.push(0) // 閉じる
  win.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(win.isDestroyed(), true)
  assert.deepEqual(h.renderer().sentOn('chatWindow:changed').at(-1)?.[0], { windows: [], closed: { companyId: 'acme', sessionId: 'session-senders' } })
})

test('a window opens only in a registered company folder', async () => {
  const before = windowsNow().length
  const answer = await h.invoke<{ ok: boolean }>('chatWindow:open', 'session-outside', { ...request(), rootPath: h.companyDir('not-registered') })
  assert.equal(answer.ok, false)
  assert.equal(windowsNow().length, before)
})

test('conversation changes reach the consultation windows too (a deleted conversation closes its window)', async () => {
  // History is the signed-in account's; a sign-in also closes the folders opened before it, so the member opens it again.
  await h.signInAs('u-windows', ['acme'])
  await h.allowRoot(root)
  const win = await openWindow('session-events')
  const session: ChatSession = { id: 'session-events', companyId: 'acme', title: 't', messages: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
  await h.invoke('chatHistory:saveSession', 'acme', session)
  await h.invoke('chatHistory:deleteSession', 'acme', 'session-events')
  assert.ok(win.webContents.sentOn('chatHistory:changed').some(([change]) => (change as { deletedSessionId?: string }).deletedSessionId === 'session-events'))
  win.close()
})

test('signing out closes every consultation window without asking', async () => {
  const win = await openWindow('session-signout')
  await h.invokeAs(win.webContents, 'chatWindow:reportStatus', { state: 'working', line: '' })
  const boxes = h.fake.messageBoxes.length
  await h.invoke('auth:signOut')
  assert.equal(win.isDestroyed(), true)
  assert.equal(h.fake.messageBoxes.length, boxes)
  assert.deepEqual(await h.invoke('chatWindow:list'), [])
})

test('a file link in a consultation window opens in the main window: checked by main (own company folder, real location, on disk), then the main window comes up', async () => {
  // Signing out (above) left no folder reachable: the member opens the company again.
  await h.allowRoot(root)
  const win = await openWindow('session-file')
  const page: FakeWebContents = win.webContents
  const other = h.companyDir('other-company')
  await h.allowRoot(other)
  writeFiles(root, { '営業部/企画/骨子.md': '# 骨子' })
  writeFiles(other, { 'a.md': 'x' })
  fs.symlinkSync(path.join(other, 'a.md'), path.join(root, 'link.md'))
  const file = `${root}/営業部/企画/骨子.md`
  const main = BrowserWindow.all[0]
  const focusedBefore = main.focused
  const requested = () => h.renderer().sentOn('chatWindow:fileRequested').map(([request]) => (request as { path: string }).path)

  assert.deepEqual(await h.invokeAs(page, 'chatWindow:openFile', file), { ok: true })
  assert.deepEqual(requested(), [file])
  assert.equal(main.focused, focusedBefore + 1)
  // The consultation windows never hear it: only the main window has the editor.
  assert.equal(page.sentOn('chatWindow:fileRequested').length, 0)

  for (const refused of [`${other}/a.md`, `${root}/link.md`, `${root}/ない.md`, `${root}/営業部`, '/etc/hosts']) {
    assert.equal((await h.invokeAs<{ ok: boolean }>(page, 'chatWindow:openFile', refused)).ok, false, refused)
  }
  // Only a consultation window uses this channel.
  assert.equal((await h.invoke<{ ok: boolean }>('chatWindow:openFile', file)).ok, false)
  assert.deepEqual(requested(), [file])
  win.close()
})
