// The middle's tabs keep the selected tab in view when they overflow a narrow pane (UX decision 21・22
// item 11; files-and-editor.md "Arranging the tabs"): selecting, opening and the pane made narrower.
// One tab bar draws both frames, so the same checks run in each: tests/skill-layout-ui.html?frame=….
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const ROOT = '/Users/demo/会社'
const FIRST = `${ROOT}/総務/備品.md`
const LAST = `${ROOT}/README.md`
// Every file of the preview's disk: more tabs than a narrow middle holds.
const OPEN = [
  FIRST, `${ROOT}/総務/規程/就業規則.md`, `${ROOT}/営業部/営業の進め方.md`, `${ROOT}/営業部/売上表.md`,
  `${ROOT}/営業部/提案書/A社_提案.md`, `${ROOT}/営業部/提案書/B社_提案.md`, LAST,
]
const seed = (active: string) => JSON.stringify({ 'editor:demo': JSON.stringify({ openFiles: OPEN, activeFilePath: active, leftTab: 'files' }) })

const strip = (page: Page) => page.getByRole('tablist', { name: '開いているもの' })
const tabOf = (page: Page, path: string) => strip(page).getByRole('tab').filter({ has: page.getByTitle(path, { exact: true }) })
const place = (page: Page, name: RegExp) => page.getByRole('button', { name }).first()

/** How far the tab sticks out of the strip's shown part (0 = wholly in view). */
const outOfView = (page: Page, path: string) => tabOf(page, path).evaluate(tab => {
  const s = tab.closest('[role="tablist"]')!.getBoundingClientRect()
  const t = tab.getBoundingClientRect()
  return Math.max(0, s.left - t.left) + Math.max(0, t.right - s.right)
})
const expectInView = async (page: Page, path: string) => {
  await expect(tabOf(page, path)).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => outOfView(page, path), { message: `${path} is wholly in view` }).toBeLessThanOrEqual(1)
}
const tabOrder = (page: Page) => strip(page).getByRole('tab').evaluateAll(tabs => tabs.map(t => t.querySelector('[title^="/"]')?.getAttribute('title')))

for (const frame of ['classic', 'destinations'] as const) {
  test.describe(`${frame} frame`, () => {
    test('the selected tab scrolls into view on selecting, on opening and when the pane gets narrower', async ({ page }) => {
      const state = await openPreview(page, 'skill-layout', { frame, seed: seed(FIRST) })
      await expect(tabOf(page, FIRST)).toHaveCount(1)
      // The tabs overflow, and the last one starts out of view.
      expect(await strip(page).evaluate(s => s.scrollWidth > s.clientWidth + 100)).toBe(true)
      expect(await outOfView(page, LAST)).toBeGreaterThan(0)

      await place(page, /^ファイル$/).click()
      await page.getByRole('button', { name: 'README.md' }).click()
      await expectInView(page, LAST)

      await page.getByRole('button', { name: '総務', exact: true }).click()
      await page.getByRole('button', { name: '備品.md' }).click()
      await expectInView(page, FIRST)
      await expect.poll(() => outOfView(page, LAST)).toBeGreaterThan(0)

      // The middle made narrower with the last tab selected: it stays in view.
      await page.getByRole('button', { name: '全社', exact: true }).click()
      await page.getByRole('button', { name: 'README.md' }).click()
      await expectInView(page, LAST)
      await strip(page).evaluate(s => { s.scrollLeft = 0 }) // as if the member had scrolled the strip back
      await expect.poll(() => outOfView(page, LAST)).toBeGreaterThan(0)
      await page.setViewportSize({ width: 1000, height: 800 })
      await expectInView(page, LAST)

      // The order is unchanged by any of it.
      expect(await tabOrder(page)).toEqual(OPEN)
      expectNoPageErrors(state)
    })

    test('a newly opened tab lands at the end as the preview tab, and in view', async ({ page }) => {
      const opened = OPEN.filter(p => p !== `${ROOT}/営業部/営業の進め方.md`)
      const state = await openPreview(page, 'skill-layout', { frame, seed: JSON.stringify({ 'editor:demo': JSON.stringify({ openFiles: opened, activeFilePath: FIRST, leftTab: 'files' }) }) })
      await expect(tabOf(page, FIRST)).toHaveCount(1)
      await place(page, /^ファイル$/).click()
      await page.getByRole('button', { name: '営業部', exact: true }).first().click()
      await page.getByRole('button', { name: '営業の進め方.md' }).click()
      await expectInView(page, `${ROOT}/営業部/営業の進め方.md`)
      await expect(page.getByTitle(`${ROOT}/営業部/営業の進め方.md`, { exact: true })).toHaveClass(/italic/)
      expect(await tabOrder(page)).toEqual([...opened, `${ROOT}/営業部/営業の進め方.md`])
      expectNoPageErrors(state)
    })
  })
}
