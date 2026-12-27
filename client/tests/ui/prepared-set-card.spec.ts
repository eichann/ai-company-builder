// 「確かめて送る」 (src/features/chat/components/PreparedSetCard.tsx, tests/prepared-set-card-ui.tsx). Protects: what one
// press sends is what is drawn (each slot's hash as drawn, never a drifted one); nothing is said sent before the server
// says so; a `changed` answer or a lost one reads again and never presses again by itself; a set's change is shown whole.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview, pressMailSend } from './helpers'

const H = (c: string) => `sha256:${c.repeat(64)}`
const card = (page: Page) => page.getByRole('group', { name: 'AI が用意したものを、まとめて送ります' })
const pressed = async (page: Page) => ((await page.getByLabel('押した中身').textContent()) ?? '').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as unknown)

test('both drawn in the declared order, sent with one press carrying the set\'s hash and each slot\'s; 送りました only after the answer', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card')
  const c = card(page)
  const items = c.locator('[data-slot]')
  await expect(items).toHaveCount(2)
  await expect(items.nth(0)).toContainText('サンプルCRM：案件の欄を書き換える')
  await expect(items.nth(0)).toContainText('1,500,000')
  await expect(items.nth(1)).toContainText('本日はありがとうございました')
  // The mail's own buttons are not there: the one press is the set's.
  await expect(c.getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
  await expect(c.getByRole('button', { name: '直す' })).toHaveCount(0)
  await expect(c).not.toContainText('送りました')
  await expect(c).toContainText('この2件を、まとめて送ります')
  // Each row says whom and what, and stands open: nothing that goes is behind a press.
  await expect(items.nth(1).locator('summary').first()).toHaveText('2. 山田 太郎さんへのメール本日はありがとうございました')
  await expect(items.nth(1).getByText('お見積りは 1,500,000 円で進めます。')).toBeVisible()
  await expect(items.nth(1)).toContainText('yamada@kakuu.example')
  if (process.env.SET_CARD_SCREENSHOT) await c.screenshot({ path: process.env.SET_CARD_SCREENSHOT })
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expect(await pressed(page)).toEqual([{ hash: H('5'), slots: [{ slot: 'amount', hash: H('a') }, { slot: 'thanks', hash: H('b') }] }])
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  // What went is its one line; its text is one press away.
  await expect(c).toContainText('2件を送りました')
  await expect(items.nth(1).getByText('お見積りは 1,500,000 円で進めます。')).toBeHidden()
  await items.nth(1).locator('summary').first().click()
  await expect(items.nth(1).getByText('お見積りは 1,500,000 円で進めます。')).toBeVisible()
  expectNoPageErrors(state)
})

test('an item whose own content is not the one the set holds is never pressable: said, with only 読み直す', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'drift' })
  const c = card(page)
  await expect(c).toContainText('内容が変わったので、読み直しました。もう一度確かめてください')
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  await expect(c.getByRole('button', { name: '読み直す' })).toBeVisible()
  expect(await pressed(page)).toEqual([])
  expectNoPageErrors(state)
})

test('changed: read again and said; the next press is the person\'s own, never an automatic one', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'changed' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c).toContainText('内容が変わったので、読み直しました。もう一度確かめてください')
  await expect(c.getByRole('button', { name: '確かめて送る' })).toBeEnabled()
  expect(await pressed(page)).toHaveLength(1)
  await expect(c).not.toContainText('送りました')
  expectNoPageErrors(state)
})

test('an answer lost on the way: not known, read again; what the server holds is shown, nothing pressed again', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'lost' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c).toContainText('届いたか分かりません。いまの様子を読み直しています')
  await expect(c.locator('[data-slot="amount"] [data-slot-state="sent"]')).toBeVisible()
  await expect(c.locator('[data-slot="thanks"] [data-slot-state="unknown"]')).toBeVisible()
  // Nothing is left to press: the mail's outcome is the person's to answer on the mail itself.
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  expect(await pressed(page)).toHaveLength(1)
  expectNoPageErrors(state)
})

