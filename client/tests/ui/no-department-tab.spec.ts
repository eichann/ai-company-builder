// No department tab (design memo 2026-12-11 §2, §3, order 7; tests/skill-layout-ui.html): only the look changes — no tabs,
// no 「ダウンロードしていない部署があります」 band — and the defaults 所属 decides. Someone who sets nothing sees the same
// destinations and the same contents in やること and 受け箱・連絡 as before, whatever an earlier app saved for the tab and
// whatever the admin's 「どの部署で、やることの一覧を使いますか？」 says (it chose by the tab; no longer read).
import { test, expect, type Locator, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const strip = (page: Page) => page.locator('[data-destination-strip]')
const BASE = { inbox: '1', tasks: '1', meetings: '1' }

/** A list's words once they stop changing (rows and counts arrive in turns). */
async function settled(locator: Locator) {
  let last = await locator.innerText()
  for (let i = 0; i < 20; i++) {
    await locator.page().waitForTimeout(400)
    const now = await locator.innerText()
    if (now === last) return now
    last = now
  }
  return last
}

/** What the member sees: the rail, the やること rows, and the 受け箱 and 連絡 lists. */
async function shown(page: Page) {
  await expect(strip(page).locator('[data-destination="tasks"]')).toBeVisible()
  const rail = await strip(page).locator('[data-destination]').evaluateAll(els => els.map(e => (e as HTMLElement).dataset.destination))
  await strip(page).locator('[data-destination="tasks"]').click()
  const list = page.getByRole('region', { name: 'やることの一覧' })
  await expect(list.getByText('A社 提案書を仕上げる')).toBeVisible()
  const tasks = await settled(list)
  const lists: string[] = []
  for (const id of ['inbox', 'contact']) {
    await strip(page).locator(`[data-destination="${id}"]`).click()
    const screen = page.locator(`[data-left-panel-screen="${id}"]`)
    await expect(screen).toBeVisible()
    lists.push(await settled(screen))
  }
  return { rail, tasks, lists }
}

test('someone who sets nothing: the same rail, やること, 受け箱 and 連絡 whatever was saved for the tab or the admin named', async ({ page }) => {
  // One fixed time, so a row's 「12/12 13:00」 is the same in every opening.
  await page.clock.setFixedTime(new Date('2026-12-12T13:00:00'))
  const state = await openPreview(page, 'skill-layout', BASE)
  const before = await shown(page)
  expect(before.rail).toEqual(expect.arrayContaining(['inbox', 'tasks', 'contact', 'files', 'skills', 'search']))
  for (const variant of <Array<Record<string, string>>>[
    { seed: JSON.stringify({ 'selectedDeptTab:demo': 'd_sales' }) },
    { seed: JSON.stringify({ 'selectedDeptTab:demo': 'd_dev' }) },
    { listdepts: 'none' },
    { listdepts: 'd_dev' },
  ]) {
    await openPreview(page, 'skill-layout', { ...BASE, ...variant })
    const now = await shown(page)
    expect(now.rail, JSON.stringify(variant)).toEqual(before.rail)
    expect(now.tasks, JSON.stringify(variant)).toEqual(before.tasks)
    expect(now.lists, JSON.stringify(variant)).toEqual(before.lists)
  }
  expectNoPageErrors(state)
})

test('only the look changes: no department tabs and no band about departments not downloaded, on any destination', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', BASE)
  for (const id of ['inbox', 'tasks', 'contact', 'files', 'skills', 'search']) {
    await strip(page).locator(`[data-destination="${id}"]`).click()
    await expect(page.getByText('ダウンロードしていない部署があります', { exact: false })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'ダウンロードして同期を開始' })).toHaveCount(0)
  }
  // The tab bar's 「全社」 button is gone; the Skill tab names 全社 only as the group of its Skills.
  await strip(page).locator('[data-destination="files"]').click()
  await expect(page.getByRole('button', { name: '全社', exact: true })).toHaveCount(0)
  expectNoPageErrors(state)
})
