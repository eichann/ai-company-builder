// The chat's mail card (tests/mail-draft-card-ui.tsx, outbound-mail.md). Protects: every
// recipient shows where its address came from; the card shows the whole mail, so ［この内容で送る］ on it is the one press,
// and the send carries exactly the hash of the version shown.
import { test, expect, type Locator, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview, pressMailSend } from './helpers'

const SHOWN_HASH = `sha256:${'a1'.repeat(32)}`

test('each recipient shows its source; everything that goes is on the card, and one press sends it with the hash shown', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  const to = card.getByRole('list', { name: '宛先' })
  await expect(card).toContainText('鈴木 一郎さん ほか3人へ、メールを送ります')
  await expect(to.getByRole('listitem')).toHaveText(['鈴木 一郎suzuki@a-corp.exampleはじめて送る相手', '山口 花子yamaguchi@a-corp.exampleはじめて送る相手'])
  const cc = card.getByRole('list', { name: 'CC' })
  // One typed in by hand says so where it stands; where the others came from is one press away.
  await expect(cc.getByRole('listitem')).toHaveText(['田中tanaka@div.example', 'partner@third.example（あなたが入力）はじめて送る相手'])
  const from = card.getByText('山口 花子 <yamaguchi@a-corp.example>（HubSpot の連絡先）')
  await expect(from).toBeHidden()
  await card.getByText('くわしく', { exact: true }).click()
  await expect(from).toBeVisible()
  await card.getByText('くわしく', { exact: true }).click()
  await expect(card).toContainText('本文にリンクが 1 つあります')
  // The link itself is named above the send button, not only counted.
  await expect(card.getByRole('list', { name: 'リンク' })).toHaveText('https://example.com/doc')
  await expect(card.getByLabel('本文')).toContainText('資料: https://example.com/doc')
  // No jargon on the card.
  await expect(card).not.toContainText('ハッシュ')
  await expect(card).not.toContainText('OAuth')

  await expect(card).toContainText('送ったメールは取り消せません。')
  // A draft without the AI's mark (made before it existed): 「返事を待つ」 offered, unticked; nothing waits.
  await expect(card.getByRole('checkbox', { name: /返事を待つ/ })).not.toBeChecked()
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  await expect(page.getByLabel('受け取った返事待ち')).toHaveText('null')
  await expect(card).toHaveAttribute('data-state', 'sent')
  await expect(card.getByRole('status')).toHaveText('メールを送りました。')
  await expect(card.getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
  await expect(card).not.toContainText('相手の返事を待っています')
  expectNoPageErrors(state)
})

test('「返事を待つ」: pre-ticked when the AI marked the mail, the day can be changed, and the send carries that day', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：お見積りのご送付' })
  const box = card.getByRole('checkbox', { name: /返事を待つ/ })
  await expect(box).toBeChecked()
  await expect(box).toHaveAccessibleName(/来なければ 1月7日（.）の朝に知らせる/)
  const day = card.getByLabel('知らせる日')
  await expect(day).toHaveValue('2099-01-07')
  await day.fill('2099-01-09')
  await expect(box).toHaveAccessibleName(/1月9日（.）の朝/)
  if (process.env.MAIL_CARD_SCREENSHOT) await card.screenshot({ path: process.env.MAIL_CARD_SCREENSHOT })
  // Unticked and ticked again: still the picked day.
  await box.uncheck()
  await expect(day).toHaveCount(0)
  await box.check()
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.getByLabel('受け取った返事待ち')).toHaveText('{"until":"2099-01-09"}')
  await expect(card).toContainText('相手の返事を待っています（来なければ 1月9日')
  expectNoPageErrors(state)
})