test('someone else\'s OK: the change says it waits, and the mail that rests on it says it goes after the OK, pressed again', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'waiting' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot="amount"]')).toContainText('ほかの人の OK を待っています')
  await expect(c.locator('[data-slot="thanks"]')).toContainText('ほかの人の OK が出てから送ります。OK が出たら、もう一度［確かめて送る］を押してください')
  expectNoPageErrors(state)
})

test('a mail that moves its record: said before the press, gone once it moved, and said when it went but the record stayed', async ({ page }) => {
  for (const [name, stays] of [['moves', false], ['stays', true]] as const) {
    const state = await openPreview(page, 'prepared-set-card', { case: name })
    const c = card(page)
    await expect(c.locator('[data-after-sent]')).toHaveText('送ると、「研修導入（架空商事）」を「お礼ずみ」に進めます。')
    await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
    await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
    await expect(c.locator('[data-after-sent]')).toHaveCount(0)
    await expect(c.locator('[data-not-moved]')).toHaveText(stays ? ['メールは送れましたが、「研修導入（架空商事）」はまだ進んでいません。記録の画面で［お礼を送った］を押してください。押せない時は、担当の人に頼んでください。'] : [])
    expectNoPageErrors(state)
  }
})

test('a change of many fields is shown whole: nothing of what goes is folded away', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'many' })
  const c = card(page)
  await expect(c.locator('[data-slot="amount"]')).toContainText('あと5')
  // Folded there is only what it rests on (根拠・前例), never a field that goes.
  await expect(c.locator('[data-slot="amount"] details details', { hasText: /まえ|あと|1,500,000/ })).toHaveCount(0)
  for (const i of [0, 1, 2, 3, 4, 5]) await expect(c.locator('[data-slot="amount"]').getByText(`あと${i}`)).toBeVisible()
  expectNoPageErrors(state)
})

test('a press out elsewhere: the button is off with when it may be pressed again, and ［読み直す］ shows what went', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'pressing' })
  const c = card(page)
  await expect(c).toContainText('いま送っています')
  // The button itself, not only not yet settled (aria-disabled).
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveJSProperty('disabled', true)
  await c.getByRole('button', { name: '読み直す' }).click()
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expect(await pressed(page)).toEqual([])
  expectNoPageErrors(state)
})

test('a refused mail: the press says it stopped, and the mail read back as ready still says why it did not go', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'refused' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  // One thing to do: the stop line points at the slot's own reason, never at something else (16段 4回目, 写真90).
  await expect(c.locator('[data-set-stopped]')).toHaveText('送れなかったものがあったので、そこで止めました。上の「送っていません」の理由のとおりにしてから、もう一度押してください。')
  await expect(c.locator('[data-slot="thanks"] [data-slot-state="not-sent"]')).toHaveText('送っていません：資料が変わりました。新しい PDF を確かめてから送ってください。')
  await expect(c.locator('[data-slot="amount"] [data-slot-state="sent"]')).toBeVisible()
  expectNoPageErrors(state)
})

test('a mail still marked 「要確認」: no place to fill it here, the button is off, and the mail\'s own card is named', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'marked' })
  const c = card(page)
  await expect(c.locator('[data-set-blocked]')).toContainText('「要確認」の印が残っています。メールのカードを開いて書き直してから')
  // Where it is fixed is reached from here, wherever the card stands (no 「下のカード」 on an approval or a closed task).
  await c.getByRole('button', { name: 'メールのカードを開く' }).click()
  await expect(page.locator('#opened')).toHaveText(/^mail:outbound_message-/)
  await expect(c.getByRole('textbox')).toHaveCount(0)
  // The button itself, not only not yet settled (aria-disabled).
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveJSProperty('disabled', true)
  expectNoPageErrors(state)
})

