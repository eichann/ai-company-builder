// The card of a write to an outside system (owner 2026-12-25, `InfoCard`): what is not known stands in sight, never behind
// ［くわしく］, and nothing the title says is said again; the reason of the AI is one press away.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

test('a write that went: the change and the way back in sight, the AI\'s reason behind ［くわしく］', async ({ page }) => {
  const state = await openPreview(page, 'chat-outside-cards')
  const card = page.getByRole('group', { name: 'HubSpot を更新しました' })
  await expect(card).toContainText('提案の日程を決める')
  await expect(card).toContainText('見積を出す')
  await expect(card.getByText('HubSpot を更新しました')).toHaveCount(1)
  await expect(card.getByRole('button', { name: '変更前の値を書き戻す' })).toBeVisible()
  await expect(card).toContainText('HubSpot の側で起きたことは元に戻りません')
  const reason = card.getByText('11/20 の打ち合わせで、次は見積を出すことになったため')
  await expect(reason).toBeHidden()
  await card.getByText('くわしく', { exact: true }).click()
  await expect(reason).toBeVisible()
  expectNoPageErrors(state)
})

test('a write nobody knows the end of: said on top without a press, with the value meant and the way to look again', async ({ page }) => {
  const state = await openPreview(page, 'chat-outside-cards')
  const card = page.getByRole('group', { name: 'HubSpot に届いたか分かりません' })
  await expect(card.getByRole('note')).toContainText('自動で送り直すことはしません')
  await expect(card).toContainText('変えようとした値：見積を出す')
  await expect(card.getByRole('button', { name: 'もう一度確かめる' })).toBeVisible()
  await expect(card.getByRole('button', { name: '変更前の値を書き戻す' })).toHaveCount(0)
  expectNoPageErrors(state)
})
