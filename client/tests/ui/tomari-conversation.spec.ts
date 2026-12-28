// とまり's conversation screen (とまり design §2-2, §4-2, piece T10) in the real chat panel: tests/chat-header-ui.tsx
// ?tomari=1 with the real slot (tests/tomari-preview-ui.tsx). Pins: the row at the top of 「AIへの相談」, not a tab (no close,
// no delete), とまり's name and face on its replies, the app's line and 「ここで覚え直しました」, ＋ opening a new tab instead of
// replacing とまり, and 「とまりが覚えていること」: fixed in place, 忘れて, 全部忘れる after a confirmation; a record the member
// can no longer read is counted, never named. SCREENSHOTS=<dir> shoots the pinned row and the memory view.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const SCREENSHOTS = process.env.SCREENSHOTS
type Calls = { saves: number; fixes: Array<{ lineId: string; text: string }>; forgot: string[]; forgotAll: number; continued: number }
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __acbTomari: Calls }).__acbTomari)
const pinnedRow = (page: Page) => page.locator('[data-tomari-pinned]')
const tomariPane = (page: Page) => page.locator('[data-pinned-conversation]')

async function openTomari(page: Page) {
  const state = await openPreview(page, 'chat-header', { tomari: '1', list: 'open', turn: 'manual' })
  await expect(pinnedRow(page)).toBeVisible()
  return state
}

const composerInput = (page: Page) => page.locator('.cm-content[role="textbox"]').locator('visible=true')
const workStoryButton = (page: Page) => page.locator('[data-composer-drop]').locator('visible=true').getByRole('button', { name: '仕事を説明する' })
const answerHanded = (page: Page, ids: string[]) => page.evaluate(ids_ => (window as unknown as { __acbTomariHandedAnswer: (ids: string[]) => void }).__acbTomariHandedAnswer(ids_), ids)

test('「仕事を説明する」 waits for the handed list: absent while it is unread, shown once an ordinary consultation is known', async ({ page }) => {
  const state = await openPreview(page, 'chat-header', { tomari: '1', list: 'open', turn: 'manual', workStories: '1', history: 'record', handedHold: '1' })
  await expect(composerInput(page)).toBeVisible()
  await expect(workStoryButton(page)).toHaveCount(0)
  await answerHanded(page, [])
  await expect(workStoryButton(page)).toBeVisible()
  expectNoPageErrors(state)
})