test('a mail whose file is gone: the button is off before any press, why is said, and the mail\'s own card is one press away', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'gonefile' })
  const c = card(page)
  await expect(c).toContainText('付けたファイルが、もうありません')
  await expect(c.getByRole('button', { name: '確かめて送る' })).toBeDisabled()
  await c.getByRole('button', { name: 'メールのカードを開く' }).click()
  await expect(page.getByLabel('開いたカード')).toContainText('outbound_message-0123456789abcdef')
  expect(await pressed(page)).toEqual([])
  expectNoPageErrors(state)
})

test('a first Slack message goes with the set in the one press, which names the colleague it shows', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'chatstart' })
  const c = card(page)
  await expect(c.locator('[data-slot="thanks"]')).toContainText('moriya@div.example')
  await expect(c.locator('[data-set-blocked]')).toHaveCount(0)
  await expect(c.locator('[data-slot="thanks"]')).not.toContainText('スレッド')
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expect(await pressed(page)).toEqual([{ hash: H('5'), slots: [{ slot: 'amount', hash: H('a') }, { slot: 'thanks', hash: H('b') }], recipientsShown: ['moriya@div.example'], earlierShown: null }])
  expectNoPageErrors(state)
})

test('a first Slack message with nobody readable in it: said, and the set cannot be pressed', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'chatnoone' })
  const c = card(page)
  await expect(c).toContainText('だれに送るかを読めないため、ここからは送れません。')
  // The button itself, not only not yet settled (aria-disabled).
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveJSProperty('disabled', true)
  expectNoPageErrors(state)
})

test('a new record like existing ones: the button is off and the request\'s own card is named for 同じ／別', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'similar' })
  const c = card(page)
  await expect(c.locator('[data-set-blocked]')).toContainText('似ている案件があります。承認のカードを開いて、同じか別かを選んでください。別なら、そこで［別の案件として作る］と［承認する］まで押してから')
  // The button itself, not only not yet settled (aria-disabled).
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveJSProperty('disabled', true)
  expectNoPageErrors(state)
})

test('every slot waits for someone else\'s OK: no button that would do nothing', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'allwait' })
  const c = card(page)
  await expect(c.locator('[data-slot-state="waiting"]')).toHaveCount(2)
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the AI marked the mail to await a reply: said on the card, and the press carries that day as the mail\'s card would', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'await' })
  const c = card(page)
  await expect(c.locator('[data-await-reply]')).toContainText('来なければ 1月7日')
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expect(await pressed(page)).toEqual([{ hash: H('5'), slots: [{ slot: 'amount', hash: H('a') }, { slot: 'thanks', hash: H('b') }], awaitReply: { until: '2099-01-07' } }])
  expectNoPageErrors(state)
})

test('what could not be confirmed stands once, above the set\'s button', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card')
  const c = card(page)
  await expect(c.getByRole('list', { name: '確かめられなかったこと' })).toContainText('次回の日程')
  await expect(c.getByText('次回の日程').filter({ visible: true })).toHaveCount(1)
  expectNoPageErrors(state)
})

test('［届いていなかった］ on a mail of unknown outcome reads the set again: the mail is ready to press', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'unknown' })
  const c = card(page)
  await expect(c.locator('[data-slot="thanks"] [data-slot-state="unknown"]')).toBeVisible()
  await c.getByRole('button', { name: '送られていなかった' }).click()
  await expect(c.locator('[data-slot="thanks"] [data-slot-state]')).toHaveCount(0)
  await expect(c.getByRole('button', { name: '確かめて送る' })).toBeVisible()
  expectNoPageErrors(state)
})

