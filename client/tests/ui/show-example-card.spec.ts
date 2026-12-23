// 「やって見せてください」 (tests/show-example-card-ui.tsx, client/shared/browser-show/example-card.ts; owner decisions
// 2026-12-23). Protects: the card says plainly that the example really sends when the site has no test category, and
// what is still missing and who does it; nothing happens until ［窓を開いて見せる］; the lines are checked and sent from
// the card itself (no trip to Settings), each press carrying this consultation; it ends saying the AI goes on.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

test('show, check and send inside the consultation; each press carries this consultation', async ({ page }) => {
  const state = await openPreview(page, 'show-example-card')
  const presses = page.getByRole('list', { name: '受け取った押し' }).getByRole('listitem')
  const card = page.getByRole('group', { name: 'やって見せてください：shop.example.test' })
  await expect(card).toContainText('試験用の区分がないので、見せる作業は本当に送られます')
  await expect(card).toContainText('管理者：このサイトを AI に変えてもらう許可')
  // The admins were already asked by the AI: the member does not pass it on.
  await expect(card).toContainText('管理者にお願いしました。')
  // Only a read of the recording's state (seen) before any press.
  await expect(presses).toHaveText(['co-preview conv-preview {"kind":"get"}'])
  await card.getByRole('button', { name: '窓を開いて見せる' }).click()
  await expect(card.getByRole('status')).toHaveText('窓で作業しています。終わったら［見せ終わった］を押してください。')
  await card.getByRole('button', { name: '見せ終わった' }).click()
  await expect(card).toContainText('「件名」に 値1 を入れた')
  await card.getByRole('button', { name: '消す' }).nth(1).click()
  await expect(card).not.toContainText('「件名」に 値1 を入れた')
  await card.getByRole('button', { name: '送る' }).click()
  await expect(card.getByRole('status')).toHaveText('送りました。AI が手順にまとめています。')
  await expect(presses).toHaveText([
    'co-preview conv-preview {"kind":"get"}',
    'co-preview conv-preview {"kind":"start","host":"shop.example.test","cardId":"1"}',
    'co-preview conv-preview {"kind":"stop"}',
    'co-preview conv-preview {"kind":"edit","change":{"kind":"line","id":2}}',
    'co-preview conv-preview {"kind":"send"}',
  ])
  expectNoPageErrors(state)
})
