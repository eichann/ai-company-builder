// The ways to call とまり (とまり design §2-1, §2-2, piece T11) on chat-header-ui.html?tomari=1&talk=1 — the real slot, the
// real chat panel with とまり pinned, a stand-in for 受け箱's top, the real ⌘K palette. Pins: the inbox's box sends on
// ⌘Enter only (Enter a new line, nothing while a word is composed) as the person's own words (T4's mark) into とまり's
// conversation, which comes to the front (the caret stays where it was), the short answer under the box with ［会話を開く］; the call key opens the strip from
// anywhere but never takes a press a field kept or a composing key; ⌘K finds 「とまりに話しかける」 with とまり's face; T10's
// gate hides all of it. SCREENSHOTS=<dir> shoots the box with its answer, the strip and the ⌘K row.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const SCREENSHOTS = process.env.SCREENSHOTS
type Control = {
  requests: Array<{ path: string; body: Record<string, unknown> | null }>
  open(): boolean
  send(chunk: unknown): void
  text(id: string, delta: string): void
  finish(): void
}
const chat = async <T>(page: Page, fn: (control: Control) => T) =>
  (await page.evaluateHandle(() => (window as unknown as { __acbChat: Control }).__acbChat)).evaluate(fn)
const chatBodies = (page: Page) => chat(page, c => c.requests.filter(r => r.path === '/api/chat').map(r => r.body as { ownWordsMarks?: string[]; messages?: Array<{ parts?: Array<{ text?: string }> }> }))
const turnStarted = (page: Page) => expect.poll(() => chat(page, c => c.open())).toBe(true)
const reply = async (page: Page, text: string) => (await page.evaluateHandle(() => (window as unknown as { __acbChat: Control }).__acbChat))
  .evaluate((c, t) => { c.send({ type: 'text-start', id: 't1' }); c.text('t1', t); c.send({ type: 'text-end', id: 't1' }); c.finish() }, text)

const inboxBox = (page: Page) => page.locator('[data-tomari-talk="inbox"]')
const inboxField = (page: Page) => inboxBox(page).getByRole('textbox', { name: 'とまりに話しかける' })
const strip = (page: Page) => page.getByRole('dialog', { name: 'とまりの入力の帯' })
const CALL_KEY = 'ControlOrMeta+Shift+Space'

async function openTalk(page: Page, query: Record<string, string> = {}) {
  const state = await openPreview(page, 'chat-header', { tomari: '1', talk: '1', turn: 'manual', width: '1200', ...query })
  return state
}

test('the inbox box: Enter is a new line, ⌘Enter sends the words as the member\'s own into とまり, and the short answer opens the conversation', async ({ page }) => {
  const state = await openTalk(page)
  await expect(inboxField(page)).toBeVisible()
  await inboxField(page).click()
  await page.keyboard.type('サンプル商事の見積もり')
  await page.keyboard.press('Enter')
  await page.keyboard.type('どうなってる？')
  // Enter made a new line and sent nothing.
  await expect(inboxField(page)).toHaveValue('サンプル商事の見積もり\nどうなってる？')
  expect(await chatBodies(page)).toHaveLength(0)

  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(async () => (await chatBodies(page)).length).toBe(1)
  // The same path as the composer's send: T4's mark for exactly these words (main gives it only at a real press).
  expect((await chatBodies(page))[0].ownWordsMarks).toEqual(['mark:サンプル商事の見積もり\nどうなってる？'])
  await expect(inboxField(page)).toHaveValue('')
  await expect(inboxBox(page).locator('[data-tomari-answer="waiting"]')).toContainText('とまりが考えています')
  // とまり's conversation comes to the front with the words and its thinking state (owner FB 2026-12-01: the member
  // saw no answer appear anywhere), and the caret stays in the box: nothing is taken from what the member does.
  const shown = page.locator('[data-pinned-conversation]')
  await expect(shown).toBeVisible()
  await expect(shown.getByText('どうなってる？')).toBeVisible()
  await expect(shown.getByText('応答中...')).toBeVisible()
  await expect(inboxField(page)).toBeFocused()

  await turnStarted(page)
  await reply(page, '「サンプル商事の見積もり」の件ですね。\n\n- 11/26 に見積もりを送りました\n- 返事の見込みは 12/2 です')
  const answer = inboxBox(page).locator('[data-tomari-answer="answered"]')
  await expect(answer).toContainText('「サンプル商事の見積もり」の件ですね。 11/26 に見積もりを送りました 返事の見込みは 12/2 です')
  if (SCREENSHOTS) await page.locator('[data-talk-preview] section').screenshot({ path: `${SCREENSHOTS}/tomari-inbox-box.png` })

  await answer.getByRole('button', { name: '会話を開く' }).click()
  const pane = page.locator('[data-pinned-conversation]')
  await expect(pane).toBeVisible()
  await expect(pane.getByText('返事の見込みは 12/2 です')).toBeVisible()
  expectNoPageErrors(state)
})