test('the outside refused the change: 送っていません with its words even if read back as not known, and what to do next when nothing is left to press', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'writefail' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot="amount"] [data-slot-state="not-sent"]')).toHaveText('送っていません：サンプルCRM が書き込みを断りました。')
  await expect(c.locator('[data-slot="thanks"] [data-slot-state="held"]')).toBeVisible()
  // Never 「AI にもう一度準備」 (what went would go twice); the way to the item that did not go is beside it.
  await expect(c.locator('[data-set-stopped]')).toHaveText('送れなかったものがあったので、そこで止めました。送れなかったものは、そのカードを開いて確かめてください。')
  await c.locator('[data-slot="amount"]').getByRole('button', { name: '承認のカードを開く' }).click()
  await expect(page.locator('#opened')).toHaveText(/^approval:approval-/)
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the member changed it themselves since: one calm line, nothing said to have stopped, the fields behind ［くわしく］', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'overtaken' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  const amount = c.locator('[data-slot="amount"]')
  await expect(amount.getByRole('status')).toHaveText('あなたが先に変えた内容のままにしました')
  await expect(amount).not.toContainText('今回はありません')
  await expect(c).not.toContainText('分かりません')
  await expect(c.locator('[data-set-stopped]')).toHaveCount(0)
  await expect(c).toContainText('1件を送りました')
  const detail = amount.getByText('あなたが先に変えた内容のまま：金額')
  await expect(detail).toBeHidden()
  if (process.env.SET_CARD_SCREENSHOT) await c.screenshot({ path: process.env.SET_CARD_SCREENSHOT })
  await amount.getByText('くわしく').click()
  await expect(detail).toBeVisible()
  expectNoPageErrors(state)
})

test('some of the change is left: the fields are named in one line, and the card never says all is sent', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'leftover' })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  const amount = c.locator('[data-slot="amount"]')
  await expect(amount.getByRole('status')).toHaveText('送っていません。残り：確度・受注予定日、ほか1つ')
  await expect(c).not.toContainText('件を送りました')
  // Its own line is all there is to do: no second line pointing at a card that is closed.
  await expect(c.locator('[data-set-stopped]')).toHaveCount(0)
  if (process.env.SET_CARD_SCREENSHOT) await c.screenshot({ path: process.env.SET_CARD_SCREENSHOT })
  await amount.getByText('くわしく').click()
  await expect(amount).toContainText('この案では変えていません：確度・受注予定日・次の一歩')
  expectNoPageErrors(state)
})

test('a mail in the set never reads itself on a change signal: only the set reads, against its own hashes', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card')
  const c = card(page)
  await expect(c.locator('[data-slot="thanks"]')).toContainText('本日はありがとうございました')
  const reads = page.getByLabel('メールを読んだ回数')
  await expect(reads).toHaveText('1')
  await page.evaluate(() => (window as unknown as { __recordsChanged: () => void }).__recordsChanged())
  await page.waitForTimeout(800)
  await expect(reads).toHaveText('1')
  expectNoPageErrors(state)
})

test('the set\'s read fails on the way: nothing is shown on the task, and the page does not break', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'noanswer' })
  await page.waitForTimeout(500)
  await expect(card(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a set that is over, or broken by a request taken back and a mail sent by hand, is not offered again when the record opens', async ({ page }) => {
  for (const kase of ['over', 'broken']) {
    const state = await openPreview(page, 'prepared-set-card', { case: kase })
    // Read through (the set and its items), then a moment for what it draws.
    await expect(page.locator('#approval-reads')).toHaveText('1')
    await page.waitForTimeout(200)
    await expect(page.locator('[data-prepared-set]')).toHaveCount(0)
    await expect(page.getByText('AI にもう一度準備')).toHaveCount(0)
    expectNoPageErrors(state)
  }
})

for (const why of ['consent', 'off']) test(`a Slack message of the set whose permission is missing or off (${why}): the way to Slack's settings is beside why it did not go`, async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: why })
  const c = card(page)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await c.locator('[data-slot="thanks"]').getByRole('button', { name: 'Slack の設定を開く' }).click()
  await expect(page.locator('#opened')).toHaveText('slack-settings')
  expectNoPageErrors(state)
})

