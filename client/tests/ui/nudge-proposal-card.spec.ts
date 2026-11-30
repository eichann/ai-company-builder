// とまり's 「知らせる案」 card (tests/nudge-proposal-card-ui.tsx, client/shared/nudge-proposals.ts, piece U2). Protects:
// nothing reaches the colleague until ［知らせる］ — showing the card or ［やめる］ sends nothing —; the press sends exactly
// the card's やること and person; the server's refusals read in plain words and end the card; a colleague who is no
// longer a member cannot be told.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

test('nothing is sent until ［知らせる］; the press carries the card\'s やること and person, and the card ends', async ({ page }) => {
  const state = await openPreview(page, 'nudge-proposal-card')
  const card = page.getByRole('group', { name: '中村さんに知らせる案（AI から）' }).filter({ hasText: '研修資料の確認' })
  await expect(card).toContainText('押すまで、だれにも届きません')
  await expect(card.locator('[data-nudge-person]')).toHaveText('中村さん')
  const presses = page.getByRole('list', { name: '受け取った押下' }).getByRole('listitem')
  await expect(presses).toHaveCount(0)
  if (process.env.NUDGE_CARD_SCREENSHOT) await card.screenshot({ path: process.env.NUDGE_CARD_SCREENSHOT })
  await card.getByRole('button', { name: '知らせる', exact: true }).click()
  await expect(card.getByRole('status')).toHaveText('中村さんに知らせました。相手の ACB の受け箱に届いています。')
  await expect(presses).toHaveText(['co-preview task-aaaaaaaaaaaa u-nakamura'])
  await expect(card.getByRole('button', { name: '知らせる', exact: true })).toHaveCount(0)
  if (process.env.NUDGE_CARD_SENT_SCREENSHOT) await card.screenshot({ path: process.env.NUDGE_CARD_SENT_SCREENSHOT })
  expectNoPageErrors(state)
})

test('［やめる］ sends nothing; the server\'s refusals are said plainly and end the card', async ({ page }) => {
  const state = await openPreview(page, 'nudge-proposal-card')
  const presses = page.getByRole('list', { name: '受け取った押下' }).getByRole('listitem')
  const today = page.getByRole('group').filter({ hasText: '見積書の見直し' })
  const moved = page.getByRole('group').filter({ hasText: '来週の会議の議題' })
  await moved.getByRole('button', { name: 'やめる' }).click()
  await expect(moved.getByRole('status')).toHaveText('知らせないことにしました（何も届いていません）。')
  await expect(moved.getByRole('button', { name: '知らせる', exact: true })).toHaveCount(0)
  await expect(presses).toHaveCount(0)
  await today.getByRole('button', { name: '知らせる', exact: true }).click()
  await expect(today.getByRole('status')).toContainText('今日はもう知らせています')
  await expect(today.getByRole('button', { name: '知らせる', exact: true })).toHaveCount(0)
  await expect(presses).toHaveText(['co-preview task-bbbbbbbbbbbb u-nakamura'])
  expectNoPageErrors(state)
})

test('a colleague who is no longer a member cannot be told', async ({ page }) => {
  const state = await openPreview(page, 'nudge-proposal-card')
  const gone = page.getByRole('group').filter({ hasText: '前にいた人の件' })
  await expect(gone.locator('[data-nudge-person]')).toHaveText('（この人はいま会社のメンバーにいません）')
  await expect(gone.getByRole('button', { name: '知らせる', exact: true })).toBeDisabled()
  expectNoPageErrors(state)
})