test('a mail on the same meeting already sent: the card shows who and when, and sends only with the reason written (「それでも送る」)', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：商談のお礼（2通目）' })
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  // The server said someone sent one: nothing went, the card shows it with a reason box.
  const earlier = card.getByRole('group', { name: '先に送られたメール' })
  await expect(earlier).toContainText('この会議のお礼メールは佐藤さんが 11/05 15:30 に送りました')
  await expect(card).toHaveAttribute('data-state', 'draft')
  const anyway = card.getByRole('button', { name: 'それでも送る' })
  await expect(anyway).toBeDisabled()
  // 送らない: back to the draft; the next press is told again.
  await card.getByRole('button', { name: '送らない' }).click()
  await expect(earlier).toHaveCount(0)
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await earlier.getByLabel('それでも送る理由').fill('先方の別の担当者にも送るため')
  await pressMailSend(anyway)
  await expect(page.getByLabel('受け取った理由')).toHaveText('先方の別の担当者にも送るため')
  await expect(card).toHaveAttribute('data-state', 'sent')
  await expect(card.getByRole('group', { name: '先に送られたメール' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('attached PDFs: each shown with its size, opened as stored, one taken off; the send names exactly those shown', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：提案書のご送付' })
  const files = card.getByRole('list', { name: '付いているファイル' })
  await expect(files.getByRole('listitem')).toHaveCount(2)
  await expect(files).toContainText('提案書（株式会社サンプル様）.pdf')
  await expect(files).toContainText('1.2 MB')
  await expect(files).toContainText('別紙_見積.pdf')
  await expect(files).toContainText('51 KB')
  // A file from a folder only some members read says so, on its own row alone.
  await expect(files.getByRole('listitem').filter({ hasText: '限られた人だけが見られる資料です' })).toHaveCount(1)
  await expect(files.getByRole('listitem').first()).toContainText('限られた人だけが見られる資料です')
  await card.getByRole('button', { name: '提案書（株式会社サンプル様）.pdfを開いて確かめる' }).click()
  await expect(page.getByLabel('開いたファイル')).toHaveText('c'.repeat(64))
  // Each file's pages in the card; the send waits for the last file's (`window.givePages()`).
  await expect(card.getByRole('region', { name: '提案書（株式会社サンプル様）.pdfの中身（1ページ）' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'この内容で送る' })).toHaveAttribute('disabled', '')
  await page.evaluate(() => (window as unknown as { givePages: () => void }).givePages())
  // The second file stands small; pressed, it is as large as the first.
  await card.getByRole('button', { name: '別紙_見積.pdfを大きく見る' }).click()
  await expect(card.getByRole('button', { name: '小さくする' })).toBeVisible()
  await expect(card.getByRole('region', { name: '別紙_見積.pdfの中身（1ページ）' })).toBeVisible()
  // Back from the edit form the files are read again, and the send waits again.
  const send = card.getByRole('button', { name: 'この内容で送る' })
  await expect(send).not.toHaveAttribute('disabled')
  await card.getByRole('button', { name: '直す' }).click()
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(send).toHaveAttribute('disabled', '')
  await page.evaluate(() => (window as unknown as { givePages: () => void }).givePages())
  await expect(send).not.toHaveAttribute('disabled')
  await card.getByRole('button', { name: '別紙_見積.pdfを外す' }).click()
  await expect(files.getByRole('listitem')).toHaveCount(1)
  await expect(card.getByRole('status')).toContainText('外しました')
  await expect(card.locator('[data-mail-to]')).toContainText('ファイル 1 つ')
  await expect(page.getByLabel('受け取ったファイル')).toHaveCount(0)
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.getByLabel('受け取った印')).toHaveText(`sha256:${'f1'.repeat(32)}`)
  await expect(page.getByLabel('受け取ったファイル')).toHaveText(JSON.stringify(['c'.repeat(64)]))
  await expect(card).toHaveAttribute('data-state', 'sent')
  await expect(card).not.toContainText('ハッシュ')
  expectNoPageErrors(state)
})

test('a file whose copy the server removed (a draft unchanged for 90 days): the server\'s reason is shown, it cannot be opened or sent, only taken off', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：以前の資料のお送り', exact: true })
  const files = card.getByRole('list', { name: '付いているファイル' })
  await expect(files).toContainText('古い提案書.pdf')
  await expect(files).toContainText('下書きが90日変わらなかったためサーバーから消しました。送るときは、もう一度付けてください。')
  await expect(card.getByRole('button', { name: '古い提案書.pdfを開いて確かめる' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '古い提案書.pdfを外す' })).toBeEnabled()
  await expect(card.getByRole('button', { name: 'この内容で送る' })).toHaveAttribute('disabled', '')
  // A card drawn before the copy was removed: the send is refused (nothing sent) and the card reads the draft again.
  const stale = page.getByRole('group', { name: 'メール：以前の資料のお送り（開いたまま）' })
  await pressMailSend(stale.getByRole('button', { name: 'この内容で送る' }))
  await expect(stale.getByRole('list', { name: '付いているファイル' })).toContainText('下書きが90日変わらなかった')
  await expect(stale.getByRole('button', { name: '古い提案書.pdfを開いて確かめる' })).toHaveCount(0)
  await expect(stale.getByRole('button', { name: 'この内容で送る' })).toHaveAttribute('disabled', '')
  // And one whose 「開いて確かめる」 finds the copy gone: told why, read again, no send offered.
  const openedStale = page.getByRole('group', { name: 'メール：以前の資料のお送り（開こうとした）' })
  await openedStale.getByRole('button', { name: '古い提案書.pdfを開いて確かめる' }).click()
  await expect(openedStale.getByRole('status')).toContainText('下書きが90日変わらなかった')
  await expect(openedStale.getByRole('button', { name: '古い提案書.pdfを開いて確かめる' })).toHaveCount(0)
  await expect(openedStale.getByRole('button', { name: 'この内容で送る' })).toHaveAttribute('disabled', '')
  expectNoPageErrors(state)
})

test('a send refused for want of 受信を読む: one press on the card asks for that permission, and the settings directions are not said beside it', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { noread: 'inbox' })
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(card).toContainText('返事の宛先を確かめるには、Google で「受信を読む」の許可が要ります。何も送っていません。')
  await expect(card).not.toContainText('受信を読む許可も足す')
  await card.getByRole('button', { name: '受信を読むことを許可する' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-asked-features', 'inbox')
  await expect(card).toContainText('許可したら、もう一度送るボタンを押してください。')
  expectNoPageErrors(state)
})

test('drawn outside its consultation (とまり\'s 「頼んだこと」): the draft as the server holds it now; a refused press reads it again', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { mirrored: '1' })
  const list = page.getByRole('region', { name: '頼んだことのカード' })
  // The history kept 下書き; sent or thrown away in the consultation since: over, so not in the list.
  const here = list.getByRole('group', { name: 'メール：これから捨てるお礼' })
  await expect(here).toHaveAttribute('data-state', 'draft')
  await expect(list.getByText('下書きを読み込んでいます...')).toHaveCount(0)
  await expect(list.getByRole('group', { name: 'メール：お見積りのご送付' })).toHaveCount(0)
  await expect(list.getByRole('group', { name: 'メール：捨てたお礼' })).toHaveCount(0)
  // Thrown away here: it leaves at once.
  await here.getByRole('button', { name: '捨てる' }).click()
  await expect(here).toHaveCount(0)
  // Read as a draft, sent elsewhere before this press arrived: the server refuses, the card reads it again — 送りました.
  const raced = list.getByRole('group', { name: 'メール：本日はありがとうございました' })
  await pressMailSend(raced.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  await expect(raced).toHaveAttribute('data-state', 'sent')
  await expect(raced.getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
  // Not a mirrorable kind: nothing drawn.
  await expect(list.locator('[data-not-mirrorable]')).toBeEmpty()
  expectNoPageErrors(state)
})

test('a colleague\'s Slack reply whose result is unknown, opened read-only: not 「あなたとして」, no thread to check, no 送られていた／送られていなかった', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.locator('[role="group"][data-state="unknown"]').filter({ hasText: '承知しました。明日までにお送りします。' })
  await expect(card).toContainText('元の Slack のスレッドへの、ほかの人の返事です。')
  await expect(card).not.toContainText('あなたとして')
  await expect(card).toContainText('届いたか分かりません（送った人が確かめます）。')
  await expect(card).not.toContainText('Gmail')
  await expect(card.getByRole('button', { name: '送られていた' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: '送られていなかった' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the member\'s own unknown mail on a card stored before the server said whose it is: still theirs to answer', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：前に保存したカード' })
  await expect(card).toContainText('Gmail の送信済みを確かめてください')
  await expect(card.getByRole('button', { name: '送られていた' })).toHaveCount(1)
  expectNoPageErrors(state)
})

test('調べたことはカードに一行で出る（開くと同じ数の一覧）、送るのは1回の押しのまま — the basis line, and no extra press to send', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  await expect(card.locator('[data-basis-left-out]')).toHaveText('書かなかったこと：値引きの上限（社内の決まり）')
  const line = card.locator('[data-basis] > p')
  await expect(line).toHaveText('調べたこと：案件1・やること2　確かめられなかったこと1・書かなかったこと1')
  // Closed until someone opens it; the list holds exactly what the line counts.
  const list = card.getByRole('list', { name: '調べた記録' })
  await expect(list).toBeHidden()
  await card.getByText('くわしく', { exact: true }).click()
  await expect(list.getByRole('listitem')).toHaveCount(5)
  await expect(list).toContainText('案件：A社 導入案件')
  // What could not be confirmed stands beside the send button, not said again on the card.
  await expect(card.locator('[data-basis-care]')).toHaveCount(0)
  await expect(list).toContainText('書かなかったこと：値引きの上限（社内の決まり）')
  // Nothing of it is in the mail.
  await expect(card.getByLabel('本文')).not.toContainText('値引き')
  // One press sends it, as for a card without the line.
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  expectNoPageErrors(state)
})

test('確かめられなかったこと stand open above the send button, what is written in the mail first, and add no press', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { guessed: '1' })
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  // Nothing was clicked: every line is there, the one about the mail's 資料 first.
  const items = card.getByRole('list', { name: '確かめられなかったこと' }).getByRole('listitem')
  await expect(items).toHaveText(['資料の版が最新か', '次回の日程（まだ決まっていない）', '先方の部署名（「人事部」は推測）'])
  for (const item of await items.all()) await expect(item).toBeVisible()
  const send = card.getByRole('button', { name: 'この内容で送る' })
  const [last, button] = [await items.last().boundingBox(), await send.boundingBox()]
  expect(last!.y + last!.height).toBeLessThan(button!.y)
  await pressMailSend(send)
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  // Sent: behind ［くわしく］.
  await expect(card.locator('[data-unconfirmed]')).toHaveCount(0)
  await expect(card.locator('[data-basis]')).toContainText('確かめられなかったこと3')
  expectNoPageErrors(state)
})

