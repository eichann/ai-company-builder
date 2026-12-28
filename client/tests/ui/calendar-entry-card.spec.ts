// The 「予定の案」 card (tests/calendar-entry-card-ui.tsx). Protects: every value that will be written is in sight and nothing
// is written before the press; an overlap and a missing permission are said; a card already pressed says so when drawn
// again; a lost answer never claims either way.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const cardOf = (page: Page) => page.getByRole('group', { name: '予定の案（AI から）' })
const acts = (page: Page) => page.getByRole('list', { name: '受け取った操作' }).getByRole('listitem')

test('the card shows what will be written, one press puts it, a redraw remembers, and it can be taken away', async ({ page }) => {
  const state = await openPreview(page, 'calendar-entry-card', { case: 'ready' })
  const card = cardOf(page)
  for (const shown of ['見積もりの打ち合わせ', '2026年12月23日（水）14:00〜15:00', '会議室A', '持ち物：資料2部', 'ほかの人は招待しません']) await expect(card).toContainText(shown)
  await expect(acts(page)).toHaveCount(0)
  await card.getByRole('button', { name: '予定に入れる' }).click()
  await expect(card).toContainText('予定に入れてあります')
  await page.getByRole('button', { name: '開き直す' }).click()
  await expect(card).toContainText('予定に入れてあります')
  await expect(card.getByRole('button', { name: '予定に入れる' })).toHaveCount(0)
  await card.getByRole('button', { name: '予定を取り消す' }).click()
  // Nothing is deleted before the confirmation, whose focus is on ［やめる］.
  const ask = page.getByRole('alertdialog')
  await expect(ask.getByRole('button', { name: 'やめる' })).toBeFocused()
  await ask.getByRole('button', { name: 'やめる' }).click()
  await expect(acts(page)).toHaveCount(1)
  await card.getByRole('button', { name: '予定を取り消す' }).click()
  await ask.getByRole('button', { name: '予定を取り消す' }).click()
  await expect(card).toContainText('予定を取り消しました')
  await expect(acts(page)).toHaveText(['入れる 2026-12-23 14:00-15:00 見積もりの打ち合わせ', '取り消す'])
  expectNoPageErrors(state)
})

test('an event someone was invited to is not said to be removed: the card says where to cancel it', async ({ page }) => {
  const state = await openPreview(page, 'calendar-entry-card', { case: 'guests' })
  const card = cardOf(page)
  await card.getByRole('button', { name: '予定に入れる' }).click()
  await card.getByRole('button', { name: '予定を取り消す' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '予定を取り消す' }).click()
  await expect(card.getByRole('note')).toContainText('招待した人がいるため、ここからは消していません。予定表で中止してください。')
  await expect(card).not.toContainText('予定を取り消しました')
  expectNoPageErrors(state)
})

test('an overlapping event is warned about before the press', async ({ page }) => {
  const state = await openPreview(page, 'calendar-entry-card', { case: 'overlap' })
  await expect(cardOf(page).getByRole('note')).toContainText('この時間には、ほかの予定があります。')
  expectNoPageErrors(state)
})

test('without the permission the card offers the consent and writes nothing', async ({ page }) => {
  const state = await openPreview(page, 'calendar-entry-card', { case: 'consent' })
  const card = cardOf(page)
  await expect(card.getByRole('button', { name: '予定に入れる', exact: true })).toHaveCount(0)
  await card.getByRole('button', { name: '予定を入れることを許可する' }).click()
  await card.getByRole('button', { name: 'もう一度確かめる' }).click()
  await expect(card.getByRole('button', { name: '予定に入れる', exact: true })).toBeVisible()
  await expect(acts(page)).toHaveText(['許可 minutes'])
  expectNoPageErrors(state)
})

test('a lost answer says neither done nor failed, and pressing again settles it', async ({ page }) => {
  const state = await openPreview(page, 'calendar-entry-card', { case: 'lost' })
  const card = cardOf(page)
  await card.getByRole('button', { name: '予定に入れる' }).click()
  await expect(card.getByRole('note')).toContainText('入れられたか確かめられませんでした。')
  await card.getByRole('button', { name: '予定に入れる' }).click()
  await expect(card).toContainText('予定に入れてあります')
  expectNoPageErrors(state)
})

test('an event moved on the calendar since is said to have changed, never offered as not yet put', async ({ page }) => {
  const state = await openPreview(page, 'calendar-entry-card', { case: 'changed' })
  await expect(cardOf(page).getByRole('note')).toContainText('予定表の側で内容が変わっています。')
  await expect(cardOf(page).getByRole('button', { name: '予定に入れる' })).toHaveCount(0)
  await expect(cardOf(page).getByRole('button', { name: '予定を取り消す' })).toBeVisible()
  expectNoPageErrors(state)
})

test('a server without this is said so, with nothing to press but a re-read', async ({ page }) => {
  const state = await openPreview(page, 'calendar-entry-card', { case: 'old' })
  await expect(cardOf(page)).toContainText('まだこの操作に対応していません')
  await expect(cardOf(page).getByRole('button', { name: '予定に入れる' })).toHaveCount(0)
  expectNoPageErrors(state)
})