test('the inbox box sends nothing while a word is being composed: the Enter that confirms a conversion stays the IME\'s', async ({ page }) => {
  await openTalk(page)
  await inboxField(page).click()
  await page.keyboard.type('みつもり')
  // As Chromium reports a ⌘Enter during composition (isComposing, keyCode 229).
  await inboxField(page).evaluate(el => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, isComposing: true, keyCode: 229, bubbles: true, cancelable: true }))
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  })
  await page.waitForTimeout(200)
  expect(await chatBodies(page)).toHaveLength(0)
  await expect(inboxField(page)).toHaveValue('みつもり')
})

test('the call key opens the strip from anywhere, sends from it on ⌘Enter, and Esc gives the focus back', async ({ page }) => {
  const state = await openTalk(page)
  const other = page.getByRole('textbox', { name: 'ほかの入力欄' })
  await other.click()
  await page.keyboard.type('下書き')
  await page.keyboard.press(CALL_KEY)
  await expect(strip(page)).toBeVisible()
  await expect(strip(page).getByRole('textbox', { name: 'とまりに話しかける' })).toBeFocused()
  // The field the member was in keeps what they typed: the key took nothing from it.
  await expect(other).toHaveValue('下書き')
  if (SCREENSHOTS) await strip(page).screenshot({ path: `${SCREENSHOTS}/tomari-strip.png` })

  await page.keyboard.type('研修資料の件、中村さんに催促しておいて')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect.poll(async () => (await chatBodies(page)).length).toBe(1)
  expect((await chatBodies(page))[0].ownWordsMarks).toEqual(['mark:研修資料の件、中村さんに催促しておいて'])
  // As from the inbox's box: とまり's conversation shows behind the strip, the caret stays in the strip.
  await expect(page.locator('[data-pinned-conversation]').getByText('研修資料の件、中村さんに催促しておいて')).toBeVisible()
  await expect(strip(page).getByRole('textbox', { name: 'とまりに話しかける' })).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(strip(page)).toBeHidden()
  await expect(other).toBeFocused()
  expectNoPageErrors(state)
})

test('the call key never takes a press the field kept, a composing key or another key; the member\'s chosen key works', async ({ page }) => {
  await openTalk(page)
  // A field that handles the key itself keeps it.
  await page.getByRole('textbox', { name: 'キーを自分で使う欄' }).click()
  await page.keyboard.press(CALL_KEY)
  await expect(strip(page)).toBeHidden()
  // A key pressed while a word is composed is the IME's.
  const other = page.getByRole('textbox', { name: 'ほかの入力欄' })
  await other.click()
  await other.evaluate(el => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', metaKey: true, ctrlKey: true, shiftKey: true, isComposing: true, keyCode: 229, bubbles: true, cancelable: true }))
  })
  await expect(strip(page)).toBeHidden()
  // Plain typing, Space and Shift+Space stay text.
  await page.keyboard.type('a b')
  await page.keyboard.press('Shift+Space')
  await expect(other).toHaveValue('a b ')
  await expect(strip(page)).toBeHidden()

  // The member chose ⌘⇧K / Ctrl+Shift+K (T14): only that key opens it now.
  await openTalk(page, { callkey: JSON.stringify({ code: 'KeyK', meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin', alt: false, shift: true }) })
  await expect(inboxField(page)).toBeVisible()
  await page.getByRole('textbox', { name: 'ほかの入力欄' }).click()
  await page.keyboard.press(CALL_KEY)
  await expect(strip(page)).toBeHidden()
  await page.keyboard.press('ControlOrMeta+Shift+KeyK')
  await expect(strip(page)).toBeVisible()
})

test('⌘K finds 「とまりに話しかける」 with とまり\'s face, and choosing it opens the strip', async ({ page }) => {
  await openTalk(page)
  await expect(inboxField(page)).toBeVisible()
  await page.getByRole('button', { name: '探す', exact: true }).click()
  const palette = page.getByRole('dialog', { name: '探す' })
  await palette.getByRole('textbox', { name: '名前で探す' }).fill('とまり')
  const row = palette.getByRole('option', { name: /とまりに話しかける/ })
  await expect(row).toBeVisible()
  await expect(row).toContainText('とまり')
  await expect(row.getByRole('img', { name: 'とまり' })).toBeVisible()
  if (SCREENSHOTS) await palette.screenshot({ path: `${SCREENSHOTS}/tomari-palette-row.png` })
  await row.click()
  await expect(strip(page)).toBeVisible()
})

test('T10\'s gate hides all of it: no box, no key, no ⌘K row, no pinned conversation', async ({ page }) => {
  const state = await openTalk(page, { shown: 'no', list: 'open' })
  await expect(page.getByRole('textbox', { name: 'ほかの入力欄' })).toBeVisible()
  await page.waitForTimeout(300)
  await expect(page.locator('[data-tomari-talk]')).toHaveCount(0)
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(0)
  await page.getByRole('textbox', { name: 'ほかの入力欄' }).click()
  await page.keyboard.press(CALL_KEY)
  await expect(strip(page)).toBeHidden()
  await page.getByRole('button', { name: '探す', exact: true }).click()
  await page.getByRole('dialog', { name: '探す' }).getByRole('textbox', { name: '名前で探す' }).fill('とまり')
  await expect(page.getByRole('option', { name: /とまりに話しかける/ })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a role not read at startup: とまり comes by itself once the gate can say yes (no settings touched); a definite no is not asked again', async ({ page }) => {
  // 0.7.10: the first `tomari:open` came while the role read timed out, and nothing asked again until the settings closed.
  await page.clock.install()
  const state = await openTalk(page, { list: 'open', shown: 'later' })
  const opens = () => page.evaluate(() => (window as unknown as { __acbTomari: { opens: number } }).__acbTomari.opens)
  await expect.poll(opens).toBe(1)
  await expect(page.locator('[data-tomari-talk]')).toHaveCount(0)
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(0)
  await page.clock.runFor(2_000)
  await expect.poll(opens).toBe(2)
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { __acbTomariRoleRead: () => void }).__acbTomariRoleRead())
  await page.clock.runFor(5_000)
  await expect(inboxField(page)).toBeVisible()
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(1)
  await page.clock.runFor(300_000)
  expect(await opens(), 'offered: nothing more asked').toBe(3)
  expectNoPageErrors(state)
})

test('a role never read: asked again only a few times (about two minutes), then nothing until the settings close', async ({ page }) => {
  await page.clock.install()
  const state = await openTalk(page, { list: 'open', shown: 'later' })
  const opens = () => page.evaluate(() => (window as unknown as { __acbTomari: { opens: number } }).__acbTomari.opens)
  await expect.poll(opens).toBe(1)
  for (const ms of [2_000, 5_000, 15_000, 30_000, 60_000]) await page.clock.runFor(ms)
  await expect.poll(opens).toBe(6)
  await page.clock.runFor(600_000)
  expect(await opens(), 'bounded: no polling').toBe(6)
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { __acbTomariRoleRead: () => void }).__acbTomariRoleRead())
  await page.evaluate(() => (window as unknown as { __acbTomariSettingsClosed: (on: boolean) => void }).__acbTomariSettingsClosed(true))
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(1)
  expectNoPageErrors(state)
})