test('「（要確認：…）」 left by the AI: a box where it stands; filled in there, the send carries that text', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { unfilled: '1' })
  const card = page.getByRole('group', { name: 'メール：次回のお打ち合わせ' })
  await expect(card).toContainText('「要確認」の印が 2 つ残っています（日時、お時間）')
  await card.getByLabel('要確認の所：日時').fill('1月9日 14時')
  await expect(card).toContainText('1 つ残っています（お時間）')
  await card.getByLabel('要確認の所：お時間').fill('30分')
  await expect(card).not.toContainText('の印が')
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.getByLabel('受け取った理由')).toHaveText(/^印なし .*次回は1月9日 14時に、30分ほどいただけますでしょうか。/s)
  await expect(page.getByLabel('受け取った印')).toHaveText(`sha256:${'e5'.repeat(32)}`)
  await expect(card).toHaveAttribute('data-state', 'sent')
  expectNoPageErrors(state)
})

test('「（要確認：…）」 still there: the send press asks once more and sends nothing; only 「残したまま送る」 sends it', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { unfilled: '1' })
  const card = page.getByRole('group', { name: 'メール：次回のお打ち合わせ' })
  // A double click never gets past the question.
  await card.getByRole('button', { name: 'この内容で送る' }).dblclick()
  await expect(page.getByLabel('受け取った印')).toHaveCount(0)
  await expect(card).toHaveAttribute('data-state', 'draft')
  await expect(card.getByRole('alert')).toContainText('も相手に届きます')
  await card.getByRole('button', { name: '欄に入れる' }).click()
  await expect(card.getByLabel('要確認の所：日時')).toBeFocused()
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(card.getByRole('alert')).toContainText('も相手に届きます')
  await pressMailSend(card.getByRole('button', { name: '印を残したまま送る' }))
  await expect(page.getByLabel('受け取った理由')).toHaveText(/^残したまま .*（要確認：日時）/s)
  await expect(card).toHaveAttribute('data-state', 'sent')
  expectNoPageErrors(state)
})

