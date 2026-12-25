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

for (const [name, params, heads] of [
  ['before ［任せる］', { frame: '1', carried: 'calc' }, ['サイトで読んだ値（送る前に', '計算の答え（送る前に']],
  ['before ［申請する］', { frame: '1', carried: 'calc', press: '1' }, ['サイトで読んだ値（送る前に', '計算の答え（送る前に']],
  ['once it ended', { frame: '1', carried: 'calc', result: 'receipt' }, ['ほかのサイトで読んだ値', '計算の答え']],
] as const) {
  test(`a computed value stands under its own heading with what it was asked on, its time behind ［くわしく］ (${name})`, async ({ page }) => {
    const state = await openPreview(page, 'browser-inspection-card', q(params))
    const [read, computed] = [page.locator('[data-carried-values]').nth(0), page.locator('[data-carried-values]').nth(1)]
    await expect(read).toContainText(heads[0])
    await expect(read).not.toContainText('計算')
    await expect(computed).toContainText(heads[1])
    await expect(computed).toContainText('1080000')
    // As it was given: the function may tell two spaces from one.
    const source = computed.getByText('計算「値引きの計算」の「税抜」')
    expect(await source.evaluate((el: HTMLElement) => el.innerText)).toContain('区分 特別  会員\n継続')
    // Worked out from the company's records: of that moment, said in sight.
    await expect(computed.getByText(/^会社の記録を読んで 12\/24 \d\d:\d\d に計算。計算「枠の計算」の答え/)).toBeVisible()
    if ('result' in params) await expect(computed).not.toContainText('送る前に')
    await expect(page.getByText('計算した時刻')).toBeHidden()
    await page.getByText('くわしく', { exact: true }).first().click()
    await expect(page.getByText('計算した時刻')).toBeVisible()
    expectNoPageErrors(state)
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/carried-calc-${'result' in params ? 'after' : 'press' in params ? 'press' : 'ready'}${process.env.THEME ?? ''}.png`, fullPage: true })
  })
}