test('an older ask answering late changes nothing: とまり offered since stays, and nothing is asked again for it', async ({ page }) => {
  await page.clock.install()
  const state = await openTalk(page, { list: 'open', shown: 'slow-first' })
  const opens = () => page.evaluate(() => (window as unknown as { __acbTomari: { opens: number } }).__acbTomari.opens)
  await expect.poll(opens).toBe(1)
  // The settings close meanwhile: a newer ask, offered.
  await page.evaluate(() => (window as unknown as { __acbTomariSettingsClosed: (on: boolean) => void }).__acbTomariSettingsClosed(true))
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(1)
  await page.evaluate(() => (window as unknown as { __acbTomariFirstAnswers: () => void }).__acbTomariFirstAnswers())
  await page.clock.runFor(300_000)
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(1)
  await expect(inboxField(page)).toBeVisible()
  expect(await opens(), 'the late \'unknown\' asked nothing again').toBe(2)
  expectNoPageErrors(state)
})

test('a definite no (not shown to this member) is never asked again by itself', async ({ page }) => {
  await page.clock.install()
  const state = await openTalk(page, { list: 'open', shown: 'no' })
  const opens = () => page.evaluate(() => (window as unknown as { __acbTomari: { opens: number } }).__acbTomari.opens)
  await expect.poll(opens).toBe(1)
  await page.clock.runFor(300_000)
  expect(await opens()).toBe(1)
  await expect(page.locator('[data-tomari-talk]')).toHaveCount(0)
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('「とまりを使う」 turned off in the settings hides all of it once they close, and on again brings it back', async ({ page }) => {
  const state = await openTalk(page, { list: 'open' })
  await expect(inboxField(page)).toBeVisible()
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(1)
  await page.evaluate(() => (window as unknown as { __acbTomariSettingsClosed: (on: boolean) => void }).__acbTomariSettingsClosed(false))
  await expect(page.locator('[data-tomari-talk]')).toHaveCount(0)
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(0)
  await page.getByRole('textbox', { name: 'ほかの入力欄' }).click()
  await page.keyboard.press(CALL_KEY)
  await expect(strip(page)).toBeHidden()
  await page.evaluate(() => (window as unknown as { __acbTomariSettingsClosed: (on: boolean) => void }).__acbTomariSettingsClosed(true))
  await expect(inboxField(page)).toBeVisible()
  await expect(page.locator('[data-tomari-pinned]')).toHaveCount(1)
  expectNoPageErrors(state)
})
