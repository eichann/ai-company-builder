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
    await expect(carried).toContainText('画面の行：「申請番号 | R-1042」')
    await expect(carried.getByText('1200000')).toBeVisible()
    await expect(carried).not.toContainText('件名')
    await expect(page.locator('[data-own-values]')).toContainText('件名')
    await expect(page.locator('[data-own-values]')).not.toContainText('合計')
    // No new press: the card's own one only.
    await expect(page.getByRole('button', { name: /任せる|申請する/ })).toHaveCount(1)
    expectNoPageErrors(state)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/carried-${params.frame}${'press' in params ? '-press' : ''}${process.env.THEME ?? ''}.png`, fullPage: true })
  })
}
