// 「会議の記録」 (UX stage 5 S3, minutes.md "The meeting records destination"): in the destination frame the strip
// shows it after やること / 確かめること; its list holds the member's recent meetings newest first, a row opens the
// meeting in a tab in the middle, ［表で見る］ opens 「記録の一覧」 of meetings. Not there while 会議と議事録 is off,
// and the classic frame's tabs stay as they were. Main screen: tests/skill-layout-ui.html?frame=…&meetings=1.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const strip = (page: Page) => page.locator('[data-destination-strip]')
const destination = (page: Page) => strip(page).getByRole('button', { name: /^会議の記録/ })
const calls = (page: Page, name: string) =>
  page.evaluate(n => (window as unknown as { __acbLayout: { calls: Array<{ name: string; args: unknown[] }> } }).__acbLayout.calls.filter(c => c.name === n).map(c => c.args), name)

test('the destination lists the recent meetings newest first; a row opens its tab, ［表で見る］ the meetings table', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', meetings: '1' })
  await expect(destination(page)).toBeVisible()
  // Placed by the frame: after やること / 確かめること (here neither shows), before 探す.
  const names = await strip(page).getByRole('button').allInnerTexts()
  const at = (re: RegExp) => names.findIndex(n => re.test(n))
  expect(at(/会議の記録/)).toBeGreaterThan(at(/ファイル/))
  expect(at(/会議の記録/)).toBeLessThan(at(/探す/))

  await destination(page).click()
  const list = page.getByRole('region', { name: '会議の記録' })
  await expect(list.locator('[data-meeting-record]')).toHaveCount(3)
  expect(await list.locator('[data-meeting-record]').evaluateAll(rows => rows.map(r => r.getAttribute('data-meeting-record'))))
    .toEqual(['meeting-0000a2', 'meeting-0000a1', 'meeting-0000a3'])
  await expect(list.locator('[data-meeting-record="meeting-0000a1"]')).toContainText('読み終わりました')

  await list.getByRole('button', { name: /A社 定例/ }).click()
  await expect(page.getByTestId('record-tab')).toBeVisible()
  await expect(list.locator('[data-meeting-record="meeting-0000a2"]')).toHaveAttribute('aria-current', 'true')

  await list.getByRole('button', { name: '表で見る' }).click()
  await expect(page.getByRole('tablist', { name: '開いているもの' }).getByText('記録の一覧')).toBeVisible()
  await expect.poll(() => calls(page, 'getRecordsTablePage')).toContainEqual(['meeting'])
  expectNoPageErrors(state)
})

test('no recent meetings: the list says so in plain words, ［表で見る］ still there', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', meetings: 'none' })
  await destination(page).click()
  const list = page.getByRole('region', { name: '会議の記録' })
  await expect(list).toContainText('この3日間に、あなたが出た会議の記録はまだありません。')
  await expect(list.getByRole('button', { name: '表で見る' })).toBeVisible()
  expectNoPageErrors(state)
})

test('a server without meetings for this app (an older one, records off): no 「会議の記録」', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations' })
  await expect(strip(page).getByRole('button', { name: /^ファイル/ })).toBeVisible()
  await expect(destination(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('records turned off after the meetings were read: 「会議の記録」 goes, though the arrivals keep their last answer', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', meetings: '1', records: 'off' })
  await destination(page).click()
  await expect(page.getByRole('region', { name: '会議の記録' }).locator('[data-meeting-record]')).toHaveCount(3)
  await page.evaluate(() => (window as unknown as { __acbLayout: { turnRecordsOff(): void } }).__acbLayout.turnRecordsOff())
  await expect(destination(page)).toHaveCount(0)
  await expect(page.locator('[data-meeting-record]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('会議と議事録 turned off in 「使う機能」: no 「会議の記録」', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', meetings: '1', features: 'meetingsoff' })
  await expect(strip(page).getByRole('button', { name: /^ファイル/ })).toBeVisible()
  await expect(destination(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the classic frame keeps its tabs: no 「会議の記録」 there', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'classic', meetings: '1' })
  await expect(page.getByRole('button', { name: /^ファイル$/ }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /^会議の記録/ })).toHaveCount(0)
  expectNoPageErrors(state)
})