test('an attached proposal is read in the card, without a press; the one press waits for its pages and names that file', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'file' })
  const c = card(page)
  const send = c.getByRole('button', { name: '確かめて送る' })
  await expect(c).toContainText('中身を読み込んでいます')
  await expect(send).toHaveAttribute('disabled', '')
  await page.evaluate(() => (window as unknown as { givePages: () => void }).givePages())
  const pages = c.getByRole('region', { name: '提案書（架空商事様）.pdfの中身（3ページ）' })
  await expect(pages.getByRole('img')).toHaveCount(3)
  // Pictures only: nothing in them can be pressed.
  await expect(pages.locator('a, button, iframe, object, embed')).toHaveCount(0)
  // The last page is reached by scrolling inside the card.
  await pages.getByRole('img', { name: '提案書（架空商事様）.pdfの3ページ目（全3ページ）' }).scrollIntoViewIfNeeded()
  await expect(pages.getByRole('img').nth(2)).toBeInViewport()
  // What the AI assumed stands open before the press.
  await expect(c.getByRole('list', { name: '確かめられなかったこと' })).toContainText('開始の時期（2月と想定しました）')
  if (process.env.SET_CARD_SCREENSHOT) await c.screenshot({ path: process.env.SET_CARD_SCREENSHOT })
  await pressMailSend(send)
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expect(await pressed(page)).toEqual([{ hash: H('5'), slots: [{ slot: 'amount', hash: H('a') }, { slot: 'thanks', hash: H('b') }], attachmentsShown: ['e'.repeat(64)] }])
  expectNoPageErrors(state)
})

test('a proposal whose pages cannot be shown keeps ［開いて確かめる］ and can be sent, as before', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'nofile' })
  const c = card(page)
  await expect(c).toContainText('中身をここに出せませんでした。「開いて確かめる」で見てください。')
  await expect(c.getByRole('button', { name: '提案書（架空商事様）.pdfを開いて確かめる' })).toBeEnabled()
  await expect(c.getByRole('button', { name: '確かめて送る' })).not.toHaveAttribute('disabled')
  expectNoPageErrors(state)
})

test('what was read is not the file that will be sent: nothing of it is shown and nothing can be sent, until it is read again and is', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'otherfile' })
  const c = card(page)
  await expect(c.getByRole('alert')).toContainText('送るファイルと同じ物か、確かめられませんでした。このままでは送れません。')
  await expect(c.getByRole('img', { name: /ページ目/ })).toHaveCount(0)
  await expect(c.getByRole('button', { name: '確かめて送る' })).toHaveAttribute('disabled', '')
  await c.getByRole('button', { name: '読み直す' }).click()
  await expect(c.getByRole('img', { name: /ページ目/ })).toHaveCount(3)
  await expect(c).toContainText('2ページ目は、空か、前のページと同じに見えます。')
  await expect(c.getByRole('button', { name: '確かめて送る' })).not.toHaveAttribute('disabled')
  expectNoPageErrors(state)
})

test('a change shows what it rests on, as its own card does: the meeting\'s quote under it without a press, once; where it was said is one press away', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card')
  const change = card(page).locator('[data-slot]').nth(0)
  await expect(change).toContainText('根拠：『金額は 150 万円で進めることになりました』（材料 1）')
  await expect(change.getByText('前例：なし')).toBeHidden()
  await expect(change.getByText('会議「研修導入のお打ち合わせ」の議事録から')).toBeHidden()
  await change.getByText(/^根拠：/).click()
  await expect(change.getByText('会議「研修導入のお打ち合わせ」の議事録から')).toBeVisible()
  expectNoPageErrors(state)
})

test('no mail in the set: said plainly, and only the change is pressed', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'nomail' })
  const c = card(page)
  await expect(c.locator('[data-slot-absent]')).toHaveText('2. この確かめで送るメールはありません')
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  expect(await pressed(page)).toEqual([{ hash: H('5'), slots: [{ slot: 'amount', hash: H('a') }, { slot: 'thanks', hash: null }] }])
  expectNoPageErrors(state)
})


