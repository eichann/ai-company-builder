// 「手順ができました」 (tests/company-skill-card-ui.tsx, client/shared/browser-show/company-skill-card.ts; owner decision
// 2026-12-23). Protects: nothing is asked until ［会社で使えるようにする］ — showing the card or ［あとで］ presses nothing —; the
// press sends exactly the card's draft and version; a request already waiting shows so, without the buttons; the words say
// what happened (approved now, or asked of the admins without the member having to tell them); the 送らない試し of exactly
// the card's draft version is said in plain words (passed, not passed, or not yet for the version shown).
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

test('the 送らない試し of exactly the card\'s version: passed, not passed, or not tried since the draft changed', async ({ page }) => {
  const state = await openPreview(page, 'company-skill-card')
  const passed = cardOf(page, 'order-entry').locator('[data-draft-trial]')
  await expect(passed).toHaveAttribute('data-draft-trial', 'note')
  await expect(passed).toContainText('送らない試し')
  await expect(passed).toContainText('本番なら、ここで送れる状態でした。サイトへの書き込みは送っていません。')
  await expect(passed).toContainText('本番では、送る前にあなたが中身を確かめます（件名・金額）。')
  await expect(passed).toContainText('まだ確かめていない所：送ったあとの画面と、2つ目からの書き込み。')
  const stopped = cardOf(page, 'stock-entry').locator('[data-draft-trial]')
  await expect(stopped).toHaveAttribute('data-draft-trial', 'stop')
  await expect(stopped).toContainText('本番なら、ここで止まります：サイトに送ろうとした中身か送り先が、手順に書いてある書き込みと違っていました。')
  await expect(stopped).toContainText('会社で使えるように頼むと、この試しの結果も管理者に伝わります。')
  await expect(stopped).toContainText('AI に手順を直してもらってから、もう一度試してください。')
  // One press hands the reason to the AI in this consultation (fixed words and the result's sentence, never a value), once.
  const said = page.getByRole('list', { name: '相談に送った言葉' }).getByRole('listitem')
  await expect(said).toHaveCount(0)
  await stopped.getByRole('button', { name: 'AI に直してもらう' }).click()
  await expect(said).toHaveText(['送らない試しが止まりました。本番なら、ここで止まります：サイトに送ろうとした中身か送り先が、手順に書いてある書き込みと違っていました。サイトへの書き込みは送っていません。手順の下書きを直して、もう一度送らない試しをしてください。'])
  await expect(stopped.getByRole('button', { name: 'AI に直してもらう' })).toBeDisabled()
  // A result of an older version says nothing of how it went.
  const changed = cardOf(page, 'invoice-entry').locator('[data-draft-trial]')
  await expect(changed).toHaveText('送らない試し手順を直したあとは、まだ試していません。')
  expectNoPageErrors(state)
})
