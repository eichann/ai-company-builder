// 任せた催促 on the screens (tests/reminders-ui.html): entrusted with the request's own one press, exactly as shown, to
// whoever's turn it is through every step of the approval; and stopped or gone on with from its panel.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const open = (page: Page, q: Record<string, string> = {}) => openPreview(page, 'reminders', process.env.THEME ? { ...q, theme: process.env.THEME } : q)
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)
const apply = (page: Page) => page.getByRole('button', { name: '申請する' })

test('one press sends the request and entrusts what the row shows; the card then says when the next one goes', async ({ page }) => {
  const state = await open(page)
  const box = page.getByRole('checkbox', { name: '承認されるまで、番の人へ Slack で催促する' })
  await expect(box).toBeChecked()
  await expect(page.locator('[data-reminder-ask]')).toContainText('12/16（水）9:00〜11:00・16:00〜18:00、12/17（木）9:00〜11:00')
  await expect(page.locator('[data-reminder-text="1"]')).toContainText('柏木さん、契約の申請の件です。')
  await apply(page).click()
  await expect.poll(() => calls(page)).toEqual([expect.stringMatching(/^press 7 h/)])
  await expect(page.locator('[data-reminder="on"]')).toContainText('次の催促は 12/16（水）9:00〜11:00、そのとき番の人へ')
  expectNoPageErrors(state)
})

test('every step, with the name on the site and who that is, and everyone\'s text are one press away', async ({ page }) => {
  await open(page)
  await page.getByText('承認する人と、文と時間を見る').click()
  await expect(page.getByRole('list', { name: '承認する順' }).getByRole('listitem')).toHaveText(['1次承認：柏木 透 → 柏木さん', '2次承認：森下 葵 → 森下さん・野々村 直 → 野々村さん', '最終承認：高梨 圭 → 高梨さん'])
  await page.getByText('ほかの人へ届く文も見る').click()
  await expect(page.locator('[data-reminder-letters]')).toContainText('最終承認・高梨さんへ')
  await expect(page.locator('[data-reminder-letters]')).toContainText('高梨さん、契約の申請の件です。')
})

test('one person approves: named, with no steps', async ({ page }) => {
  await open(page, { one: '1' })
  await expect(page.getByRole('checkbox', { name: '承認されるまで、柏木さんへ Slack で催促する' })).toBeChecked()
  await page.getByText('文と時間を見る').click()
  await expect(page.getByRole('list', { name: '承認する順' })).toHaveCount(0)
  await expect(page.getByText('番の人')).toHaveCount(0)
})

test('the box off: the request goes alone; off the last time, it comes off', async ({ page }) => {
  await open(page, { off: '1' })
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await apply(page).click()
  await expect.poll(() => calls(page)).toEqual(['press 7 none'])
})

test('a corrected text is entrusted as the server fixed it anew, never the one before', async ({ page }) => {
  await open(page)
  const before = (await page.locator('[data-reminder-text="1"]').textContent())!
  await page.getByRole('button', { name: '1通目の文を直す' }).click()
  const field = page.getByRole('textbox', { name: '1通目の文' })
  await field.fill('{相手}さん、短い文です。')
  await field.press('ControlOrMeta+Enter')
  await expect(page.locator('[data-reminder-text="1"]')).toContainText('柏木さん、短い文です。')
  expect(before).not.toContain('短い文です。')
  await apply(page).click()
  await expect.poll(async () => (await calls(page)).length).toBe(2)
  const [revise, press] = await calls(page)
  expect(press.split(' ')[2]).not.toBe(revise.split(' ')[1])
})

test('while a text stands open or was refused, the request waits and says why; nothing is sent', async ({ page }) => {
  await open(page, { refuse: '1' })
  await page.getByRole('button', { name: '1通目の文を直す' }).click()
  await page.getByRole('textbox', { name: '1通目の文' }).fill('直した文')
  await apply(page).click()
  await expect(page.getByText('文が長すぎます。短くしてください。')).toBeVisible()
  await page.waitForTimeout(1500) // the button has stood long enough: only the open text holds it
  await apply(page).click()
  await expect(page.getByText('催促の文を直している途中です。')).toBeVisible()
  expect((await calls(page)).filter(c => c.startsWith('press'))).toEqual([])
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
  const words = '催促を任せている間だけ、催促する相手から Slack の DM が来たことを ACB が受け取ります。分かるのは、だれから来たかだけで、中身は読みません。催促が終わったら受け取りません。メールは対象外です。'
  await open(page, { permit: 'hear' })
  await expect(page.locator('[data-reminder-permit]')).toContainText(words)
  await open(page)
  await expect(page.locator('[data-reminder-ask]')).toContainText(words)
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

test('the record says whose turn it is, when the next goes and what went; ［催促を止める］ stops it', async ({ page }) => {
  await open(page, { at: 'record' })
  const panel = page.locator('[data-reminder]')
  await expect(panel).toContainText('2次承認・森下さん・野々村さんの承認を待っています')
  await expect(panel).toContainText('次の催促は 12/17（木）9:00〜11:00、そのとき番の人へ')
  await expect(panel).toContainText('柏木さんから連絡が来たので、その後の催促は送りません。')
  await expect(panel.locator('[aria-current="step"]')).toContainText('2次承認')
  await expect(panel).toContainText('送っていません（PC で様子を見に行けなかったため）')
  await panel.getByRole('button', { name: '催促を止める' }).click()
  await expect(page.locator('[data-reminder="ended"]')).toBeVisible()
  expect(await calls(page)).toEqual(['stop r1'])
})

test('stopped: why, what is left, and ［続ける］ entrusts exactly that', async ({ page }) => {
  await open(page, { at: 'record', ended: '1' })
  await expect(page.locator('[data-reminder="ended"]')).toContainText('期限が変わったので、催促を止めました。')
  await page.getByRole('button', { name: '続ける', exact: true }).click()
  await expect.poll(() => calls(page)).toEqual([expect.stringMatching(/^entrust h\d+-1$/)])
  await expect(page.locator('[data-reminder="on"]')).toBeVisible()
})
