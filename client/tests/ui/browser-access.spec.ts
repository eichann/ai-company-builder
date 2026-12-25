// 「サイトを使えるようにする」 (tests/browser-access-ui.tsx, tests/inbox-ui.tsx `?access=`; client/shared/browser-access.ts). Protects:
// one press each — the member asks, an owner / admin decides from the 受け箱 without another screen —; seeing a card presses
// nothing; what is out of the ordinary is in sight before the press; nobody can press what cannot be decided; decided, the
// work goes on once, by itself only for the one who decided. Pictures: SITE_ASK_SHOTS=<folder>.
import { test, expect, type Locator, type Page } from '@playwright/test'
import path from 'node:path'
import { expectNoPageErrors, openPreview } from './helpers'

const shot = async (what: Locator | Page, name: string) => {
  if (process.env.SITE_ASK_SHOTS) await what.screenshot({ path: path.join(process.env.SITE_ASK_SHOTS, `${name}.png`) })
}
/** The preview's pane is small: the pictures show the card whole, as wide as the middle's tab. */
const roomy = async (page: Page) => {
  if (process.env.SITE_ASK_SHOTS) await page.addStyleTag({ content: 'main > pre, main > p { display: none } main > div { height: 100% !important } main > div > div { width: 40% } [data-inbox-beside] { flex: 1 1 60% !important }' })
}
const card = (page: Page) => page.getByRole('group', { name: 'サイトを使えるようにするお願い' })
/** The press counts once the card has been in view a moment (useSettledPress). */
const settled = (c: Locator, name: string) => expect(c.getByRole('button', { name })).not.toHaveAttribute('aria-disabled', 'true')
const lines = (page: Page, id: string) => page.locator(`#${id} li`)

test('a member asks with one press, with the reason as they leave it; decided elsewhere, the work goes on with one more, once', async ({ page }) => {
  const errors = await openPreview(page, 'browser-access', { sites: '2' })
  const c = card(page)
  await expect(c).toContainText('supplies.midori.example')
  await expect(c).toContainText('training.sakura.example')
  await expect(c.getByRole('note')).toContainText('会社のみんなの AI が supplies.midori.example・training.sakura.example を見られるようになります')
  await expect(c).toContainText('山田さんの MacBook（一緒に登録します）')
  await expect(lines(page, 'calls')).toHaveCount(0)
  await shot(page.locator('[data-shot]'), '1-member-card')
  const reason = c.getByRole('textbox').first()
  await reason.fill('')
  await expect(c.getByRole('button', { name: '管理者に頼む' })).toBeDisabled()
  await reason.fill('直した理由')
  await c.getByRole('button', { name: '管理者に頼む' }).click()
  await expect(c).toContainText('管理者の返事を待っています')
  await expect(lines(page, 'calls')).toHaveCount(1)
  expect(JSON.parse(await lines(page, 'calls').first().innerText())).toMatchObject({ kind: 'ask', seen: 'seen-1', asks: [{ purpose: '直した理由' }, { purpose: '研修の申し込み状況を確かめるため' }] })
  await shot(page.locator('[data-shot]'), '2-member-asked')
  await page.evaluate(() => (window as never as { __acbAccess: { decide(s: string): void } }).__acbAccess.decide('applied'))
  await expect(c).toContainText('使えるようになりました')
  await expect(lines(page, 'said')).toHaveCount(0)
  await shot(page.locator('[data-shot]'), '6-member-applied')
  await c.getByRole('button', { name: '続きを頼む' }).click()
  await expect(lines(page, 'said')).toHaveText(['resume'])
  await expect(c.getByRole('button', { name: '続きを頼む' })).toHaveCount(0)
  expectNoPageErrors(errors)
})

test('an owner / admin\'s own press decides and the work goes on by itself', async ({ page }) => {
  await openPreview(page, 'browser-access', { who: 'admin' })
  await expect(card(page).getByRole('button', { name: '管理者に頼む' })).toHaveCount(0)
  await shot(page.locator('[data-shot]'), '7-admin-own-card')
  await card(page).getByRole('button', { name: '使えるようにする' }).click()
  await expect(card(page)).toContainText('続きを頼みました')
  await expect(lines(page, 'said')).toHaveText(['resume'])
})

test('turned down says by whom and offers nothing; taken back before it is decided', async ({ page }) => {
  await openPreview(page, 'browser-access')
  await card(page).getByRole('button', { name: '管理者に頼む' }).click()
  await expect(card(page)).toContainText('管理者の返事を待っています')
  await page.evaluate(() => (window as never as { __acbAccess: { decide(s: string): void } }).__acbAccess.decide('declined'))
  await expect(card(page)).toContainText('理由は、佐藤 管理さんに聞いてください。')
  await expect(card(page).getByRole('button')).toHaveCount(0)
  await openPreview(page, 'browser-access')
  await card(page).getByRole('button', { name: '管理者に頼む' }).click()
  await card(page).getByRole('button', { name: 'お願いを取り下げる' }).click()
  await expect(card(page)).toContainText('お願いを取り下げました')
})

