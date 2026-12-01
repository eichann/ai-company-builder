// The 「渡す案」 card (tests/hand-proposal-card-ui.tsx, client/shared/hand-proposals.ts; owner decision 2026-12-01). Protects:
// nothing changes until ［渡す］ — showing the card or ［やめる］ acts on nothing —; the press acts exactly at the card's version
// with its person and the note as shown (edited in place); a record changed since the card acts on nothing.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

test('nothing changes until ［渡す］; the press carries the card\'s version, person and the note as edited', async ({ page }) => {
  const state = await openPreview(page, 'hand-proposal-card')
  const card = page.getByRole('group', { name: '渡す案（AI から）' }).filter({ hasText: '担当を替える' })
  await expect(card.locator('[data-hand-record]')).toHaveText('研修資料の確認')
  await expect(card.locator('[data-hand-person]')).toHaveText('中村さん')
  const acts = page.getByRole('list', { name: '受け取った操作' }).getByRole('listitem')
  await expect(acts).toHaveCount(0)
  await card.getByRole('button', { name: 'ひとことを直す' }).click()
  const field = card.getByRole('textbox', { name: 'ひとこと' })
  await field.fill('12月から担当してください')
  await field.press('Enter')
  await card.getByRole('button', { name: '渡す', exact: true }).click()
  await expect(card.getByRole('status')).toHaveText('中村さんに「担当を替える」をしました。')
  await expect(acts).toHaveText([`co-preview task-aaaaaaaaaaaa ${JSON.stringify({ action: 'assign', expectedVersion: 3, args: { assignee: 'u-nakamura' }, note: '12月から担当してください' })}`])
  await expect(card.getByRole('button', { name: '渡す', exact: true })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a record changed since the card acts on nothing; ［やめる］ acts on nothing', async ({ page }) => {
  const state = await openPreview(page, 'hand-proposal-card')
  const acts = page.getByRole('list', { name: '受け取った操作' }).getByRole('listitem')
  const moved = page.getByRole('group', { name: '渡す案（AI から）' }).filter({ hasText: '見てもらう' })
  await moved.getByRole('button', { name: '渡す', exact: true }).click()
  await expect(moved.getByRole('status')).toContainText('この案のあと、記録が変わりました')
  const first = page.getByRole('group', { name: '渡す案（AI から）' }).filter({ hasText: '担当を替える' })
  await first.getByRole('button', { name: 'やめる' }).click()
  await expect(first.getByRole('status')).toHaveText('渡さないことにしました（何も変えていません）。')
  await expect(acts).toHaveCount(0)
  expectNoPageErrors(state)
})

test('［渡す］ waits until the record is shown: a title not read keeps it disabled, and ［読み直す］ reads it again', async ({ page }) => {
  const state = await openPreview(page, 'hand-proposal-card')
  const card = page.getByRole('group', { name: '渡す案（AI から）' }).filter({ hasText: '確かめる人を決める' })
  await expect(card.locator('[data-hand-record]')).toHaveText('（読み込めませんでした）')
  await expect(card.getByRole('button', { name: '渡す', exact: true })).toBeDisabled()
  await card.getByRole('button', { name: '読み直す' }).click()
  await expect(card.locator('[data-hand-record]')).toHaveText('請求の確認')
  await expect(card.getByRole('button', { name: '渡す', exact: true })).toBeEnabled()
  expectNoPageErrors(state)
})