test('a double click never sends a text that has just replaced the one read: the change is said, and a fresh press sends the new one', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { changed: '1' })
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  const send = card.getByRole('button', { name: 'この内容で送る' })
  await send.scrollIntoViewIfNeeded()
  await expect(send).toBeEnabled()
  // Slower than the refusal, so the second click finds the new text's button.
  await send.dblclick({ delay: 60 })
  await expect(card.getByLabel('本文')).toContainText('AI が書き直した本文です。')
  await expect(card.getByRole('status')).toContainText('新しい内容を出しました。まだ送っていません。')
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  // Separate clicks at once are no better, and the line stays.
  await send.dispatchEvent('click', { detail: 1 })
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  await expect(card.getByRole('status')).toContainText('まだ送っていません。')
  await expect(card).toHaveAttribute('data-state', 'draft')
  await pressMailSend(send)
  await expect(page.getByLabel('受け取った印')).toHaveText(`sha256:${'d9'.repeat(32)}`)
  await expect(card).toHaveAttribute('data-state', 'sent')
  expectNoPageErrors(state)
})

test('a held Enter that reaches the send button sends nothing; a fresh Enter does', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  const send = card.getByRole('button', { name: 'この内容で送る' })
  await send.scrollIntoViewIfNeeded()
  await expect(send).toBeEnabled()
  await page.locator('body').press('Shift')
  await page.keyboard.down('Enter')
  await send.focus()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(page.getByLabel('受け取った印')).toHaveCount(0)
  await send.press('Enter')
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  expectNoPageErrors(state)
})

test('a text longer than its box says there is more below, and that its end was reached', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { long: '1' })
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  await expect(card).toContainText('本文にはまだ続きがあります。')
  await card.getByLabel('本文').evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(card).toContainText('本文はここまでです。')
  await expect(card).not.toContainText('まだ続きがあります')
  // A short one says neither.
  await expect(page.getByRole('group', { name: 'メール：お見積りのご送付' })).not.toContainText('本文はここまで')
  expectNoPageErrors(state)
})

test('a low window with the chat at its bottom: whom it goes to, the first-time marks and the files stand with the send button', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 240 })
  const state = await openPreview(page, 'mail-draft-card', { long: '1' })
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  const send = card.getByRole('button', { name: 'この内容で送る' })
  const line = card.locator('[data-mail-to]')
  // As a chat that scrolled to its end: the button at the bottom edge, the card's own recipients above the window.
  await send.evaluate(el => el.scrollIntoView({ block: 'end' }))
  await expect(card.getByRole('list', { name: '宛先' })).not.toBeInViewport()
  await expect(line).toBeVisible()
  await send.evaluate(el => el.scrollIntoView({ block: 'end' }))
  await expect(line).toBeInViewport({ ratio: 0.95 })
  await expect(line).toHaveText('送る相手：鈴木 一郎 <suzuki@a-corp.example>（はじめて）、山口 花子 <yamaguchi@a-corp.example>（はじめて） ほか 2 人（はじめて 1 人）')
  await expect(send).toHaveAccessibleDescription(/鈴木 一郎/)
  // The button alone in view, its line above the edge: a press is told, nothing goes.
  await send.evaluate(el => el.scrollIntoView({ block: 'start' }))
  await expect(line).not.toBeInViewport()
  await page.waitForTimeout(1500)
  await send.dispatchEvent('click', { detail: 1 })
  await expect(card.getByRole('status')).toContainText('まだ送っていません')
  await expect(page.getByLabel('受け取った印')).toHaveCount(0)
  await send.evaluate(el => el.scrollIntoView({ block: 'end' }))
  await expect(send).toBeEnabled()
  await send.click()
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  // The files are counted there too; a Slack reply says its thread.
  await expect(page.getByRole('group', { name: 'メール：提案書のご送付' }).locator('[data-mail-to]')).toContainText('ファイル 2 つ')
  expectNoPageErrors(state)
})

test('the recipient changed since the card was drawn: said as that, and the new one stands with the button', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { changed: 'to' })
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(card.getByRole('status')).toContainText('宛先が変わったので、新しい宛先と内容を出しました。まだ送っていません。')
  await expect(card.getByRole('list', { name: '宛先' })).toHaveText('井上 健inoue@other.exampleはじめて送る相手')
  await expect(card).toHaveAttribute('data-state', 'draft')
  expectNoPageErrors(state)
})

test('time behind another window or a dialog is not time read, and a press there sends nothing', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  const send = card.getByRole('button', { name: 'この内容で送る' })
  const front = (yes: boolean) => page.evaluate(v => { document.hasFocus = () => v }, yes)
  const cover = (yes: boolean) => page.evaluate(v => {
    document.getElementById('cover')?.remove()
    if (v) document.body.insertAdjacentHTML('beforeend', '<div id="cover" style="position:fixed;inset:0;z-index:9999"></div>')
  }, yes)
  await front(false)
  await send.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(1500)
  await expect(send).toHaveAttribute('aria-disabled', 'true')
  await cover(true)
  await front(true)
  await page.waitForTimeout(1500)
  await expect(send).toHaveAttribute('aria-disabled', 'true')
  await cover(false)
  await expect(send).not.toHaveAttribute('aria-disabled')
  // Read, then covered or behind another window at the press.
  for (const hide of [() => cover(true), () => front(false)]) {
    await hide()
    await send.dispatchEvent('click', { detail: 1 })
    await expect(card.getByRole('status')).toContainText('まだ送っていません')
    await expect(page.getByLabel('受け取った印')).toHaveCount(0)
    await cover(false)
    await front(true)
  }
  await send.click()
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  expectNoPageErrors(state)
})