test('the AI\'s 確かめる点 of what this set sends stand just above its press, once', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { points: 'own' })
  const c = card(page)
  const points = c.getByRole('region', { name: '確かめる点' })
  await expect(points).toContainText('人数は30名としました')
  await expect(page.getByText('人数は30名としました')).toHaveCount(1)
  await expect(page.getByRole('region', { name: 'AI が用意したもの', exact: true })).toBeVisible()
  const [box, button] = [await points.boundingBox(), await c.getByRole('button', { name: '確かめて送る' }).boundingBox()]
  expect(button!.y - (box!.y + box!.height)).toBeLessThan(48)
  if (process.env.SET_CARD_SCREENSHOT) await c.screenshot({ path: process.env.SET_CARD_SCREENSHOT })
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expectNoPageErrors(state)
})

test('the card says first which record it is of, and the day of the meeting it was made from only when that is known', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { points: 'none', about: '1' })
  const about = card(page).locator('[data-card-about]')
  await expect(about).toHaveText('案件：かくう運輸 業務の自動化12/22 の会議をもとに AI が用意しました')
  await expect(card(page).getByText('AI が用意', { exact: true })).toHaveCount(0)
  if (process.env.SET_ABOUT_SCREENSHOT) await page.screenshot({ path: process.env.SET_ABOUT_SCREENSHOT, fullPage: true })
  // Its meeting cannot be read, or its things name two: the record alone, no day made up.
  for (const unknown of ['nomeeting', 'two']) {
    await openPreview(page, 'prepared-set-card', { points: 'none', about: '1', [unknown]: '1' })
    await expect(card(page).getByRole('button', { name: '確かめて送る' })).toBeEnabled()
    await expect(about).toHaveText('案件：かくう運輸 業務の自動化')
    await expect(card(page).getByText('AI が用意', { exact: true })).toBeVisible()
  }
  expectNoPageErrors(state)
})

test('another preparation\'s 確かめる点 stay below, never beside this press; 「ありません」 is no box', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { points: 'other' })
  await expect(page.getByRole('region', { name: 'AI が用意したもの', exact: true })).toContainText('人数は30名としました')
  await expect(card(page)).not.toContainText('人数は30名')
  await openPreview(page, 'prepared-set-card', { points: 'none' })
  await expect(card(page).getByRole('button', { name: '確かめて送る' })).toBeEnabled()
  await expect(card(page).getByRole('region', { name: '確かめる点' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the mail says itself what it could not confirm: that list alone stands above the press, the AI\'s points stay below', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { points: 'own', unconfirmed: '1' })
  const c = card(page)
  await expect(c.getByRole('list', { name: '確かめられなかったこと' })).toHaveCount(1)
  await expect(c).not.toContainText('人数は30名')
  await expect(page.getByRole('region', { name: 'AI が用意したもの', exact: true })).toContainText('人数は30名としました')
  expectNoPageErrors(state)
})

test('the press waits while the points are read, but not for ever; not read is said, with the way to read again', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { points: 'slow' })
  const c = card(page)
  const button = c.getByRole('button', { name: '確かめて送る' })
  await expect(c).toContainText('確かめる点を読み込んでいます')
  // On screen, and past the moment the mail has to be in plain sight anyway: only the read keeps it off now.
  await button.scrollIntoViewIfNeeded()
  await page.waitForTimeout(2_500)
  await expect(c).toContainText('確かめる点を読み込んでいます')
  expect(await button.isDisabled()).toBe(true)
  await expect(c.locator('[data-points-unread]')).toBeVisible({ timeout: 10_000 })
  // The line above pushed it down.
  await button.scrollIntoViewIfNeeded()
  await expect(button).toBeEnabled()
  await openPreview(page, 'prepared-set-card', { points: 'unread' })
  await expect(c.locator('[data-points-unread]')).toContainText('読み込めませんでした')
  await c.getByRole('button', { name: '読み直す' }).click()
  await expect(c.getByRole('region', { name: '確かめる点' })).toContainText('人数は30名としました')
  expectNoPageErrors(state)
})

