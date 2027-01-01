// 任せた催促 on the screens (tests/reminders-ui.html): entrusted with the request's own one press, exactly as shown, to
// whoever's turn it is through every step of the approval; and stopped or gone on with from its panel.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const open = (page: Page, q: Record<string, string> = {}) => openPreview(page, 'reminders', process.env.THEME ? { ...q, theme: process.env.THEME } : q)
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)
/** The texts, the times and when it stops: filled in, one press away. */
const look = (page: Page) => page.getByText('ほかの文・時間・止まるときを見る').click()
const people = (page: Page) => page.locator('[data-reminder-people]')
/** What was opened pushes the button below the edge: the member scrolls to it (it takes a press only once it is on screen). */
const toApply = (page: Page) => apply(page).scrollIntoViewIfNeeded()
const apply = (page: Page) => page.getByRole('button', { name: '申請する' })

test('one press sends the request and entrusts what the row shows; the card then says when the next one goes', async ({ page }) => {
  const state = await open(page)
  const box = page.getByRole('checkbox', { name: '承認が止まったら、あなたの名前で Slack から催促する' })
  await expect(box).toBeChecked()
  // In whose name and to whom before anything is opened; the rest is there to look at.
  await expect(people(page)).toHaveText('柏木さん → 森下さん・野々村さん → 高梨さん')
  await expect(page.getByText('1人に1日1通、2通まで', { exact: true })).toBeVisible()
  await expect(page.locator('[data-reminder-text="1"]')).toContainText('の承認をお願いできますでしょうか。')
  await expect(page.locator('[data-reminder-text="1"]')).toBeVisible()
  await expect(page.locator('[data-reminder-text="2"]')).toBeHidden()
  await look(page)
  await expect(page.locator('[data-reminder-ask]')).toContainText('番になって半日後から、1人に1日1通、2通まで（12/16（水）〜12/21（月））')
  await expect(page.getByText('この PC で様子を確かめられた時だけ送ります。PC を閉じている間は送りません。')).toBeVisible()
  await expect(page.locator('[data-reminder-text="1"]')).toContainText('の承認をお願いできますでしょうか。')
  await toApply(page)
  await apply(page).click()
  await expect.poll(() => calls(page)).toEqual([expect.stringMatching(/^press 7 h/)])
  await expect(page.locator('[data-reminder="on"]')).toContainText('次の催促は 12/16（水）10:00〜12:00、そのとき番の人へ')
  expectNoPageErrors(state)
})

test('everyone it goes to is filled in and in sight; the site\'s names and everyone\'s text are one press away', async ({ page }) => {
  await open(page, { text: 'name' })
  await expect(people(page)).toHaveText('柏木さん → 森下さん・野々村さん → 高梨さん')
  await look(page)
  await expect(page.getByRole('list', { name: '承認する順' }).getByRole('listitem')).toHaveText(['1次承認：柏木さん', '2次承認：森下さん・野々村さん', '最終承認：高梨さん'])
  await expect(page.getByLabel('最終承認・高梨 圭さん')).toHaveValue('u3')
  await page.getByText('ほかの人へ届く文も見る').click()
  await expect(page.locator('[data-reminder-letters]')).toContainText('最終承認・高梨さんへ')
  await expect(page.locator('[data-reminder-letters]')).toContainText('高梨さん、お疲れさまです。')
})

test('a wrong colleague is put right where they stand, and the texts follow', async ({ page }) => {
  await open(page, { text: 'name' })
  await look(page)
  await page.getByLabel('最終承認・高梨 圭さん').selectOption({ label: '小田さん' })
  await expect(page.getByRole('list', { name: '承認する順' })).toContainText('最終承認：小田さん')
  await page.getByText('ほかの人へ届く文も見る').click()
  await expect(page.locator('[data-reminder-letters]')).toContainText('小田さん、お疲れさまです。')
})

test('one who is no colleague ACB knows is asked in sight, gets none until picked, and never holds the request', async ({ page }) => {
  await open(page, { stranger: '1' })
  await expect(people(page)).toContainText('高梨 圭さん（催促しません）')
  await expect(page.getByLabel('最終承認・高梨 圭さん')).toBeVisible()
  await apply(page).click()
  await expect.poll(() => calls(page)).toEqual([expect.stringMatching(/^press 7 h/)])
})