test('a text that grows inside its box (a mark filled in) is measured again', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { long: '1' })
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  const body = card.getByLabel('本文')
  await body.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(card).toContainText('本文はここまでです。')
  // The box is at its full height already: only its text gets longer.
  await body.evaluate(el => { (el.firstElementChild as HTMLElement).style.minHeight = '3000px' })
  await expect(card).toContainText('本文にはまだ続きがあります。')
  expectNoPageErrors(state)
})

// A card left open while the draft changes elsewhere (`?follow`): it shows the draft as it is now, and what the member typed is theirs.
type Follow = { change: (fields: object, signal?: boolean) => void; signal: () => void; readsOf: () => number }
const change = (page: Page, fields: object, signal = true) => page.evaluate(([f, s]) => (window as unknown as Follow).change(f as object, s as boolean), [fields, signal] as const)
const readsOf = (page: Page) => page.evaluate(() => (window as unknown as Follow).readsOf())
const NEW_BODY = { body: '鈴木様\n\nAI が書き直した本文です。\n' }
const SEE = '新しい下書きを見る（書きかけの文は消えます）'

test('the AI changes the draft while its card is open: the new text stands there and is said, and one press sends exactly it', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { follow: '1' })
  const card = page.getByRole('group', { name: 'メール：見積の件' })
  await expect(card).toContainText('合計は')
  await change(page, { ...NEW_BODY, lastChangedBy: 'human' })
  await expect(card).toContainText('下書きが変わったので、新しい内容を出しました。')
  await change(page, { ...NEW_BODY, body: `${NEW_BODY.body}追伸です。\n`, lastChangedBy: 'ai' })
  await expect(card).toContainText('追伸です。')
  await expect(card).toContainText('AI が下書きを直したので、新しい内容を出しました。')
  const send = card.getByRole('button', { name: 'この内容で送る' })
  await expect(send).not.toHaveAttribute('aria-disabled', 'true')
  await send.click()
  await expect(page.getByLabel('受け取った印')).toHaveText(`sha256:${'4'.repeat(64)}`)
  expectNoPageErrors(state)
})

test('the draft changed before the card was opened, or while it was put away: opening it reads it again', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { follow: 'prepared' })
  const card = page.getByRole('group', { name: 'メール：見積の件' })
  await expect(card).toContainText('合計は')
  const putAway = page.getByRole('button', { name: '片付ける／出す' })
  await putAway.click()
  await expect(card).toBeHidden()
  await page.waitForTimeout(300)
  const before = await readsOf(page)
  // Heard while away: nothing is read until it is on screen.
  await change(page, NEW_BODY)
  await page.waitForTimeout(300)
  expect(await readsOf(page)).toBe(before)
  await putAway.click()
  await expect(card).toContainText('AI が書き直した本文です。')
  // No signal came at all: opening is enough.
  await putAway.click()
  await expect(card).toBeHidden()
  await change(page, { body: '合図の無い直しです。' }, false)
  await putAway.click()
  await expect(card).toContainText('合図の無い直しです。')
  expectNoPageErrors(state)
})

test('the consultation\'s card, drawn from what its history kept, is read as it opens', async ({ page }) => {
  await openPreview(page, 'mail-draft-card', { follow: '1' })
  await expect.poll(() => readsOf(page)).toBe(1)
})

for (const [where, open] of [
  ['a filled place', async (card: Locator) => { const box = card.locator('input[data-unfilled]').first(); await box.fill('123万円'); return box }],
  ['the edit form', async (card: Locator) => { await card.getByRole('button', { name: '直す' }).click(); const box = card.getByRole('textbox', { name: '本文' }); await box.fill('私が書いている文です。'); return box }],
  ['the reply box', async (card: Locator) => { const box = card.locator('textarea'); await box.fill('私が書いている文です。'); return box }],
] as const) {
  test(`what the member typed in ${where} stays when the AI changes the draft; the new one is shown when they ask`, async ({ page }) => {
    const state = await openPreview(page, 'mail-draft-card', { follow: where === 'the reply box' ? 'reply' : '1' })
    const card = page.getByRole('group', { name: 'メール：見積の件' })
    await expect(card).toBeVisible()
    const box = await open(card)
    const typed = await box.inputValue()
    const action = card.locator('[data-card-actions] button').first()
    const top = () => action.evaluate(el => el.getBoundingClientRect().top - el.closest('[role="group"]')!.getBoundingClientRect().top)
    const before = await top()
    await change(page, NEW_BODY)
    await expect(card).toContainText('AI が下書きを直しました。書きかけの文は残しています。')
    // On a line of its own under the buttons: the one about to be pressed stays where it was.
    expect(await top()).toBe(before)
    await expect(box).toHaveValue(typed)
    if (where === 'the edit form') {
      await card.getByRole('button', { name: '保存する' }).click()
      await expect(card).toContainText('ほかの変更が先にありました')
      await expect(box).toHaveValue(typed)
    }
    await card.getByRole('button', { name: SEE }).click()
    if (where === 'the reply box') await expect(box).toHaveValue(NEW_BODY.body)
    else await expect(card).toContainText('AI が書き直した本文です。')
    await expect(card.getByRole('button', { name: SEE })).toHaveCount(0)
    await expect(page.getByLabel('受け取った印')).toHaveCount(0)
    expectNoPageErrors(state)
  })
}

