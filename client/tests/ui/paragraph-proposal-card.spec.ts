// The 「段落の書き換え案」 card (tests/paragraph-proposal-card-ui.tsx, client/shared/paragraph-proposals.ts). Protects: every place of
// a document is on one card with one button that says how many; the parts that differ are marked, an HTML document's marks are
// not shown; nothing is written until the one press, which sends the card's id alone.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

test('every place of a document is one card: what differs is marked, and one press rewrites them all', async ({ page }) => {
  const state = await openPreview(page, 'paragraph-proposal-card')
  const card = page.getByRole('group', { name: '段落の書き換え案' }).first()
  await expect(card.locator('[data-paragraph-change]')).toHaveCount(3)
  await expect(card.locator('del')).toHaveText(['4回', '132万円', '25日'])
  await expect(card.locator('ins')).toHaveText(['3回', '120万円（税抜）', '15日'])
  await expect(card).not.toContainText('<')
  const acts = page.getByRole('list', { name: '受け取った操作' }).getByRole('listitem')
  await expect(acts).toHaveCount(0)
  await card.getByRole('button', { name: '3か所をまとめて書き換える' }).click()
  await expect(card.getByRole('status')).toContainText('3か所を書き換えました')
  await expect(acts).toHaveText(['rewrite co-preview p1'])
  await card.getByRole('button', { name: '元に戻す' }).click()
  await expect(acts).toHaveText(['rewrite co-preview p1', 'undo co-preview p1'])
  expectNoPageErrors(state)
})

test('one place keeps its own words; ［やめる］ writes nothing', async ({ page }) => {
  const state = await openPreview(page, 'paragraph-proposal-card')
  const card = page.getByRole('group', { name: '段落の書き換え案' }).nth(1)
  await expect(card.getByRole('button', { name: 'この段落を書き換える' })).toBeVisible()
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(card.getByRole('status')).toHaveText('書き換えませんでした。')
  await expect(page.getByRole('list', { name: '受け取った操作' }).getByRole('listitem')).toHaveCount(0)
  expectNoPageErrors(state)
})
