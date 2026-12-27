// What an AI understood of a site's page, on the read card (tests/browser-inspection-card-ui.html `?reading=…`): said first,
// the page's own lines and picture beside it without a press, told as an AI's; the rest is behind ［くわしく］.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const q = (o: Record<string, string>) => (process.env.THEME ? { ...o, theme: process.env.THEME } : o)
const shot = async (page: import('@playwright/test').Page, name: string) => { if (process.env.SCREENSHOTS) await page.getByRole('group', { name: 'AI がサイトで調べたこと' }).screenshot({ path: `${process.env.SCREENSHOTS}/${name}${process.env.THEME ?? ''}.png` }) }

test('what was understood, the lines it rests on and the picture are in sight; the summary and the steps are behind ［くわしく］', async ({ page }) => {
  const state = await openPreview(page, 'browser-inspection-card', q({ reading: '1' }))
  const part = page.locator('[data-site-reading="read"]')
  await expect(part).toContainText('AI の読み取り')
  await expect(part.locator('[data-says]')).toHaveText('1台は届いていて、もう1台は破損で送り直し中です。')
  await expect(part.locator('[data-ground]')).toHaveText(['1台目 | お届け済み | 12月24日', '2台目 | 破損のため送り直し中 | 12月29日 予定'])
  await expect(part.locator('[data-told]')).toHaveText('相談の AI に伝えた答え：「一部だけ届いた」')
  const picture = part.getByRole('img', { name: '読んだ時の画面' })
  await expect(picture).toBeVisible()
  const summary = page.getByText('会議用の机は2台の注文。', { exact: false })
  await expect(summary).toBeHidden()
  await shot(page, 'reading')
  const small = (await picture.boundingBox())!.width
  await part.getByRole('button', { name: '画面を大きく見る' }).click()
  expect((await picture.boundingBox())!.width).toBeGreaterThan(small * 2)
  await shot(page, 'reading-large')
  await page.getByText('くわしく', { exact: true }).click()
  await expect(summary).toBeVisible()
  expectNoPageErrors(state)
})

test('none certain is said in sight with why and two lines of what was looked at; the whole of it and the caveats are behind ［くわしく］', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ reading: 'unsure' }))
  const part = page.locator('[data-site-reading="unsure"]')
  await expect(part).toContainText('言い切れませんでした')
  await expect(part).toContainText('どちらの事か決められません')
  await expect(part.locator('[data-so-far]')).toContainText('AI の途中のまとめ注文の履歴に、')
  const caveats = [page.getByText('画面の一部は、AI に見えていません。'), page.getByText('ブラウザ操作の係の AI のまとめ', { exact: false }), page.getByText('サイトは何も変えていません', { exact: false }), page.getByText('読み取った時刻')]
  for (const c of caveats) await expect(c).toBeHidden()
  await shot(page, 'reading-unsure')
  await page.getByText('くわしく', { exact: true }).click()
  for (const c of caveats) await expect(c).toBeVisible()
  await shot(page, 'reading-unsure-open')
})

test('a heading that could not be read stays in sight beside the reading', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ reading: 'unread' }))
  await expect(page.getByText('読み取れませんでした')).toBeVisible()
  await shot(page, 'reading-unread')
})

test('asked without answers, the summary of every page looked at stays in sight: the reading is of the last one alone', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ reading: 'open' }))
  const part = page.locator('[data-site-reading="read"]')
  await expect(part.locator('[data-says]')).toContainText('この画面には書いてありません')
  await expect(part.locator('[data-so-far]')).toContainText('注文は、11月が3件、12月が5件でした。')
  await expect(part.locator('[data-told]')).toHaveCount(0)
  await shot(page, 'reading-open')
})

test('a frame the AI could not read is said, and the summary is still said once', async ({ page }) => {
  await openPreview(page, 'browser-inspection-card', q({ reading: 'frames' }))
  await expect(page.getByText('中を読めない枠', { exact: false })).toBeVisible()
  await expect(page.getByText('注文は、11月が3件、12月が5件でした。').filter({ visible: true })).toHaveCount(1)
  await shot(page, 'reading-frames')
})