test('a place filled in and sent on a draft that changed unheard: nothing goes, what was typed stays, the change is said', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { follow: '1' })
  const card = page.getByRole('group', { name: 'メール：見積の件' })
  const box = card.locator('input[data-unfilled]').first()
  await box.fill('123万円')
  await change(page, NEW_BODY, false)
  const send = card.getByRole('button', { name: 'この内容で送る' })
  await expect(send).not.toHaveAttribute('aria-disabled', 'true')
  await send.click()
  await expect(card).toContainText('書きかけの文は残しています')
  await expect(box).toHaveValue('123万円')
  await expect(page.getByLabel('受け取った印')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('only the files changed: said, what is typed stays and is saved on the version of now', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { follow: '1' })
  const card = page.getByRole('group', { name: 'メール：見積の件' })
  const box = card.locator('input[data-unfilled]').first()
  await box.fill('123万円')
  await change(page, { attachments: [{ name: '見積書.pdf', size: 900, sha256: 'a'.repeat(64), bytesDeleted: false }] })
  await expect(card).toContainText('見積書.pdf')
  await expect(card).toContainText('付いているファイルが変わりました。確かめてください。')
  const send = card.getByRole('button', { name: 'この内容で送る' })
  await expect(send).not.toHaveAttribute('aria-disabled', 'true')
  await send.click()
  await expect(page.getByLabel('受け取った印')).toHaveText(`sha256:${'e6'.repeat(32)}`)
  expectNoPageErrors(state)
})

test('a reading that answers after the mail was sent here does not bring the draft back', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { follow: 'reply' })
  const card = page.getByRole('group', { name: 'メール：見積の件' })
  await expect(card).toBeVisible()
  await page.evaluate(() => { const w = window as unknown as Follow & { hold: () => void }; w.hold(); w.signal() })
  await pressMailSend(card.getByRole('button', { name: '送る', exact: true }))
  await expect(card).toHaveAttribute('data-state', 'sent')
  await page.evaluate(() => (window as unknown as { letGo: () => void }).letGo())
  await page.waitForTimeout(300)
  await expect(card).toHaveAttribute('data-state', 'sent')
  expectNoPageErrors(state)
})

test('only the recipient changed: said, and asking for the new draft drops what was filled in, as its button says', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { follow: '1' })
  const card = page.getByRole('group', { name: 'メール：見積の件' })
  const box = card.locator('input[data-unfilled]').first()
  await box.fill('123万円')
  await change(page, { to: [{ ref: `r${'8'.repeat(24)}`, email: 'inoue@other.example', name: '井上 健', source: 'thread', firstTime: true }] })
  await card.getByRole('button', { name: SEE }).click()
  await expect(card.getByRole('list', { name: '宛先' })).toContainText('井上 健')
  await expect(box).toHaveValue('')
  expectNoPageErrors(state)
})

const QUOTE = (n: string) => ({ attachments: [{ name: '見積書.pdf', size: 900, sha256: n.repeat(64), bytesDeleted: false, record: { id: 'deal-0123456789', plugin: 'sample-flow', document: 'quote', digest: n.repeat(64), ...(n === 'a' ? {} : { changed: true }) } }] })
const RECORD_SAID = 'この下書きを書いたあとに記録が変わり、PDF を作り直しました。'

test('the quote is made again while the edit form is open: said in the form before anything is saved, once, with nothing to take off there', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { follow: '1' })
  const card = page.getByRole('group', { name: 'メール：見積の件' })
  await change(page, QUOTE('a'))
  await expect(card).toContainText('付いているファイルが変わりました')
  await card.getByRole('button', { name: '直す' }).click()
  await expect(card.getByRole('list', { name: '付いているファイル' })).toContainText('見積書.pdf')
  await expect(card.getByRole('button', { name: /外す/ })).toHaveCount(0)
  await change(page, QUOTE('b'))
  await expect(card).toContainText(RECORD_SAID)
  await expect(card.getByRole('button', { name: '保存する' })).toBeVisible()
  await expect(card).not.toContainText('付いているファイルが変わりました')
  expectNoPageErrors(state)
})

for (const [where, follow] of [['a filled place', '1'], ['the reply box', 'reply']] as const) {
  test(`［やめる］ in the edit form, the draft changed meanwhile: what was typed in ${where} is still there, and the new one is one press away`, async ({ page }) => {
    const state = await openPreview(page, 'mail-draft-card', { follow })
    const card = page.getByRole('group', { name: 'メール：見積の件' })
    const box = follow === '1' ? card.locator('input[data-unfilled]').first() : card.getByRole('textbox')
    await box.fill('123万円')
    await card.getByRole('button', { name: follow === '1' ? '直す' : /宛先/ }).click()
    await change(page, NEW_BODY)
    await expect(card.getByRole('button', { name: SEE })).toBeVisible()
    await card.getByRole('button', { name: 'やめる' }).click()
    await expect(box).toHaveValue('123万円')
    // Below the send button, so its coming never moves that button.
    const send = await card.locator('[data-mail-send]').boundingBox()
    const see = await card.getByRole('button', { name: SEE }).boundingBox()
    expect(see!.y).toBeGreaterThan(send!.y + send!.height)
    await card.getByRole('button', { name: SEE }).click()
    await expect(card.getByRole('button', { name: SEE })).toHaveCount(0)
    expectNoPageErrors(state)
  })
}

