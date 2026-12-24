// 「確かめて送る」 (src/features/chat/components/PreparedSetCard.tsx, tests/prepared-set-card-ui.tsx). Protects: what one
// press sends is what is drawn (each slot's hash as drawn, never a drifted one); nothing is said sent before the server
// says so; a `changed` answer or a lost one reads again and never presses again by itself; a set's change is shown whole.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview, pressMailSend } from './helpers'

const H = (c: string) => `sha256:${c.repeat(64)}`
const card = (page: Page) => page.getByRole('region', { name: 'AI が用意したものを、まとめて送ります' })
const pressed = async (page: Page) => ((await page.getByLabel('押した中身').textContent()) ?? '').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as unknown)

test('both drawn in the declared order, sent with one press carrying the set\'s hash and each slot\'s; 送りました only after the answer', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card')
  const c = card(page)
  const items = c.locator('[data-slot]')
  await expect(items).toHaveCount(2)
  await expect(items.nth(0)).toContainText('サンプルCRM：案件の欄を書き換える')
  await expect(items.nth(0)).toContainText('1,500,000')
  await expect(items.nth(1)).toContainText('本日はありがとうございました')
  // The mail's own buttons are not there: the one press is the set's.
  await expect(c.getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
  await expect(c.getByRole('button', { name: '直す' })).toHaveCount(0)
  await expect(c).not.toContainText('送りました')
  await expect(c).toContainText('山田 太郎 <yamada@kakuu.example>')
  if (process.env.SET_CARD_SCREENSHOT) await c.screenshot({ path: process.env.SET_CARD_SCREENSHOT })
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expect(await pressed(page)).toEqual([{ hash: H('5'), slots: [{ slot: 'amount', hash: H('a') }, { slot: 'thanks', hash: H('b') }] }])
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('an item whose own content is not the one the set holds is never pressable: said, with only 読み直す', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'drift' })
  const c = card(page)
  await expect(c).toContainText('内容が変わったので、読み直しました。もう一度確かめてください')
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  await expect(c.getByRole('button', { name: '読み直す' })).toBeVisible()
  expect(await pressed(page)).toEqual([])
  expectNoPageErrors(state)
})

test('changed: read again and said; the next press is the person\'s own, never an automatic one', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'changed' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c).toContainText('内容が変わったので、読み直しました。もう一度確かめてください')
  await expect(c.getByRole('button', { name: '確かめて送る' })).toBeEnabled()
  expect(await pressed(page)).toHaveLength(1)
  await expect(c).not.toContainText('送りました')
  expectNoPageErrors(state)
})

test('an answer lost on the way: not known, read again; what the server holds is shown, nothing pressed again', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'lost' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c).toContainText('届いたか分かりません。いまの様子を読み直しています')
  await expect(c.locator('[data-slot="amount"] [data-slot-state="sent"]')).toBeVisible()
  await expect(c.locator('[data-slot="thanks"] [data-slot-state="unknown"]')).toBeVisible()
  // Nothing is left to press: the mail's outcome is the person's to answer on the mail itself.
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  expect(await pressed(page)).toHaveLength(1)
  expectNoPageErrors(state)
})

test('someone else\'s OK: the change says it waits, the mail says it went', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'waiting' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot="amount"]')).toContainText('ほかの人の OK を待っています')
  await expect(c.locator('[data-slot="thanks"]')).toContainText('送りました')
  expectNoPageErrors(state)
})

test('a change of many fields is shown whole: nothing of what goes is folded away', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'many' })
  const c = card(page)
  await expect(c.locator('[data-slot="amount"]')).toContainText('あと5')
  await expect(c.locator('[data-slot="amount"] details')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a press out elsewhere: the button is off with when it may be pressed again, and ［読み直す］ shows what went', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'pressing' })
  const c = card(page)
  await expect(c).toContainText('いま送っています')
  await expect(c.getByRole('button', { name: '確かめて送る' })).toBeDisabled()
  await c.getByRole('button', { name: '読み直す' }).click()
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expect(await pressed(page)).toEqual([])
  expectNoPageErrors(state)
})
