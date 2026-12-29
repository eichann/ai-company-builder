// The rail and 「画面に出す物」 on the main screen (design 「左レールと記録のオンオフ」 2026-12-11 §2, §4; tests/skill-layout-ui.html):
// the rail in four groups with a line between; a member who chose nothing and an older server see every destination as
// before; やること off brings the new 受け箱 (whatever this PC's switch) with 頼まれごと and their 期限, and leaves やること out
// only once 決めること takes them; 会議 画面に出さずに読む leaves 会議の記録 out.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const strip = (page: Page) => page.locator('[data-destination-strip]')
const place = (page: Page, id: string) => strip(page).locator(`[data-destination="${id}"]`)
const order = (page: Page) => strip(page).locator('[data-destination]').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.destination))
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __acbLayout: { calls: Array<{ name: string; args: unknown[] }> } }).__acbLayout.calls)
const BASE = { inbox: '1', tasks: '1', meetings: '1' }

test('the rail: とまり・受け箱 | records | ファイル・Skill・探す, a thin line where the group changes', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { ...BASE, records: 'default' })
  await expect(place(page, 'tasks')).toBeVisible()
  const ids = await order(page)
  expect(ids.slice(-3)).toEqual(['files', 'skills', 'search'])
  expect(ids.indexOf('inbox')).toBeLessThan(ids.indexOf('tasks'))
  expect(ids.indexOf('tasks')).toBeLessThan(ids.indexOf('contact'))
  expect(ids.indexOf('contact')).toBeLessThan(ids.indexOf('meetings'))
  // One line between each two groups shown (no plugin here: three groups, two lines).
  await expect(strip(page).locator('[data-destination-gap]')).toHaveCount(2)
  expectNoPageErrors(state)
})

for (const [who, records] of [['a member who never chose', 'default'], ['an older server', 'old'], ['an app with no such API', '']] as const) {
  test(`${who}: every destination as before, 決めること asked as it always was`, async ({ page }) => {
    const state = await openPreview(page, 'skill-layout', { ...BASE, decide: '1', ...(records ? { records } : {}) })
    for (const id of ['inbox', 'tasks', 'contact', 'meetings', 'files', 'skills', 'search']) await expect(place(page, id)).toBeVisible()
    await expect.poll(async () => (await calls(page)).filter(c => c.name === 'watchDecide' && c.args[0])).toEqual([{ name: 'watchDecide', args: ['demo'] }])
    expectNoPageErrors(state)
  })
}

test('やること off: the new 受け箱 even when this PC chose 使わない, 頼まれごと with their 期限, and no やること on the rail', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { ...BASE, decide: '1', decideswitch: 'off', records: 'tasks:off' })
  await expect(place(page, 'tasks')).toHaveCount(0)
  await place(page, 'inbox').click()
  const row = page.locator('[data-decide-row="record:task-handed01"]')
  await expect(row).toBeVisible()
  await expect(row).toContainText('頼まれています')
  await expect(row.locator('[data-decide-due]')).toHaveText('12/15 17:00まで')
  expect((await calls(page)).filter(c => c.name === 'watchDecide' && c.args[0])).toContainEqual({ name: 'watchDecide', args: ['demo', true] })
  for (const id of ['contact', 'meetings', 'files']) await expect(place(page, id)).toBeVisible()
  // ⑦ (back to the member) never names the やること they turned off.
  const cameBack = page.locator('[data-decide-row^="record:task-"]').filter({ hasText: '案ができました' })
  await expect(cameBack).toBeVisible()
  await expect(cameBack.locator('[data-decide-tasks-tag]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('やること on with the new 受け箱: ⑦ keeps its 「やること」 tag', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { ...BASE, decide: '1', records: 'default' })
  await place(page, 'inbox').click()
  await expect(page.locator('[data-decide-row^="record:task-"]').filter({ hasText: '案ができました' }).locator('[data-decide-tasks-tag]')).toHaveText('やること')
  expectNoPageErrors(state)
})

test('やること off on a server whose 決めること does not take 頼まれごと: やること stays, nothing asked of the member is missed', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { ...BASE, decide: 'nohanded', records: 'tasks:off' })
  await expect(page.locator('[data-inbox-place="decide"]')).toHaveCount(0)
  await place(page, 'inbox').click()
  await expect(page.locator('[data-inbox-place="decide"]')).toBeVisible()
  await expect(place(page, 'tasks')).toBeVisible()
  expectNoPageErrors(state)
})

test('会議 画面に出さずに読む: no 会議の記録 on the rail; the other records stay', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { ...BASE, records: 'meetings:hidden' })
  await expect(place(page, 'tasks')).toBeVisible()
  await expect(place(page, 'meetings')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('notices are the server\'s to leave out: a notice it sends is shown whatever the member turned off', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { ...BASE, decide: '1', records: 'tasks:off,replyRequests:off,meetings:off' })
  await place(page, 'inbox').click()
  await page.locator('[data-decide-tab="notices"]').click()
  await expect(page.getByText('佐藤さんが「見積書の確認」を完了にしました')).toBeVisible()
  expectNoPageErrors(state)
})

// Review of #1185–#1194: the inbox was told the remembered place (やること, now without a tab) instead of the one on
// screen, so 受け箱 opened in its stead with an empty list.
test('a remembered やること turned off opens 受け箱 with its list, never an empty column', async ({ page }) => {
  const editor = JSON.stringify({ openFiles: [], activeFilePath: null, leftTab: 'tasks' })
  const state = await openPreview(page, 'skill-layout', { ...BASE, decide: '1', records: 'tasks:off', seed: JSON.stringify({ 'editor:demo': editor }) })
  await expect(place(page, 'tasks')).toHaveCount(0)
  await page.locator('[data-decide-tab="notices"]').click()
  await expect(page.getByText('佐藤さんが「見積書の確認」を完了にしました')).toBeVisible()
  expectNoPageErrors(state)
})

test('来た連絡 and 返事のお願い both off: no 連絡 on the rail; one of them on keeps it', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { ...BASE, records: 'messages:off,replyRequests:off' })
  await expect(place(page, 'inbox')).toBeVisible()
  await expect(place(page, 'contact')).toHaveCount(0)
  await openPreview(page, 'skill-layout', { ...BASE, records: 'messages:off' })
  await expect(place(page, 'contact')).toBeVisible()
  expectNoPageErrors(state)
})