test('of many steps only those with someone to remind stand in the list; the others are one quiet line', async ({ page }) => {
  await open(page, { many: '1' })
  await look(page)
  await expect(page.getByRole('list', { name: '承認する順' }).getByRole('listitem')).toHaveCount(3)
  await expect(page.getByText('催促しません：所属長・本部長・役員（人がいません）、法務・経理（確認だけ）')).toBeVisible()
})

test('one person approves: named, with no steps', async ({ page }) => {
  await open(page, { one: '1' })
  await expect(page.getByRole('checkbox', { name: '承認が止まったら、あなたの名前で Slack から催促する' })).toBeChecked()
  await expect(people(page)).toHaveText('柏木さん')
  await look(page)
  await expect(page.getByRole('list', { name: '承認する順' })).toHaveCount(0)
  await expect(page.getByText('番の人')).toHaveCount(0)
})

test('the box off: the request goes alone; off the last time, it comes off', async ({ page }) => {
  await open(page, { off: '1' })
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await apply(page).click()
  await expect.poll(() => calls(page)).toEqual(['press 7 none'])
})

test('whom it goes to could not be checked on the site: said beside the box while it is off too, and the people stand there once it is ticked', async ({ page }) => {
  await open(page, { off: '1', unseen: '1' })
  const line = page.getByText('だれを通るかを、サイトの画面で確かめられませんでした。')
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await expect(line).toBeVisible()
  await expect(people(page)).toBeHidden()
  await page.getByRole('checkbox').check()
  await expect(line).toBeVisible()
  await expect(people(page)).toBeVisible()
})

test('a corrected text is entrusted as the server fixed it anew, never the one before', async ({ page }) => {
  await open(page)
  await look(page)
  const before = (await page.locator('[data-reminder-text="1"]').textContent())!
  await page.getByRole('button', { name: '1通目の文を直す' }).click()
  const field = page.getByRole('textbox', { name: '1通目の文' })
  await field.fill('{相手}さん、短い文です。')
  await field.press('ControlOrMeta+Enter')
  await expect(page.locator('[data-reminder-text="1"]')).toContainText('柏木さん、短い文です。')
  expect(before).not.toContain('短い文です。')
  await toApply(page)
  await apply(page).click()
  await expect.poll(async () => (await calls(page)).length).toBe(2)
  const [revise, press] = await calls(page)
  expect(press.split(' ')[2]).not.toBe(revise.split(' ')[1])
})

test('while a text stands open or was refused, the request waits and says why; nothing is sent', async ({ page }) => {
  await open(page, { refuse: '1' })
  await look(page)
  await page.getByRole('button', { name: '1通目の文を直す' }).click()
  await page.getByRole('textbox', { name: '1通目の文' }).fill('直した文')
  await toApply(page)
  await apply(page).click()
  await expect(page.getByText('文が長すぎます。短くしてください。')).toBeVisible()
  await page.waitForTimeout(1500) // the button has stood long enough: only the open text holds it
  await apply(page).click()
  await expect(page.getByText('催促の文か時間を直している途中です。')).toBeVisible()
  expect((await calls(page)).filter(c => c.startsWith('press'))).toEqual([])
})

test('a time and the wait are changed where they stand; an unsaved time holds the press', async ({ page }) => {
  await open(page)
  await look(page)
  const row = page.getByRole('group', { name: '12/16（水）10:00〜12:00' })
  await row.getByLabel('始まり').fill('11:00')
  await expect(row).toHaveAttribute('data-editing', '')
  await row.getByLabel('始まり').blur()
  await expect(page.getByRole('group', { name: '12/16（水）11:00〜12:00' })).toBeVisible()
  await page.getByRole('button', { name: '12/21（月）10:00〜12:00を外す' }).click()
  await page.getByLabel('番になってから最初の1通まで').selectOption({ label: '1日後' })
  await expect(page.getByText('番になって1日後から、1人に1日1通、2通まで（12/16（水）〜12/18（金））')).toBeVisible()
  await open(page, { refuse: '1' })
  await look(page)
  await row.getByLabel('始まり').fill('11:30')
  // The button counts a press only once it has stood on screen, and the opened rows push it below the edge.
  await apply(page).scrollIntoViewIfNeeded()
  await page.waitForTimeout(1500)
  await apply(page).click()
  await page.waitForTimeout(1500)
  await apply(page).click()
  await expect(page.getByText('催促の文か時間を直している途中です。')).toBeVisible()
  expect((await calls(page)).filter(c => c.startsWith('press'))).toEqual([])
})

