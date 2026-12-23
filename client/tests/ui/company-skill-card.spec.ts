// 「手順ができました」 (tests/company-skill-card-ui.tsx, client/shared/browser-show/company-skill-card.ts; owner decision
// 2026-12-23). Protects: nothing is asked until ［会社で使えるようにする］ — showing the card or ［あとで］ presses nothing —; the
// press sends exactly the card's draft and version; a request already waiting shows so, without the buttons; the words say
// what happened (approved now, or asked of the admins without the member having to tell them).
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const cardOf = (page: import('@playwright/test').Page, name: string) => page.getByRole('group', { name: '手順ができました' }).filter({ hasText: name })

test('nothing is asked until the press; the press sends exactly the card\'s draft and version', async ({ page }) => {
  const state = await openPreview(page, 'company-skill-card')
  const presses = page.getByRole('list', { name: '受け取った押し' }).getByRole('listitem')
  const card = cardOf(page, 'order-entry')
  // What the person calls it (SKILL.md's heading), the Skill's own name beside it.
  await expect(card).toContainText('手順ができました：注文の登録')
  await expect(card).toContainText('Skill の名前：order-entry')
  await expect(card).toContainText('サイト：shop.example.test')
  await expect(card).toContainText('/api/orders に送る（作る・保存する）：1回まで')
  await expect(card).toContainText('最初の1回は動かす前に確かめのカードが出ます')
  await expect(presses).toHaveCount(0)
  await card.getByRole('button', { name: '会社で使えるようにする' }).click()
  await expect(card.getByRole('status')).toHaveText('「order-entry」を会社で使えるようにしました。次からは AI がこの手順で進めます。')
  await expect(presses).toHaveText([`co-preview bd_${'a'.repeat(32)} sha256:${'1'.repeat(64)}`])
  await expect(card.getByRole('button', { name: '会社で使えるようにする' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a member\'s press asks the admins (no need to tell them); a request already waiting shows so; ［あとで］ presses nothing', async ({ page }) => {
  const state = await openPreview(page, 'company-skill-card')
  const presses = page.getByRole('list', { name: '受け取った押し' }).getByRole('listitem')
  const waiting = cardOf(page, 'stock-entry')
  await expect(waiting.getByRole('status')).toHaveText('管理者が確かめるのを待っています。')
  await expect(waiting.getByRole('button', { name: '会社で使えるようにする' })).toHaveCount(0)
  await expect(waiting.getByRole('button', { name: 'あとで' })).toHaveCount(0)
  const first = cardOf(page, 'order-entry')
  await first.getByRole('button', { name: 'あとで' }).click()
  await expect(first.getByRole('status')).toHaveText('あとにしました（下書きは30日残ります）。')
  const asks = cardOf(page, 'invoice-entry')
  await asks.getByRole('button', { name: '会社で使えるようにする' }).click()
  await expect(asks.getByRole('status')).toContainText('管理者に頼みました（あなたが伝える必要はありません）')
  await expect(presses).toHaveCount(1)
  expectNoPageErrors(state)
})

