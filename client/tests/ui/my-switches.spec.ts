// 設定 → 自分の設定 (言葉の決まり 5c, src/features/settings/components/MySwitchesSection.tsx) on
// tests/download-folders-ui.html?tab=mine. Guards: the two switches show the member's own state
// and a change goes to the server for that switch only; one the company stops is greyed out,
// says 「会社の設定で止まっています」 and cannot be turned on; the settings open on 自分の設定; a company with
// neither mail nor chat connected shows no 受信を読む switch, only the line on what connecting does;
// 「届いた議事録を AI が自動で読む」 suggests 「社外の人がいる会議だけ」 to a member who never chose, sends the
// choice, says once (per PC) that past per-series 読まない are gone when 「全部」 is picked, and stays
// hidden for a server that does not answer it; 「AI に完了を頼めるようにする」 (the member's alone) starts on, is sent for
// itself, shows off for a server that starts it off, and is not shown for a server that does not answer it; 「気づきを出す」 likewise (off at first, sent for itself,
// says it only shows and changes nothing, absent from an older server).
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

test('the two switches: the member\'s own state, a change sent for that switch only', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine' })
  const read = page.getByRole('switch', { name: '受信を読む' })
  const auto = page.getByRole('switch', { name: 'AI が自動で進める' })
  await expect(read).toHaveAttribute('aria-checked', 'false')
  await expect(auto).toHaveAttribute('aria-checked', 'true')
  await read.click()
  await expect(read).toHaveAttribute('aria-checked', 'true')
  await auto.click()
  await expect(auto).toHaveAttribute('aria-checked', 'false')
  expect(await page.evaluate(() => (window as unknown as { __switchesSet: string[] }).__switchesSet)).toEqual(['readIncoming:true', 'autoRun:false'])
  await expect(page.getByText('会社の設定で止まっています')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a switch the company stops is greyed out with the reason and cannot be turned on', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine', company: 'off' })
  const read = page.getByRole('switch', { name: '受信を読む' })
  await expect(read).toBeDisabled()
  await expect(read).toHaveAttribute('aria-checked', 'false')
  await expect(page.locator('[data-my-switch="readIncoming"]')).toContainText('会社の設定で止まっています')
  await expect(page.getByRole('switch', { name: 'AI が自動で進める' })).toBeEnabled()
  expectNoPageErrors(state)
})

test('受信を読む on without Google\'s permission says so and leads to 「Google で許可」', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine', mail: 'no' })
  await expect(page.locator('[data-needs-google]')).toHaveCount(0)
  await page.getByRole('switch', { name: '受信を読む' }).click()
  await expect(page.locator('[data-needs-google]')).toContainText('Google で許可が要ります')
  await page.getByRole('button', { name: 'Google で許可する' }).click()
  await expect(page.getByRole('button', { name: 'Google' })).toHaveAttribute('aria-current', 'page')
  expectNoPageErrors(state)
})