test('out of the ordinary is in sight before the press, not behind ［くわしく］; what cannot go has no button', async ({ page }) => {
  await openPreview(page, 'browser-access', { odd: '1' })
  const note = card(page).getByRole('note')
  await expect(note).toContainText('supplies.midorl.example とよく似ています')
  await expect(note).toContainText('英字に見える別の文字')
  await expect(note).toContainText('「使わない」になっています')
  await shot(page.locator('[data-shot]'), '8-member-card-odd')
  await openPreview(page, 'browser-access', { stop: '1' })
  await expect(card(page).getByRole('note')).toContainText('オフになっています')
  await expect(card(page).getByRole('button')).toHaveCount(0)
})

test('受け箱: the request is a row to decide; opening it decides nothing; one press on its card does, and the row goes', async ({ page }) => {
  const errors = await openPreview(page, 'inbox', { access: '1' })
  await roomy(page)
  await expect(page.getByText('山田 花さんが、supplies.midori.example ほか1件')).toBeVisible()
  await expect(page.getByRole('button', { name: '済んだ' })).toHaveCount(0)
  await shot(page, '3-admin-inbox-row')
  await page.getByRole('button', { name: '確かめて決める…' }).click()
  const c = card(page)
  await expect(c).toContainText('山田 花さんが、サイトを使いたいと頼んでいます')
  await expect(c).toContainText('申請した人の説明')
  await expect(c).toContainText('備品の注文を毎週入力するため')
  await expect(page.locator('#acted')).toBeEmpty()
  await shot(page, '4-admin-card-open')
  await shot(c, '4b-admin-card')
  await settled(c, '使えるようにする')
  await c.getByRole('button', { name: '使えるようにする' }).click()
  await expect(page.locator('#acted')).toHaveText(`approve bar_${'a'.repeat(32)} card-1`)
  await expect(page.getByRole('button', { name: '確かめて決める…' })).toHaveCount(0)
  await expect(c).toHaveCount(0)
  await shot(page, '5-admin-after')
  expectNoPageErrors(errors)
})

test('受け箱: decided by another admin, the row goes and the open card says who; what cannot be decided has no main press', async ({ page }) => {
  await openPreview(page, 'inbox', { access: '1' })
  await page.getByRole('button', { name: '確かめて決める…' }).click()
  await expect(card(page).getByRole('button', { name: '使えるようにする' })).toBeVisible()
  await page.evaluate(() => (window as never as { __acbInbox: { accessDecidedElsewhere(): void } }).__acbInbox.accessDecidedElsewhere())
  await expect(page.getByRole('button', { name: '確かめて決める…' })).toHaveCount(0)
  await expect(card(page)).toContainText('佐藤 管理さんが決めました')
  await expect(card(page).getByRole('button', { name: '使えるようにする' })).toHaveCount(0)
  await openPreview(page, 'inbox', { access: '1', stop: '1' })
  await page.getByRole('button', { name: '確かめて決める…' }).click()
  await expect(card(page).getByRole('note')).toContainText('50件まで')
  await expect(card(page).getByRole('button', { name: '使えるようにする' })).toHaveCount(0)
  await openPreview(page, 'inbox', { access: '1', odd: '1' })
  await page.getByRole('button', { name: '確かめて決める…' }).click()
  await roomy(page)
  await expect(card(page).getByRole('note')).toContainText('山田 花さんは今、supplies.midori.example を「使わない」になっています')
  await shot(card(page), '9-admin-card-odd')
})

test('受け箱: the asker\'s own, decided, leads back to its consultation; asked on another PC, to how it ended', async ({ page }) => {
  await openPreview(page, 'inbox', { access: 'mine', here: '1' })
  await page.getByRole('button', { name: '開く' }).click()
  await expect(page.locator('#opened')).toHaveText(`consultation of bar_${'a'.repeat(32)}`)
  await openPreview(page, 'inbox', { access: 'mine' })
  await page.getByRole('button', { name: '開く' }).click()
  await expect(card(page)).toContainText('使えるようになりました')
  await expect(card(page).getByRole('button')).toHaveCount(0)
})

test('受け箱: a press on a card that only just came up decides nothing and says so (the rest of a double click on the one before)', async ({ page }) => {
  await openPreview(page, 'inbox', { access: '1' })
  await page.getByRole('button', { name: '確かめて決める…' }).click()
  await card(page).getByRole('button', { name: '使えるようにする' }).evaluate(b => (b as HTMLButtonElement).click())
  await expect(card(page).getByRole('alert')).toHaveText('内容を確かめてから、もう一度押してください。')
  await expect(page.locator('#acted')).toBeEmpty()
})