test('two in a step the site does not name: the member says who gets it before anything is sent', async ({ page }) => {
  await open(page, { ask: '1' })
  await page.waitForTimeout(1500)
  await apply(page).click()
  await expect(page.getByText('催促をだれへ送るかを選んでから')).toBeVisible()
  expect(await calls(page)).toEqual([])
  await page.getByLabel('2次承認は何人かいます。催促は').selectOption({ label: '1人の承認でよい：野々村さんへ' })
  await expect(people(page)).toHaveText('柏木さん → 野々村さん → 高梨さん')
  await apply(page).click()
  await expect.poll(async () => (await calls(page)).at(-1)).toMatch(/^press 7 h/)
})

test('asked for and not to be had: one line says so before the press, and the request goes', async ({ page }) => {
  await open(page, { none: '1' })
  await expect(page.locator('[data-reminder-none]')).toHaveText('催促は準備できませんでした。申請だけを送ります。')
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await toApply(page)
  await page.waitForTimeout(1500)
  await apply(page).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 true'])
})

test('the site names the steps alone: it says a change of approver is not noticed', async ({ page }) => {
  await open(page, { names: '1' })
  await expect(page.getByText('サイトに人の名前が出ないので、承認者が替わっても、ACB には分かりません。')).toBeVisible()
  await look(page)
  await expect(page.getByText('催促しません：社長承認（人がいません）')).toBeVisible()
})

test('not allowed yet: the row asks once and turns into the box; the request can go without it', async ({ page }) => {
  await open(page, { permit: 'hear' })
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await page.getByRole('button', { name: 'Slack で許可する' }).click()
  await expect(page.getByRole('checkbox')).toBeChecked()
  expect(await calls(page)).toEqual(['permit hear'])
  await open(page, { permit: 'send' })
  await apply(page).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 true'])
  await expect(page.getByText('申請は済みました。催促はまだ任せられていません。')).toBeVisible()
})

test('what ACB takes in is said whole where it is allowed and where it is entrusted: who wrote, during the 催促, no mail', async ({ page }) => {
  const words = '催促している相手から Slack の DM が来たことだけを、ACB が受け取ります。中身は読みません。催促が終われば受け取りません。メールは対象外です。'
  await open(page, { permit: 'hear' })
  await expect(page.locator('[data-reminder-permit]')).toContainText(words)
  await open(page)
  await look(page)
  await expect(page.getByText(words)).toBeVisible()
})

test('what the server warns of stands in sight before the press; what was not sent stands on the record', async ({ page }) => {
  await open(page, { few: '1' })
  await expect(page.getByText('この回数だと、2次承認より後の人には届かないかもしれません。')).toBeVisible()
  await open(page, { at: 'record', used: '1' })
  await expect(page.getByText('これ以上は送りません。')).toBeVisible()
  await expect(page.getByText('高梨さんには、まだ1通も送っていません。')).toBeVisible()
})

test('kept back while the request went: one press entrusts them after', async ({ page }) => {
  await open(page, { unsent: '1' })
  await apply(page).click()
  await page.getByRole('button', { name: '催促も任せる' }).click()
  await expect.poll(async () => (await calls(page)).at(-1)).toMatch(/^entrust h/)
  await expect(page.locator('[data-reminder="on"]')).toBeVisible()
})

test('an older server says nothing of it: the card is as it was', async ({ page }) => {
  await open(page, { old: '1' })
  await expect(apply(page)).toBeVisible()
  await expect(page.getByText('催促')).toHaveCount(0)
  await apply(page).click()
  await expect.poll(() => calls(page)).toEqual(['pressBrowserWrite 7 true'])
})