test('a company with neither mail nor chat connected: no 受信を読む switch, one line on what connecting does; 自動で進める stays', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine', channels: 'none' })
  await expect(page.getByRole('switch', { name: 'AI が自動で進める' })).toBeVisible()
  await expect(page.locator('[data-connect-mail-chat]')).toContainText('Gmail・Slack をつなぐと、返事の追いかけを AI がします')
  await expect(page.getByRole('switch', { name: '受信を読む' })).toHaveCount(0)
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/settings-no-mail-chat.png` })
  // Where one connects stays: the Google and Slack sections are still in the settings.
  await expect(page.getByRole('button', { name: 'Google' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Slack' })).toBeVisible()
  expectNoPageErrors(state)
})

test('「届いた議事録を AI が自動で読む」: suggested to a member who never chose; 「全部」 says once that past per-series 読まない are gone', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine', autoread: 'new' })
  const box = page.locator('[data-auto-read]')
  await expect(box.getByRole('radio', { name: '自動では読まない' })).toBeChecked()
  await expect(box.locator('[data-auto-read-suggestion]')).toContainText('おすすめは「社外の人がいる会議だけ」')
  await box.getByRole('radio', { name: '自分が出た会議全部' }).check()
  const hint = page.getByRole('status').filter({ hasText: '次から自動で読まない' })
  await expect(hint).toContainText('残っていません')
  await expect(box.locator('[data-auto-read-suggestion]')).toHaveCount(0)
  await box.getByRole('radio', { name: /社外の人がいる会議だけ/ }).check()
  await expect(hint).toHaveCount(0)
  await box.getByRole('radio', { name: '自分が出た会議全部' }).check()
  await expect(box.getByRole('radio', { name: '自分が出た会議全部' })).toBeChecked()
  await expect(hint).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { __autoReadSet: string[] }).__autoReadSet)).toEqual(['all', 'outside', 'all'])
  expectNoPageErrors(state)
})

test('a server that does not answer 「届いた議事録を AI が自動で読む」: the setting is not shown', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine' })
  await expect(page.getByRole('switch', { name: 'AI が自動で進める' })).toBeVisible()
  await expect(page.locator('[data-auto-read]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('「AI に完了を頼めるようにする」: on at first, the member\'s own, turned off for itself; what an older server says is what shows', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine' })
  const ask = page.getByRole('switch', { name: 'AI に完了を頼めるようにする' })
  await expect(ask).toHaveAttribute('aria-checked', 'true')
  await expect(ask).toBeEnabled()
  await ask.click()
  await expect(ask).toHaveAttribute('aria-checked', 'false')
  expect(await page.evaluate(() => (window as unknown as { __switchesSet: string[] }).__switchesSet)).toEqual(['aiCompletes:false'])
  expectNoPageErrors(state)
  // A server from before the change still starts everyone off: the switch says so, never the app's own idea of it.
  const startsOff = await openPreview(page, 'download-folders', { tab: 'mine', aiCompletes: 'starts-off' })
  await expect(page.getByRole('switch', { name: 'AI に完了を頼めるようにする' })).toHaveAttribute('aria-checked', 'false')
  expectNoPageErrors(startsOff)
  const older = await openPreview(page, 'download-folders', { tab: 'mine', aiCompletes: 'none' })
  await expect(page.getByRole('switch', { name: '受信を読む' })).toBeVisible()
  await expect(page.getByRole('switch', { name: 'AI に完了を頼めるようにする' })).toHaveCount(0)
  expectNoPageErrors(older)
})

test('「気づきを出す」: off at first, the member\'s own, sent for itself, says it changes nothing; absent from an older server', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine' })
  const insights = page.getByRole('switch', { name: '気づきを出す' })
  const row = page.locator('[data-my-switch="insights"]')
  await expect(insights).toHaveAttribute('aria-checked', 'false')
  await expect(row).toContainText('何かを変えることはありません')
  await expect(row).toContainText('初めは1日2回まで')
  await insights.click()
  await expect(insights).toHaveAttribute('aria-checked', 'true')
  await insights.click()
  await expect(insights).toHaveAttribute('aria-checked', 'false')
  expect(await page.evaluate(() => (window as unknown as { __switchesSet: string[] }).__switchesSet)).toEqual(['insights:true', 'insights:false'])
  expectNoPageErrors(state)
  const older = await openPreview(page, 'download-folders', { tab: 'mine', insights: 'none' })
  await expect(page.getByRole('switch', { name: 'AI が自動で進める' })).toBeVisible()
  await expect(page.getByRole('switch', { name: '気づきを出す' })).toHaveCount(0)
  expectNoPageErrors(older)
})

test('「気づきを出す」 on: each kind, its threshold and the day limits are tuned on this PC; a number out of bounds is kept nowhere', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'mine' })
  const tuning = page.locator('[data-insight-tuning]')
  await expect(tuning).toHaveCount(0)
  await page.getByRole('switch', { name: '気づきを出す' }).click()
  await expect(tuning).toBeVisible()
  const saved = () => page.evaluate(() => (window as unknown as { __insightTuningSaved?: unknown[] }).__insightTuningSaved ?? [])

  await tuning.getByRole('switch', { name: '頼んだことが引き受けられていない' }).click()
  await expect(tuning.getByRole('switch', { name: '頼んだことが引き受けられていない' })).toHaveAttribute('aria-checked', 'false')
  // Within its bounds, then outside them (1–10 business days): refused, nothing more kept, the kept value shown again.
  const days = tuning.getByRole('spinbutton', { name: '返事が来ていない：何営業日たったら出すか' })
  await days.fill('3')
  await days.press('Enter')
  await expect.poll(async () => (await saved()).length).toBe(2)
  await days.fill('11')
  await days.press('Enter')
  await expect(tuning.getByRole('alert')).toContainText('その値は選べません')
  await expect(days).toHaveValue('3')
  const desktop = tuning.getByRole('spinbutton', { name: 'Mac の通知の1日の数' })
  await desktop.fill('0')
  await desktop.press('Enter')
  await expect.poll(async () => (await saved()).length).toBe(3)
  const last = (await saved()).at(-1) as { kinds: Record<string, { on: boolean; threshold: number }>; desktopPerDay: number; freshPerDay: number }
  expect(last.kinds.asked_not_accepted.on).toBe(false)
  expect(last.kinds.reply_overdue.threshold).toBe(3)
  expect(last.desktopPerDay).toBe(0)
  expect(last.freshPerDay).toBe(9)
  expectNoPageErrors(state)
})
