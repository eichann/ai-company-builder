// とまり's place in the destination frame (renderer-structure.md "とまり's place"): the consultation fills the screen
// with its list beside it, and going to another place and back moves the same mounted conversation — what is being
// typed and a reply being written are never cut. Main screen: tests/skill-layout-ui.html?frame=destinations&tomari=1.
// SCREENSHOTS=<dir> shoots the place.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const SCREENSHOTS = process.env.SCREENSHOTS
const QUERY = { companies: '2', manual: '1', frame: 'destinations', chat: 'live', tomari: '1' }
const SKILLS_PLACE = JSON.stringify({ openFiles: [], activeFilePath: null, leftTab: 'skills' })
const strip = (page: Page) => page.locator('[data-destination-strip]')
const place = (page: Page, id: string) => strip(page).locator(`[data-destination="${id}"]`)
const list = (page: Page) => page.locator('[data-consultation-list]')
const pinned = (page: Page) => page.locator('[data-pinned-conversation]')
const divider = (page: Page) => page.getByRole('separator', { name: '中身とAIへの相談の境目' })
const input = (page: Page) => page.locator('.cm-content:visible').last()

async function expectFull(page: Page) {
  await expect(place(page, 'tomari')).toHaveAttribute('aria-current', 'page')
  await expect(divider(page)).toBeHidden()
  await expect(list(page)).toHaveAttribute('data-consultation-list', 'beside')
  // The list starts where the strip ends: nothing of the middle is left between.
  const [s, l] = [(await strip(page).boundingBox())!, (await list(page).boundingBox())!]
  expect(Math.round(l.x)).toBe(Math.round(s.x + s.width))
}

test('a first start opens とまり: the whole screen is its conversation and the list, also in a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 720 })
  const state = await openPreview(page, 'skill-layout', QUERY)
  await expectFull(page)
  await expect(pinned(page)).toBeVisible()
  // The list folds and opens here like anywhere.
  await list(page).getByRole('button', { name: /閉じる|しまう|隠す/ }).first().click()
  await expect(list(page)).toHaveCount(0)
  expectNoPageErrors(state)
  if (SCREENSHOTS) await page.screenshot({ path: `${SCREENSHOTS}/tomari-place-narrow.png` })
})

test('the last place is kept: a member who was in Skill starts there, and one who was in とまり starts there', async ({ page }) => {
  await openPreview(page, 'skill-layout', { ...QUERY, seed: JSON.stringify({ 'editor:demo': SKILLS_PLACE }) })
  await expect(place(page, 'tomari')).toBeVisible()
  await expect(place(page, 'skills')).toHaveAttribute('aria-current', 'page')
  await expect(divider(page)).toBeVisible()
  await place(page, 'tomari').click()
  await expectFull(page)
  await openPreview(page, 'skill-layout', { ...QUERY, keep: '1' })
  await expectFull(page)
  await expect(pinned(page)).toBeVisible()
})

test('what is typed stays through とまり → another place → とまり, in the same editor', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openPreview(page, 'skill-layout', QUERY)
  await expectFull(page)
  await input(page).click()
  await page.keyboard.type('kakikake no tegami')
  await input(page).evaluate(el => { (el as HTMLElement).dataset.probe = 'same' })
  if (SCREENSHOTS) await page.screenshot({ path: `${SCREENSHOTS}/tomari-place.png` })

  await place(page, 'files').click()
  await expect(divider(page)).toBeVisible()
  await expect(page.locator('[data-probe="same"]')).toBeVisible()
  await expect(page.locator('[data-probe="same"]')).toContainText('kakikake no tegami')
  // On the right now, beside the files.
  expect((await page.locator('[data-probe="same"]').boundingBox())!.x).toBeGreaterThan((await divider(page).boundingBox())!.x)
  if (SCREENSHOTS) await page.screenshot({ path: `${SCREENSHOTS}/tomari-place-files.png` })

  await place(page, 'tomari').click()
  await expectFull(page)
  await expect(page.locator('[data-probe="same"]')).toContainText('kakikake no tegami')
})

test('a reply being written goes on through the move, in any consultation chosen there', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openPreview(page, 'skill-layout', QUERY)
  await expectFull(page)
  await list(page).getByText('見積の進め方の相談').click()
  // Choosing another consultation keeps the whole screen.
  await expect(pinned(page)).toBeHidden()
  await expectFull(page)
  await input(page).click()
  await page.keyboard.insertText('見積の下書きを作ってください')
  await page.keyboard.press('Meta+Enter')
  const said = page.getByText('訪問メモと提案書を見てから、見積の下書きを作ります。')
  const stop = page.getByRole('button', { name: /停止|止める|中断/ }).first()
  await expect(said).toBeVisible()
  await expect(stop).toBeVisible()

  await place(page, 'files').click()
  await expect(said).toBeVisible()
  await expect(stop).toBeVisible()
  // とまり's place brings とまり's conversation to the front; the other goes on behind it.
  await place(page, 'tomari').click()
  await expect(pinned(page)).toBeVisible()
  await place(page, 'files').click()
  await expect(pinned(page)).toBeVisible()
})

test('a file opened from とまり\'s place opens in the middle, and the same conversation moves to the right', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openPreview(page, 'skill-layout', QUERY)
  await expectFull(page)
  await page.keyboard.press('Meta+p')
  const search = page.getByRole('dialog').getByRole('textbox').or(page.getByRole('combobox')).first()
  await search.fill('はじめに')
  await page.getByText('はじめに.md').filter({ visible: true }).first().click()
  await expect(page.getByRole('tablist', { name: '開いているもの' }).getByTitle(/はじめに\.md$/)).toBeVisible()
  await expect(place(page, 'files')).toHaveAttribute('aria-current', 'page')
  await expect(divider(page)).toBeVisible()
  await expect(pinned(page)).toBeVisible()
})

test('the keys that hide a column do nothing while the consultation fills the screen; a hidden chat comes back for it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openPreview(page, 'skill-layout', { ...QUERY, seed: JSON.stringify({ 'editor:demo': SKILLS_PLACE }) })
  await page.getByRole('button', { name: 'AIチャット (⌘⇧C)' }).click()
  await expect(divider(page)).toBeHidden()
  await place(page, 'tomari').click()
  await expectFull(page)
  await expect(page.getByRole('button', { name: '左の欄 (⌘B)' })).toBeDisabled()
  await strip(page).click({ position: { x: 40, y: 680 } })
  await page.keyboard.press('Meta+b')
  await page.keyboard.press('Meta+Shift+c')
  await expectFull(page)
  await place(page, 'skills').click()
  await expect(divider(page)).toBeVisible()
})

test('not where とまり is not shown, nor in the classic frame', async ({ page }) => {
  const withTomari = JSON.stringify({ 'editor:demo': JSON.stringify({ openFiles: [], activeFilePath: null, leftTab: 'tomari' }) })
  await openPreview(page, 'skill-layout', { ...QUERY, tomari: '', seed: withTomari })
  await expect(place(page, 'skills')).toHaveAttribute('aria-current', 'page')
  await expect(place(page, 'tomari')).toHaveCount(0)
  await openPreview(page, 'skill-layout', { ...QUERY, frame: 'classic', seed: withTomari })
  await expect(page.locator('[data-left-tab="skills"]')).toBeVisible()
  await expect(page.locator('[data-left-tab="tomari"]')).toHaveCount(0)
})