for (const [why, says] of [['consent', '「返事を送る許可」が要ります'], ['off', '許可をオフにしています']] as const) test(`a Slack send whose permission is missing or off (${why}): nothing sent, said with the way to Slack's settings beside it`, async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { slack: why })
  const card = page.locator('[role="group"][data-state="draft"]')
  await expect(card.getByRole('button', { name: 'Slack の設定を開く' })).toHaveCount(0)
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(card).toContainText(says)
  await card.getByRole('button', { name: 'Slack の設定を開く' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-slack-settings', 'opened')
  expectNoPageErrors(state)
})

test('a first Slack message to a colleague: whom it goes to is shown, no thread is named, and one press sends it naming them', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { slack: 'start' })
  const card = page.getByRole('group', { name: 'Slack で送る文の下書き' })
  await expect(card.getByRole('list', { name: '宛先' })).toHaveText('森谷 舞moriya@div.example')
  await expect(card).toContainText('森谷 舞さんへ、Slack で送ります')
  await expect(card).not.toContainText('スレッド')
  await expect(card).not.toContainText('返')
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.getByLabel('受け取ったファイル')).toHaveText('["moriya@div.example"]')
  await expect(page.locator('[role="group"][data-state="sent"]')).toContainText('Slack で送りました。')
  expectNoPageErrors(state)
})

test('an earlier message to the same colleague stands above the button, with its card; one press still sends, saying which was shown', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { slack: 'earlier' })
  const card = page.getByRole('group', { name: 'Slack で送る文の下書き' })
  await expect(card.locator('[data-earlier-to-same]')).toContainText('11/04 10:05 に、この件で同じ相手へ送っています')
  await expect(card.getByRole('textbox')).toHaveCount(0)
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.locator('[role="group"][data-state="sent"]')).toContainText('Slack で送りました。')
  await expect(page.getByLabel('受け取った理由')).toHaveText('"send-1"')
  expectNoPageErrors(state)
})

test('one that went meanwhile: the press stops with it on the card, and the next press sends', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { slack: 'late' })
  const card = page.getByRole('group', { name: 'Slack で送る文の下書き' })
  await expect(card.locator('[data-earlier-to-same]')).toHaveCount(0)
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(card.locator('[data-earlier-to-same]')).toBeVisible()
  await expect(card).toContainText('何も送っていません')
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.locator('[role="group"][data-state="sent"]')).toContainText('Slack で送りました。')
  await expect(page.getByLabel('受け取った理由')).toHaveText('"send-2"')
  expectNoPageErrors(state)
})

test('a first Slack message whose colleague cannot be read: said, and it cannot be sent', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { slack: 'noone' })
  const card = page.getByRole('group', { name: 'Slack で送る文の下書き' })
  await expect(card).toContainText('だれに送るかを読めないため、ここからは送れません。')
  // The button itself, not only not yet settled (aria-disabled).
  await expect(card.getByRole('button', { name: 'この内容で送る' })).toHaveJSProperty('disabled', true)
  expectNoPageErrors(state)
})

test('a first Slack message sent long ago, or a colleague\'s own: neither says it answers a thread, nor that this member sends it', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { slack: 'startsent' })
  await expect(page.locator('[role="group"][data-state="sent"]')).toContainText('Slack のやりとりには残っています')
  await openPreview(page, 'mail-draft-card', { slack: 'others' })
  const theirs = page.locator('[role="group"][data-state="unknown"]')
  await expect(theirs).toContainText('ほかの人が Slack で送った文です。')
  await expect(theirs).not.toContainText('あなたとして')
  expectNoPageErrors(state)
})

test('a Slack reply still says its thread, and its send names nobody', async ({ page }) => {
  await openPreview(page, 'mail-draft-card', { slack: 'consent' })
  const card = page.getByRole('group', { name: 'Slack の返事の下書き' })
  await expect(card).toContainText('元の Slack のスレッドに、あなたとして返します。')
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.getByLabel('受け取ったファイル')).toHaveText('null')
})

for (const where of ['the card', 'the reply box'] as const) {
  test(`${where}: a send whose answer never came says it is not known, and nothing can be sent until the draft is read again`, async ({ page }) => {
    const state = await openPreview(page, 'mail-draft-card', { follow: where === 'the card' ? '1' : 'reply', lost: 'draft' })
    const card = page.getByRole('group', { name: 'メール：見積の件' })
    if (where === 'the card') { await change(page, NEW_BODY); await expect(card).toContainText('AI が書き直した本文です。') }
    const send = card.getByRole('button', { name: where === 'the card' ? 'この内容で送る' : '送る', exact: true })
    await pressMailSend(send)
    const held = card.locator('[data-send-held="lost"]')
    await expect(held).toHaveText('送れたか分かりません。送信済みを確かめてください。')
    await expect(card).not.toContainText('接続できない')
    await expect(send).toHaveCount(0)
    // Heard of a change, or read while it is still on its way: not settled by that.
    await change(page, { sending: true })
    await expect(send).toHaveCount(0)
    await card.getByRole('button', { name: '読み直す' }).click()
    await expect(card).toContainText('まだ送れたか確かめられません。')
    await expect(send).toHaveCount(0)
    // No record yet, right after: the send may still be on its way there.
    await change(page, { sending: undefined }, false)
    await card.getByRole('button', { name: '読み直す' }).click()
    await expect(card).toContainText('まだ記録がありません。少し待ってから')
    await expect(send).toHaveCount(0)
    // Read again a while later and nothing went: it can be sent.
    await page.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 20_000 })
    await card.getByRole('button', { name: '読み直す' }).click()
    await expect(card).toContainText('送った記録はありません。')
    await expect(held).toHaveCount(0)
    await expect(send).toBeVisible()
    expectNoPageErrors(state)
  })
}

