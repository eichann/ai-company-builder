// 「ブラウザ操作を使う準備」 (tests/browser-pc-card-ui.tsx, client/shared/browser-pc-card.ts). Protects: nothing is registered
// or sent until the member presses; a PC usable at once goes on with the asked work by itself, once; one that waits for an
// administrator says so, sends nothing, and offers to go on once it is usable; a window whose presses main refuses says
// where to register and is no dead end.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const RESUME = '送信 ブラウザ操作の準備ができました。さっき止まったところから、頼んだ仕事の続きをお願いします。'
const at = (page: Page) => ({
  card: page.getByRole('group', { name: 'ブラウザ操作を使う準備' }),
  presses: page.getByRole('list', { name: '受け取った押し' }).getByRole('listitem'),
})
const comeBack = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })

test('one press registers this PC and the asked work goes on by itself, once', async ({ page }) => {
  const state = await openPreview(page, 'browser-pc-card')
  const { card, presses } = at(page)
  await expect(card).toContainText('「my-pc」という名前で登録します。')
  await expect(presses).toHaveCount(0)
  await card.screenshot({ path: test.info().outputPath('browser-pc.png') })
  await card.getByRole('button', { name: 'この PC を登録する' }).click()
  await expect(presses).toHaveText(['登録 co-preview my-pc', RESUME])
  await expect(card.getByRole('status')).toHaveText('続きを頼みました。')
  await comeBack(page)
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(presses).toHaveCount(2)
  expectNoPageErrors(state)
})

test('waiting for an administrator: nothing is sent; usable when the member comes back, ［続きを頼む］ sends it', async ({ page }) => {
  await openPreview(page, 'browser-pc-card', { role: 'member' })
  const { card, presses } = at(page)
  await card.getByRole('button', { name: 'この PC を登録する' }).click()
  await expect(card).toContainText('管理者の確認を待っています')
  await expect(card.getByRole('button')).toHaveCount(0)
  await page.evaluate(() => { (window as unknown as { pc: { state: string } }).pc.state = 'enabled' })
  await comeBack(page)
  const goOn = card.getByRole('button', { name: '続きを頼む' })
  await expect(goOn).toBeVisible()
  await expect(presses).toHaveText(['登録 co-preview my-pc'])
  await goOn.click()
  await expect(presses).toHaveText(['登録 co-preview my-pc', RESUME])
})

test('a consultation\'s own window: the card says where to register, and goes on when the member says it is done', async ({ page }) => {
  await openPreview(page, 'browser-pc-card', { window: 'other' })
  const { card, presses } = at(page)
  await expect(card).toContainText('メインの画面の「設定」›「ブラウザ操作」から')
  await expect(card.getByRole('button', { name: 'この PC を登録する' })).toHaveCount(0)
  await card.getByRole('button', { name: '登録したので、続きを頼む' }).click()
  await expect(presses).toHaveText([RESUME])
})

test('an AI that cannot operate a site: the card says which to choose and where', async ({ page }) => {
  await openPreview(page, 'browser-pc-card', { agent: 'Codex' })
  const { card, presses } = at(page)
  await expect(card).toContainText('この相談の AI（Codex）では、ブラウザ操作ができません')
  await expect(card).toContainText('「相談の設定（使う AI）」で Claude Code に替えると')
  await card.getByRole('button', { name: 'AI を替えたので、続きを頼む' }).click()
  await expect(presses).toHaveText([RESUME])
})