for (const [name, c, to] of [['a first Slack message', 'chatstart', ['moriya@div.example']], ['a mail', '', null]] as const) {
  test(`${name} not sent yet: its own page has the card that sends it, and it still says so once sent`, async ({ page }) => {
    const state = await openPreview(page, 'prepared-set-card', { page: 'draft', ...(c ? { case: c } : {}) })
    await pressMailSend(page.getByRole('button', { name: 'この内容で送る' }))
    await expect(page.getByRole('status')).toContainText('送りました。')
    expect(await pressed(page)).toEqual([{ id: 'outbound_message-0123456789abcdef', hash: H('b'), ...(to ? { recipientsShown: to } : {}) }])
    await expect(page.getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
    expectNoPageErrors(state)
  })
}

test('a message\'s own page: one that may not have arrived can be answered; one sent, or someone else\'s, has no sending card', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { page: 'unknown', case: 'chatstart' })
  await expect(page.getByRole('group', { name: 'Slack で送る文の下書き' })).toContainText('届いたか分かりません')
  for (const none of ['sent', 'others']) {
    await openPreview(page, 'prepared-set-card', { page: none, case: 'chatstart' })
    await expect(page.getByText('ページの中身')).toBeVisible()
    await page.waitForTimeout(500)
    await expect(page.getByRole('group')).toHaveCount(0)
  }
  expectNoPageErrors(state)
})

test('a message with something to look at before it: its own page has the way to the set where the send button was', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { page: 'first' })
  await expect(page.locator('[data-send-held="first"]')).toContainText('先に確かめる物があります。')
  await expect(page.getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
  // What the set cannot settle (a place marked 要確認) is still put right here.
  await expect(page.getByRole('button', { name: '直す' })).toBeEnabled()
  await page.getByRole('button', { name: 'まとめて確かめる' }).click()
  await expect(page.getByLabel('開いたカード')).toHaveText('record:deal-preview01')
  expectNoPageErrors(state)
})

test('a message that only waits for someone else\'s OK says whose, or 「ほかの人」 when no one person is asked', async ({ page }) => {
  for (const [waits, says] of [['森谷 舞', '森谷 舞さんの承認を待っています。'], ['', 'ほかの人の承認を待っています。']]) {
    await openPreview(page, 'prepared-set-card', { page: 'first', waits })
    await expect(page.locator('[data-send-held="first"]')).toContainText(says)
    await expect(page.getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
  }
})

test('a day to wait for that is past: the way to the mail\'s own card says to settle what is above it first', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'awaitpast' })
  await expect(card(page).locator('[data-await-reply]')).toContainText('待つときは、先に上の物を決めてから、メールのカードを開いて')
})

test('the 案 of the meeting stand ticked beside the set: the one press adds the ticked ones at the version shown, an unticked one is not named', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'homework' })
  const c = card(page)
  await page.evaluate(() => (window as unknown as { givePages: () => void }).givePages())
  const list = c.locator('[data-proposals]')
  await expect(list.getByRole('checkbox')).toHaveCount(3)
  for (const box of await list.getByRole('checkbox').all()) await expect(box).toBeChecked()
  await expect(list).toContainText('1/8 までに見積を送る佐藤 花さん・2027年1月8日まで')
  // Below what is sent, above the press.
  const [rows, box, button] = [await c.locator('ol').first().boundingBox(), await list.boundingBox(), await c.getByRole('button', { name: '確かめて送る' }).boundingBox()]
  expect(box!.y).toBeGreaterThanOrEqual(rows!.y + rows!.height - 1)
  expect(button!.y).toBeGreaterThan(box!.y + box!.height)
  await list.getByRole('checkbox', { name: /会場/ }).uncheck()
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expect((await pressed(page))[0]).toMatchObject({ adopt: [{ id: 'task-homework001', version: 2 }, { id: 'task-homework003', version: 4 }] })
  // Said only from the answer: how many were added, and which was not and why.
  await expect(c.locator('[data-adopted]')).toHaveText('やることに1件足しました。')
  await expect(c.locator('[data-not-adopted]')).toHaveText('「受講者の名簿をもらう」は、やることに足せませんでした。ほかの人が内容を変えました。案のまま残っています。')
  await c.getByRole('button', { name: '案を開く' }).click()
  await expect(page.getByLabel('開いたカード')).toHaveText('record:task-homework003\n')
  expectNoPageErrors(state)
})