test('a send whose answer never came, read back: sent says so, and one not known asks what became of it', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { follow: 'reply', lost: 'sent' })
  const card = page.getByRole('group', { name: 'メール：見積の件' })
  const send = card.getByRole('button', { name: '送る', exact: true })
  await pressMailSend(send)
  await expect(page.locator('[role="group"][data-state="sent"]')).toContainText('送りました。')
  await expect(page.locator('[data-send-held]')).toHaveCount(0)
  await openPreview(page, 'mail-draft-card', { follow: 'reply', lost: 'unknown' })
  await pressMailSend(send)
  const unknown = page.locator('[role="group"][data-state="unknown"]')
  await expect(unknown).toContainText('届いたか分かりません')
  await expect(unknown.getByRole('button', { name: '読み直す' })).toHaveCount(0)
  await expect(send).toHaveCount(0)
  expectNoPageErrors(state)
})

test('whom it goes to is said once: by the card while its list is on screen, by the line above the send button once it is not', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { long: '1' })
  const card = page.getByRole('group', { name: 'メール：お見積りのご送付' })
  const send = card.getByRole('button', { name: 'この内容で送る' })
  await send.scrollIntoViewIfNeeded()
  await expect(card.getByRole('list', { name: '宛先' })).toBeInViewport({ ratio: 1 })
  await expect(card.locator('[data-mail-to]')).toBeHidden()
  await expect(send).toHaveAccessibleDescription(/suzuki@a-corp\.example/)
  await expect(send).toBeEnabled()
  const inCard = () => send.evaluate(el => el.getBoundingClientRect().top - el.closest('[role="group"]')!.getBoundingClientRect().top)
  const before = await inCard()
  // The window made low: the button is still there, the list is not.
  await page.setViewportSize({ width: 1280, height: 260 })
  await send.evaluate(el => el.scrollIntoView({ block: 'end' }))
  await expect(card.getByRole('list', { name: '宛先' })).not.toBeInViewport()
  await expect(card.locator('[data-mail-to]')).toBeVisible()
  await expect(card.locator('[data-mail-to]')).toContainText('鈴木 一郎 <suzuki@a-corp.example>（はじめて）')
  // Its place was kept: the button did not move for it.
  expect(await inCard()).toBe(before)
  expectNoPageErrors(state)
})

test('something lies over the card\'s list of whom it goes to: the press sends nothing, and the line above the button says it', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { long: '1' })
  const card = page.getByRole('group', { name: 'メール：お見積りのご送付' })
  const send = card.getByRole('button', { name: 'この内容で送る' })
  await send.scrollIntoViewIfNeeded()
  await expect(send).toBeEnabled()
  await card.getByRole('list', { name: '宛先' }).evaluate(el => {
    // It moves with the list, so the press's own scroll to the button does not uncover it.
    const box = el.closest<HTMLElement>('[role="group"]')!
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top
    box.style.position = 'relative'
    box.insertAdjacentHTML('beforeend', `<div style="position:absolute;left:0;right:0;top:${top - 20}px;height:60px;background:#ccc"></div>`)
  })
  await send.click()
  await expect(card.getByRole('status')).toContainText('まだ送っていません')
  await expect(card.getByRole('list', { name: '宛先' })).toBeInViewport({ ratio: 1 })
  await expect(card.locator('[data-mail-to]')).toBeVisible()
  await expect(page.getByLabel('受け取った印')).toHaveCount(0)
  expectNoPageErrors(state)
})

for (const [width, height] of [[1280, 800], [1280, 420], [420, 520], [420, 300]] as const) {
  test(`one press, a second after the card and its button are on screen, sends (${width}×${height}, four recipients): the button stays where it was seen`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const state = await openPreview(page, 'mail-draft-card')
    const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
    const send = card.getByRole('button', { name: 'この内容で送る' })
    // Read from the top, as a person does, until the button has just come into view.
    await send.evaluate(el => el.scrollIntoView({ block: 'end' }))
    const seen = (await send.boundingBox())!
    await page.waitForTimeout(1_500)
    expect(await send.boundingBox()).toEqual(seen)
    // One press where it was seen, nothing waited for: no second try.
    await page.mouse.click(seen.x + seen.width / 2, seen.y + seen.height / 2)
    await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
    expectNoPageErrors(state)
  })
}

test('a mail whose answer a business\'s step reads says so in one line before it is sent, and no more once it went', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { answerRead: '1' })
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  await expect(card.getByText('返信が届いたら、あなたの AI が読んで、次の用意をします。')).toBeVisible()
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(card).toHaveAttribute('data-state', 'sent')
  await expect(card.locator('[data-answer-read]')).toHaveCount(0)
  expectNoPageErrors(state)
})
