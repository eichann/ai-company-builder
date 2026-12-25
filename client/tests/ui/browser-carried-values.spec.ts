// A value read on another site, on the write card (tests/browser-inspection-card-ui.html `?frame=1&carried=1`): it is in
// sight with where it was read, before the one press the card already had; what the member gave stays under its own heading.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const q = (o: Record<string, string>) => (process.env.THEME ? { ...o, theme: process.env.THEME } : o)

for (const [name, params] of [['［任せる］', { frame: '1', carried: '1' }], ['［申請する］', { frame: '1', carried: '1', press: '1' }]] as const) {
  test(`the card with ${name} shows each carried value with the site and the row it was read from`, async ({ page }) => {
    const state = await openPreview(page, 'browser-inspection-card', q(params))
    const carried = page.locator('[data-carried-values]')
    await expect(carried).toContainText('1200000')
    await expect(carried).toContainText('keihi.example.test で 12/24')
    // On the press it is the row that is sent; each is told with where it was read, once.
    await expect(page.getByText('元の文：「申請番号 | R-1042」')).toBeVisible()
    await expect(page.getByText('R-1042', { exact: true })).toHaveCount(1)
    await expect(carried.getByText('1200000')).toBeVisible()
    await expect(carried).not.toContainText('件名')
    const own = page.locator(params.frame && 'press' in params ? '[data-press-item]' : '[data-own-values]')
    await expect(own.filter({ hasText: '件名' })).toHaveCount(1)
    await expect(own.filter({ hasText: '合計' })).toHaveCount(0)
    // No new press: the card's own one only.
    await expect(page.getByRole('button', { name: /任せる|申請する/ })).toHaveCount(1)
    expectNoPageErrors(state)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/carried-${params.frame}${'press' in params ? '-press' : ''}${process.env.THEME ?? ''}.png`, fullPage: true })
  })
}