test('「仕事を説明する」 stays absent once the read list says the consultation was handed on', async ({ page }) => {
  const state = await openPreview(page, 'chat-header', { tomari: '1', list: 'open', turn: 'manual', workStories: '1', history: 'record', handedHold: '1' })
  await expect(composerInput(page)).toBeVisible()
  await answerHanded(page, ['rec-meeting'])
  await expect(page.locator('[data-started-by-pinned]')).toHaveCount(1)
  await expect(workStoryButton(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('とまり is pinned at the top of 「AIへの相談」: its row comes first, has no close or delete, and opens とまり\'s conversation', async ({ page }) => {
  const state = await openTomari(page)
  const list = page.locator('[data-consultation-list]')
  // First in the list, before every group of consultations.
  const first = list.locator('[data-tomari-pinned], section').first()
  await expect(first).toHaveAttribute('data-tomari-pinned', 'true')
  await expect(pinnedRow(page)).toContainText('とまり')
  // Nothing asked of とまり waits: a short line, never the cut explanation (no close or delete button says that).
  await expect(pinnedRow(page).locator('[data-tomari-row-line]')).toHaveText('いつでも話しかけられます')
  await expect(pinnedRow(page)).not.toContainText('閉じたり')
  await expect(pinnedRow(page).getByRole('button')).toHaveCount(0)
  if (SCREENSHOTS) await list.screenshot({ path: `${SCREENSHOTS}/tomari-pinned.png` })

  await pinnedRow(page).click()
  await expect(pinnedRow(page)).toHaveAttribute('aria-current', 'page')
  const pane = tomariPane(page)
  await expect(pane).toBeVisible()
  // とまり's name and face over its reply, the app's line drawn as the app's, the re-summary line after the member's words.
  await expect(pane.getByText('「見積もり」の相談に「金額は税込で」と伝えました。')).toBeVisible()
  await expect(pane.getByText('とまり', { exact: true }).first()).toBeVisible()
  await expect(pane.getByRole('img', { name: 'とまり' }).first()).toBeVisible()
  await expect(pane.locator('[data-app-line]')).toContainText('アプリより')
  await expect(pane.locator('[data-divider]')).toContainText('ここで覚え直しました')
  // Not a tab: nothing in the header closes it, and 「別ウィンドウで開く」 is not offered for it.
  await expect(pane.getByRole('button', { name: '別ウィンドウで開く' })).toHaveCount(0)
  if (SCREENSHOTS) await page.locator('#root').screenshot({ path: `${SCREENSHOTS}/tomari-conversation.png` })
  expectNoPageErrors(state)
})

test('＋ while とまり is shown opens a new consultation of its own: とまり stays as it was', async ({ page }) => {
  await openTomari(page)
  await pinnedRow(page).click()
  await tomariPane(page).getByRole('button', { name: /新しい相談|相談を始める|新規/ }).first().click()
  await expect(tomariPane(page)).toBeHidden()
  await expect(pinnedRow(page)).not.toHaveAttribute('aria-current', 'page')
  await pinnedRow(page).click()
  await expect(tomariPane(page).getByText('「見積もり」の相談に「金額は税込で」と伝えました。')).toBeVisible()
})

test('main hears whether とまり is in front of the member (T15: no Mac notification meanwhile): shown → its company, another tab → none', async ({ page }) => {
  await openTomari(page)
  const onScreen = async () => (await calls(page) as Calls & { onScreen: Array<string | null> }).onScreen
  await expect.poll(async () => (await onScreen()).filter(c => c !== null)).toEqual([])
  await pinnedRow(page).click()
  await expect.poll(async () => (await onScreen()).at(-1)).toBe('preview-company')
  await tomariPane(page).getByRole('button', { name: /新しい相談|相談を始める|新規/ }).first().click()
  await expect.poll(async () => (await onScreen()).at(-1)).toBeNull()
})

test('「とまりが覚えていること」: a line fixed in place, 忘れて, and 全部忘れる after a confirmation; an unreadable record is only counted', async ({ page }) => {
  const state = await openTomari(page)
  await pinnedRow(page).click()
  await tomariPane(page).getByRole('button', { name: 'とまりが覚えていること' }).click()
  const memory = page.getByRole('region', { name: 'とまりが覚えていること' })
  await expect(memory).toBeVisible()
  await expect(memory.locator('[data-memo-line]')).toHaveCount(3)
  // The readable record by the title the server answered now; the unreadable one never named.
  await expect(memory.locator('[data-memo-line="l1"]')).toContainText('見積書を作り直す')
  await expect(memory.locator('[data-memo-unreadable]')).toHaveText('見られなくなった記録が1件あります（件名は出しません）')
  if (SCREENSHOTS) await memory.screenshot({ path: `${SCREENSHOTS}/tomari-memory.png` })

  // The member can no longer read task-0000aa: opened again, the panel does not name it from the earlier answer.
  await page.evaluate(() => (window as unknown as { __acbTomariRevoke: () => void }).__acbTomariRevoke())
  await memory.getByRole('button', { name: '閉じる' }).click()
  await tomariPane(page).getByRole('button', { name: 'とまりが覚えていること' }).click()
  await expect(memory.locator('[data-memo-line="l1"]')).not.toContainText('見積書を作り直す')
  await expect(memory.locator('[data-memo-unreadable]')).toHaveText('見られなくなった記録が2件あります（件名は出しません）')

  // Fixed where it is shown (edit in place): the words turn into a field, ⌘Enter saves.
  await memory.locator('[data-memo-line="l2"]').getByRole('button', { name: /覚えていることを直す/ }).first().click()
  const field = memory.getByRole('textbox', { name: /覚えていること/ })
  await field.fill('金曜の朝に見直す')
  await field.press('ControlOrMeta+Enter')
  await expect(memory.locator('[data-memo-line="l2"]')).toContainText('金曜の朝に見直す')
  expect((await calls(page)).fixes).toEqual([{ lineId: 'l2', text: '金曜の朝に見直す' }])

  await memory.locator('[data-memo-line="l3"]').getByRole('button', { name: '忘れて' }).click()
  await expect(memory.locator('[data-memo-line]')).toHaveCount(2)
  await expect(memory.getByRole('status')).toContainText('忘れました')
  expect((await calls(page)).forgot).toEqual(['l3'])

  // 全部忘れる asks first; やめる changes nothing.
  await memory.getByRole('button', { name: '全部忘れる…' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('記録は消えません')
  await confirm.getByRole('button', { name: 'キャンセル' }).click()
  expect((await calls(page)).forgotAll).toBe(0)
  await memory.getByRole('button', { name: '全部忘れる…' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '全部忘れる' }).click()
  await expect(memory.locator('[data-memo-empty]')).toBeVisible()
  expect((await calls(page)).forgotAll).toBe(1)
  // The conversation was emptied underneath: the tab starts again from the store, the old words gone.
  await memory.getByRole('button', { name: '閉じる' }).click()
  await expect(tomariPane(page).getByText('「見積もり」の相談に「金額は税込で」と伝えました。')).toHaveCount(0)
  expectNoPageErrors(state)
})

type Control = { open(): boolean; send(chunk: unknown): void; text(id: string, delta: string): void; finish(): void }
const chat = async <T>(page: Page, fn: (control: Control) => T) =>
  (await page.evaluateHandle(() => (window as unknown as { __acbChat: Control }).__acbChat)).evaluate(fn)
const appLine = (page: Page, id: string, words: string) =>
  page.evaluate(([i, w]) => (window as unknown as { __acbTomariAppLine: (id: string, content: string) => void }).__acbTomariAppLine(i, w), [id, words])

test('a line main puts in while とまり is open shows at once: once, and never in the middle of a reply', async ({ page }) => {
  const state = await openTomari(page)
  await pinnedRow(page).click()
  const pane = tomariPane(page)
  await expect(pane.locator('[data-app-line]')).toHaveCount(1)
  // A handed consultation finished (T7's line): the open conversation reads it in, without opening again.
  await appLine(page, 'tl-req-1-finished-1', '渡した相談が終わりました。結果は「AIへの相談」から開けます。')
  await expect(pane.locator('[data-app-line]')).toHaveCount(2)
  await expect(pane.locator('[data-app-line]').last()).toContainText('渡した相談が終わりました')
  // Told again (another change of とまり): never twice.
  await appLine(page, 'tl-req-1-finished-1', '渡した相談が終わりました。結果は「AIへの相談」から開けます。')
  await page.waitForTimeout(300)
  await expect(pane.locator('[data-app-line]')).toHaveCount(2)

  // While とまり's reply streams, a new line waits; the reply is never cut, and the line comes after it.
  await pane.locator('.cm-content[role="textbox"]').click()
  await page.keyboard.insertText('会議の準備はどう？')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(() => chat(page, c => c.open())).toBe(true)
  await chat(page, c => { c.send({ type: 'text-start', id: 't1' }); c.text('t1', '会議の準備は') })
  await appLine(page, 'tl-req-2-yourTurn-1', '渡した相談が、あなたの番になりました。')
  await page.waitForTimeout(500)
  await expect(pane.locator('[data-app-line]')).toHaveCount(2)
  await chat(page, c => { c.text('t1', '進んでいます。'); c.send({ type: 'text-end', id: 't1' }); c.finish() })
  await expect(pane.getByText('会議の準備は進んでいます。')).toBeVisible()
  await expect(pane.locator('[data-app-line]')).toHaveCount(3)
  await expect(pane.locator('[data-app-line]').last()).toContainText('あなたの番になりました')
  await expect(pane.getByText('会議の準備は進んでいます。')).toBeVisible()
  expectNoPageErrors(state)
})

// Orchestrator design 2026-12-04 (§4 I9, D-O4): 「New request id — sequential works.」, a note the AI wrote to itself
// between tool calls, reached the member as とまり's answer. Its words around tool calls fold into 「作業メモ」 from the
// start, and once the reply ended normally only what it said after its last call shows.
test('an English line written between tool calls is never shown as とまり\'s answer: it folds into 作業メモ from the start, the answer shows alone', async ({ page }) => {
  const state = await openTomari(page)
  await pinnedRow(page).click()
  const pane = tomariPane(page)
  await pane.locator('.cm-content[role="textbox"]').click()
  await page.keyboard.insertText('4つ並行で始めて')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(() => chat(page, c => c.open())).toBe(true)
  const note = 'New request id — sequential works.'
  await chat(page, c => { c.send({ type: 'text-start', id: 't1' }); c.text('t1', 'New request id — sequential works.') })
  // A moment later, the line is still no answer: the reply may go on with a tool call.
  await expect(pane.locator('[data-work-notes="closed"]')).toContainText('作業中です')
  await page.waitForTimeout(400)
  await expect(pane.locator('[data-assistant-text]').filter({ hasText: note })).toHaveCount(0)
  await expect(pane.getByText(note)).toHaveCount(0)
  await chat(page, c => {
    c.send({ type: 'text-end', id: 't1' })
    c.send({ type: 'tool-input-available', toolCallId: 'call-1', toolName: 'mcp__acb_tomari__tomari_hand_off', dynamic: true, providerExecuted: true, input: {} })
    c.send({ type: 'tool-output-available', toolCallId: 'call-1', dynamic: true, providerExecuted: true, output: 'ok' })
    c.send({ type: 'text-start', id: 't2' }); c.text('t2', '4件を受け付けました。順番に始めています。'); c.send({ type: 'text-end', id: 't2' })
  })
  // Still being written: the Japanese words are notes too until the reply ends (a call may follow them).
  await expect(pane.locator('[data-assistant-text]').filter({ hasText: '4件を受け付けました' })).toHaveCount(0)
  await chat(page, c => c.finish())
  await expect(pane.locator('[data-assistant-text]').filter({ hasText: '4件を受け付けました。順番に始めています。' })).toBeVisible()
  await expect(pane.getByText(note)).toHaveCount(0)
  // The notes are there to read when opened, never as the answer.
  await pane.locator('[data-work-notes]').click()
  await expect(pane.locator('[data-work-note]')).toHaveText(note)
  await expect(pane.locator('[data-assistant-text]').filter({ hasText: note })).toHaveCount(0)
  expectNoPageErrors(state)
})

// Codex review of stage 0-B: a stopped reply stays stopped after a later turn ends normally — its words never become
// an answer then.
test('a reply the member stopped keeps its words as 作業メモ, also after the next turn ends', async ({ page }) => {
  const state = await openTomari(page)
  await pinnedRow(page).click()
  const pane = tomariPane(page)
  const send = async (words: string) => {
    await pane.locator('.cm-content[role="textbox"]').click()
    await page.keyboard.insertText(words)
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect.poll(() => chat(page, c => c.open())).toBe(true)
  }
  await send('見積もりを調べて')
  await chat(page, c => { c.send({ type: 'text-start', id: 's1' }); c.text('s1', '見積もりを調べかけています') })
  await pane.getByRole('button', { name: '停止', exact: true }).click()
  await expect(pane.locator('[data-reply-stopped]')).toHaveCount(1)
  await expect(pane.locator('[data-assistant-text]').filter({ hasText: '見積もりを調べかけています' })).toHaveCount(0)
  await send('やっぱり大丈夫です')
  await chat(page, c => { c.send({ type: 'text-start', id: 's2' }); c.text('s2', 'わかりました。'); c.send({ type: 'text-end', id: 's2' }); c.finish() })
  await expect(pane.locator('[data-assistant-text]').filter({ hasText: 'わかりました。' })).toBeVisible()
  await expect(pane.locator('[data-reply-stopped]')).toHaveCount(1)
  await expect(pane.locator('[data-assistant-text]').filter({ hasText: '見積もりを調べかけています' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('「頼んだこと」\'s ［開く］ on a card brings とまり to the front at that message, and still moves it when とまり is in front already', async ({ page }) => {
  const state = await openTomari(page)
  const run = (messageId: string) => page.evaluate(id => (window as unknown as { __acbCommands: { run: (c: string, a: unknown) => Promise<unknown> } }).__acbCommands
    .run('chat.openConsultation', { sessionId: 'tomari-preview0000000000000000000000', messageId: id }), messageId)
  // Another tab in front: とまり comes to the front, the card's message marked.
  await run('ta2')
  await expect(tomariPane(page)).toBeVisible()
  await expect(tomariPane(page).locator('[data-message-marked]')).toContainText('端数の扱い')
  // とまり already in front: pressing again is not nothing — the message is marked again (and scrolled to).
  await expect(tomariPane(page).locator('[data-message-marked]')).toHaveCount(0, { timeout: 5_000 })
  await run('ta1')
  await expect(tomariPane(page).locator('[data-message-marked]')).toContainText('「見積もり」の相談に「金額は税込で」と伝えました。')
  expectNoPageErrors(state)
})

test('［まとめを聞く］ under a group\'s line asks とまり as the app: the message carries the id main gave, no own-words mark', async ({ page }) => {
  const state = await openTomari(page)
  await pinnedRow(page).click()
  await page.evaluate(() => (window as unknown as { __acbTomariAppLine: (id: string, content: string) => void }).__acbTomariAppLine('tl-msg-g-done', '頼んだ2件が終わりました。'))
  const line = tomariPane(page).locator('[data-app-line]', { hasText: '頼んだ2件が終わりました' })
  await line.getByRole('button', { name: '［まとめを聞く］' }).click()
  const sent = async () => (await page.evaluate(() => (window as unknown as { __acbChat: { requests: Array<{ path: string; body: { messages?: Array<{ id: string; metadata?: { appSent?: boolean } }>; ownWordsMarks?: unknown } | null }> } }).__acbChat.requests))
    .filter(r => r.path === '/api/chat').at(-1)?.body ?? null
  await expect.poll(async () => (await sent())?.messages?.at(-1)?.id).toBe('ts-msg-g')
  const body = await sent()
  expect(body?.messages?.at(-1)?.metadata?.appSent).toBe(true)
  expect(body?.ownWordsMarks ?? []).toEqual([])
  await expect(line.getByRole('button', { name: '［まとめを聞く］' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('［まとめを聞く］ pressed while とまり works is not lost: nothing is sent, and the button comes back', async ({ page }) => {
  const state = await openTomari(page)
  await pinnedRow(page).click()
  const pane = tomariPane(page)
  await pane.locator('.cm-content[role="textbox"]').click()
  await page.keyboard.insertText('今日の予定は？')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(() => chat(page, c => c.open())).toBe(true)
  await page.evaluate(() => (window as unknown as { __acbTomariAppLine: (id: string, content: string) => void }).__acbTomariAppLine('tl-msg-g-done', '頼んだ2件が終わりました。'))
  await chat(page, c => { c.send({ type: 'text-start', id: 't1' }); c.text('t1', '確かめています') })
  const line = pane.locator('[data-app-line]', { hasText: '頼んだ2件が終わりました' })
  // The line waits for the reply; once in, press while とまり still works.
  await chat(page, c => { c.text('t1', '。'); c.send({ type: 'text-end', id: 't1' }); c.finish() })
  await expect(line).toBeVisible()
  await pane.locator('.cm-content[role="textbox"]').click()
  await page.keyboard.insertText('もうひとつ')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(() => chat(page, c => c.open())).toBe(true)
  await line.getByRole('button', { name: '［まとめを聞く］' }).click()
  await expect(line.getByRole('alert')).toContainText('いまはまとめを頼めませんでした')
  await expect(line.getByRole('button', { name: '［まとめを聞く］' })).toBeVisible()
  const ids = await page.evaluate(() => (window as unknown as { __acbChat: { requests: Array<{ path: string; body: { messages?: Array<{ id: string }> } | null }> } }).__acbChat.requests
    .filter(r => r.path === '/api/chat').map(r => r.body?.messages?.at(-1)?.id))
  expect(ids).not.toContain('ts-msg-g')
  expectNoPageErrors(state)
})
