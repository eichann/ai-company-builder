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
  await expect(card).toContainText('ログインの情報は記録しません')
  await expect(card.getByText('ID とパスワードは、相談に書かず、サイトの窓に直接入れてください。')).toBeVisible()
  await expect(card.getByRole('button', { name: '窓を開いて見せる' })).toBeInViewport({ ratio: 1 })
  await card.screenshot({ path: test.info().outputPath('show-example.png') })
  // The admins were already asked by the AI: the member does not pass it on.
  await expect(card).toContainText('管理者にお願いしました。')
  // Only a read of the recording's state (seen) before any press.
  await expect(presses).toHaveText(['co-preview conv-preview {"kind":"get","cardId":"1"}'])
  await card.getByRole('button', { name: '窓を開いて見せる' }).click()
  await expect(card.getByRole('status')).toHaveText('窓で作業しています。終わったら［見せ終わった］を押してください。')
  await card.getByRole('button', { name: '見せ終わった' }).click()
  await expect(card).toContainText('「件名」に 値1 を入れた')
  await card.getByRole('button', { name: '消す' }).nth(1).click()
  await expect(card).not.toContainText('「件名」に 値1 を入れた')
  await card.getByRole('button', { name: '送る' }).click()
  await expect(card.getByRole('status')).toHaveText('送りました。AI が手順にまとめています。')
  await expect(presses).toHaveText([
    'co-preview conv-preview {"kind":"get","cardId":"1"}',
    'co-preview conv-preview {"kind":"start","host":"shop.example.test","cardId":"1"}',
    'co-preview conv-preview {"kind":"stop","cardId":"1"}',
    'co-preview conv-preview {"kind":"edit","cardId":"1","change":{"kind":"line","id":2}}',
    'co-preview conv-preview {"kind":"send","cardId":"1"}',
  ])
  expectNoPageErrors(state)
})

test('dropped after showing: the card says the site keeps what was done there, and that something was sent', async ({ page }) => {
  const state = await openPreview(page, 'show-example-card')
  const card = page.getByRole('group', { name: 'やって見せてください：shop.example.test' })
  await card.getByRole('button', { name: '窓を開いて見せる' }).click()
  await card.getByRole('button', { name: '見せ終わった' }).click()
  await card.getByRole('button', { name: '捨てる' }).click()
  await expect(card.getByRole('status')).toHaveText('やめました。AI には記録を渡していません。サイトでの操作は取り消されません。送る操作が1回ありました。サイトの一覧で確かめてください。')
  expectNoPageErrors(state)
})

test('dropping a recording that already ended in another window is not called dropped; ［やめる］ before showing speaks of no operation', async ({ page }) => {
  await openPreview(page, 'show-example-card', { ended: 'elsewhere' })
  const card = page.getByRole('group', { name: 'やって見せてください：shop.example.test' })
  await card.getByRole('button', { name: '窓を開いて見せる' }).click()
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(card.getByRole('alert')).toContainText('もう残っていません')
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(card.getByRole('status')).toHaveText('やめました。AI には記録を渡していません。')
})

test('while showing: the site\'s window comes back from the card, the consultation can be written in; a window that was closed (its recording gone) is not opened as if it recorded', async ({ page }) => {
  await openPreview(page, 'show-example-card')
  const card = page.getByRole('group', { name: 'やって見せてください：shop.example.test' })
  const opened = page.getByRole('list', { name: '受け取った押し' }).getByText('窓を開く co-preview shop.example.test')
  await card.getByRole('button', { name: '窓を開いて見せる' }).click()
  await expect(card).toContainText('この相談に書けます')
  await card.getByRole('button', { name: 'サイトの窓を開く' }).click()
  await expect(opened).toHaveCount(1)
  await expect(card.getByRole('button', { name: '見せ終わった' })).toBeVisible()

  await openPreview(page, 'show-example-card', { window: 'closed' })
  await card.getByRole('button', { name: '窓を開いて見せる' }).click()
  await card.getByRole('button', { name: 'サイトの窓を開く' }).click()
  await expect(card.getByRole('alert')).toContainText('もう残っていません')
  await expect(opened).toHaveCount(0)
  await expect(card.getByRole('button', { name: '見せ終わった' })).toHaveCount(0)
})

test('a recording started elsewhere (another consultation, Settings) is only said on this card: none of its buttons', async ({ page }) => {
  await openPreview(page, 'show-example-card', { elsewhere: '1' })
  const card = page.getByRole('group', { name: 'やって見せてください：shop.example.test' })
  await expect(card.getByRole('alert')).toContainText('ほかの相談か設定の画面で、見せている途中です')
  for (const name of ['見せ終わった', '送る', 'サイトの窓を開く']) await expect(card.getByRole('button', { name })).toHaveCount(0)
})

test('a window that stops every send: said not to be stopping while logging in, and 「押しても送られません」 only once it holds; never the ordinary window', async ({ page }) => {
  const state = await openPreview(page, 'show-example-card', { hold: 'login' })
  const presses = page.getByRole('list', { name: '受け取った押し' }).getByRole('listitem')
  const card = page.getByRole('group', { name: 'やって見せてください：shop.example.test' })
  await expect(card).not.toContainText('見せる作業は本当に送られます')
  await expect(card).not.toContainText('押しても送られません')
  await card.getByRole('button', { name: '窓を開いて見せる' }).click()
  await expect(card.getByRole('status')).toContainText('まだ止めていません。ログインだけしてください。')
  await expect(card).not.toContainText('押しても送られません')
  await card.screenshot({ path: test.info().outputPath('held-login.png') })
  await card.getByRole('button', { name: '見せ始める' }).click()
  // The promise never stands without which window it is of, and what it cannot stop.
  const said = card.getByRole('status')
  await expect(said).toContainText('題に「送る前に止めています」と出ている窓では、［申請する］などを押しても送られません。')
  await expect(said).toContainText('ほかの窓では、本当に送られます。')
  await expect(said).toContainText('止められないことがあります')
  await card.screenshot({ path: test.info().outputPath('held.png') })
  await card.getByRole('button', { name: '窓を前に出す' }).click()
  await expect(card.getByRole('button', { name: 'サイトの窓を開く' })).toHaveCount(0)
  await expect(presses).toHaveText([/"get"/, /"kind":"start".*"hold":true/, /"begin"/, /"front"/])
  // What main tells meanwhile is shown, and the showing goes on.
  await page.evaluate(() => (window as unknown as { told(n: string): void }).told('通信の一部を止めています。'))
  await expect(card.getByText('通信の一部を止めています。')).toBeVisible()
  await card.screenshot({ path: test.info().outputPath('held-told.png') })
  await expect(card.getByRole('button', { name: '見せ終わった' })).toBeEnabled()
  // The window went by itself: the promise goes with it, with no press.
  await page.evaluate(() => (window as unknown as { windowGone(): void }).windowGone())
  await expect(card).not.toContainText('押しても送られません')
  await expect(card.getByRole('alert')).toContainText('窓が閉じたので')
  expectNoPageErrors(state)
})