test('nothing offered, or every 案 unticked: the press names none', async ({ page }) => {
  const state = await openPreview(page, 'prepared-set-card', { case: 'homework' })
  const c = card(page)
  await page.evaluate(() => (window as unknown as { givePages: () => void }).givePages())
  for (const box of await c.locator('[data-proposals]').getByRole('checkbox').all()) await box.uncheck()
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  expect((await pressed(page))[0]).not.toHaveProperty('adopt')
  await expect(c.locator('[data-adopted], [data-not-adopted]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a quote too long for its line stands open under the change: nothing of what it rests on is cut before the press', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { longquote: '1' })
  await expect(card(page).locator('blockquote')).toBeVisible()
  await expect(card(page).locator('blockquote')).toContainText('会場の費用は別に見積もる')
})

test('an 案 not added that is no longer one: its own reason, never 「案のまま残っています」 nor a way to it', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'homework', gone: '1' })
  const c = card(page)
  await page.evaluate(() => (window as unknown as { givePages: () => void }).givePages())
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-not-adopted]')).toHaveText('「受講者の名簿をもらう」は、やることに足せませんでした。この案は、もう足せない状態になっていました。やることの一覧で確かめてください。')
  await expect(c.getByRole('button', { name: '案を開く' })).toHaveCount(0)
})

test('the mail\'s own card, to mend it by hand, is one press away beside the send button until it went', async ({ page }) => {
  await openPreview(page, 'prepared-set-card')
  const c = card(page)
  await expect(c.getByRole('button', { name: 'メールのカードを開く' })).toHaveCount(1)
  await c.getByRole('button', { name: 'メールのカードを開く' }).click()
  await expect(page.getByLabel('開いたカード')).toHaveText(/^mail:/)
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-slot-state="sent"]')).toHaveCount(2)
  await expect(c.getByRole('button', { name: 'メールのカードを開く' })).toHaveCount(0)
})

test('a row folded by hand whose text changed is open again: the new text is never sent from behind a fold', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'changed', newtext: '1' })
  const c = card(page)
  const [first, mail] = [c.locator('[data-slot]').nth(0).locator('details').first(), c.locator('[data-slot="thanks"]')]
  await first.locator('summary').first().click()
  await mail.locator('summary').first().click()
  await expect(mail.getByText('お見積りは 1,500,000 円で進めます。')).toBeHidden()
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c).toContainText('内容が変わったので、読み直しました。もう一度確かめてください')
  await expect(mail.getByText('金額を直した新しい本文です。')).toBeVisible()
  // What did not change stays as the member left it.
  await expect(first).not.toHaveAttribute('open')
})

test('an 案 that was a やること already is not counted as added', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'homework', already: '1' })
  const c = card(page)
  await page.evaluate(() => (window as unknown as { givePages: () => void }).givePages())
  await pressMailSend(c.getByRole('button', { name: '確かめて送る' }))
  await expect(c.locator('[data-adopted]')).toHaveText('やることに1件足しました。')
  await expect(c.locator('[data-adopted-already]')).toHaveText('1件は、もうやることに入っていました。')
})

test('an 案 whose assignee cannot be named says so, and a due with a time is shown whole', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { case: 'homework', unnamed: '1' })
  await expect(card(page).locator('[data-proposals]')).toContainText('研修の会場を仮で押さえる担当の名前を読めません・2027年1月8日 17:00まで')
})

test('a change resting on nothing says both: no basis, no precedent', async ({ page }) => {
  await openPreview(page, 'prepared-set-card', { nobasis: '1' })
  await expect(card(page).getByText('前例：なし')).toBeVisible()
})