test('a time nobody got one is not said outside once a later 催促 went; it stays in what went', async ({ page }) => {
  await open(page, { at: 'record', resumed: '1' })
  const panel = page.locator('[data-reminder]')
  await expect(panel).toBeVisible()
  await expect(panel.locator('[data-reminder-quiet]')).toHaveCount(0)
  await panel.getByText('承認する順・送った分・これからの文を見る').click()
  await expect(panel).toContainText('送っていません（PC で様子を確かめられなかったため）')
})

test('the record says whose turn it is, when the next goes and what went; ［催促を止める］ stops it', async ({ page }) => {
  await open(page, { at: 'record' })
  const panel = page.locator('[data-reminder]')
  await expect(panel).toContainText('2次承認・森下さん・野々村さんの承認を待っています')
  await expect(panel).toContainText('次の催促は 12/18（金）10:00〜12:00、そのとき番の人へ')
  await expect(panel).toContainText('柏木さんから連絡が来たので、その後の催促は送りません。')
  // One that did not go is said before anything is opened.
  await expect(panel.locator('[data-reminder-quiet]')).toContainText('送っていません（PC で様子を確かめられなかったため）')
  await expect(panel.getByRole('note')).toHaveCount(0)
  await expect(panel.getByRole('button', { name: '催促を止める' })).toBeVisible()
  await panel.getByText('承認する順・送った分・これからの文を見る').click()
  await expect(panel).toContainText('最後に確かめたのは 12/17（木）14:05')
  await expect(panel.locator('[aria-current="step"]')).toContainText('2次承認')
  await expect(panel).toContainText('送っていません（PC で様子を確かめられなかったため）')
  await panel.getByRole('button', { name: '催促を止める' }).click()
  await expect(page.locator('[data-reminder="ended"]')).toBeVisible()
  expect(await calls(page)).toEqual(['stop r1'])
})

test('stopped: why, what is left, and ［続ける］ entrusts exactly that', async ({ page }) => {
  await open(page, { at: 'record', ended: '1' })
  await expect(page.locator('[data-reminder="ended"]')).toContainText('期限が変わったので、催促を止めました。')
  await page.getByRole('button', { name: '続ける', exact: true }).click()
  await expect.poll(() => calls(page)).toEqual([expect.stringMatching(/^entrust h\d+$/)])
  await expect(page.locator('[data-reminder="on"]')).toBeVisible()
})

test('in a consultation the card shows how it stands now, and one press on it stops it', async ({ page }) => {
  const state = await open(page, { at: 'chat' })
  const card = page.locator('[data-reminder-card]')
  await expect(card).toContainText('柏木さんの承認を待っています')
  // Which of them it is: the conversation around it may speak of several.
  await expect(card.locator('[data-reminder-about]')).toHaveText('研修の契約')
  expect(await calls(page)).toEqual([])
  if (process.env.SCREENSHOTS) await card.screenshot({ path: `${process.env.SCREENSHOTS}/rot-chat-card.png` })
  await card.getByRole('button', { name: '催促を止める' }).click()
  await expect(card).toContainText('催促は止まっています')
  expect(await calls(page)).toEqual(['{"do":"stop","id":"r1"}'])
  expectNoPageErrors(state)
})

test('one not to be seen any more says so, and offers nothing', async ({ page }) => {
  await open(page, { at: 'chat', gone: '1' })
  await expect(page.locator('[data-reminder-card]')).toHaveText('催促の様子は、いまは見られません。')
})

test('a chase card names what it will be called, and a press that did not count still says why once the content changed', async ({ page }) => {
  const state = await open(page, { at: 'chase' })
  await expect(page.getByText('任せると「研修の契約」という名前のやることができ、お知らせもこの名前で届きます。')).toBeVisible()
  const press = page.getByRole('button', { name: 'この読み方で任せる' })
  await press.scrollIntoViewIfNeeded()
  await expect(press).not.toHaveAttribute('aria-disabled', 'true')
  await press.click()
  await expect.poll(() => calls(page)).toEqual(['entrust'])
  await expect(page.getByRole('status').filter({ hasText: 'まだ任せていません' })).toBeVisible()
  expectNoPageErrors(state)
})
