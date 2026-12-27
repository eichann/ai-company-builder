// The numbers of a file a site handed out: how the AI took the rows stands in sight under them, never behind ［くわしく］;
// the other way of reading them only where there is one.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

for (const [counted, how, other] of [
  ['triangles', '▲を増えた数、▼を減った数として', '▲を減り、▼を増えと読むと 合計 −47,000'],
  ['brackets', '表に説明がないので、引く数として', 'かっこの数を引かずに除くと 合計 84,000円'],
  ['plain', '▲の付いた金額は引きました', null],
] as const) {
  test(`how the rows were taken is in sight under the number (${counted})`, async ({ page }) => {
    const state = await openPreview(page, 'browser-inspection-card', { counted, ...(process.env.THEME ? { theme: process.env.THEME } : {}) })
    await expect(page.locator('[data-key-value]')).toHaveCount(2)
    await expect(page.getByText(how).first()).toBeVisible()
    await expect(page.locator('[data-counted-file]')).toContainText('行の扱いは AI が決め、アプリが数えて足しました')
    const others = page.locator('[data-other-reading]')
    if (other) { await expect(others).toHaveCount(1); await expect(others).toBeVisible(); await expect(others).toHaveText(other) } else await expect(others).toHaveCount(0)
    expectNoPageErrors(state)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/counted-${counted}.png`, fullPage: true })
  })
}
