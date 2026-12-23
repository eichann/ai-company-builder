// The chat's mail card (tests/mail-draft-card-ui.tsx, outbound-mail.md). Protects: every
// recipient shows where its address came from; 「確かめて送る」 shows the whole mail once more
// before anything is sent, and the send carries exactly the hash of the version shown.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const SHOWN_HASH = `sha256:${'a1'.repeat(32)}`

test('each recipient shows its source; 「確かめて送る」 confirms, then sends with the hash shown', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  const to = card.getByRole('list', { name: '宛先' })
  await expect(to).toContainText('鈴木 一郎 <suzuki@a-corp.example>（カレンダーの参加者）')
  await expect(to).toContainText('山口 花子 <yamaguchi@a-corp.example>（HubSpot の連絡先）')
  const cc = card.getByRole('list', { name: 'CC' })
  await expect(cc).toContainText('田中 <tanaka@div.example>（ACB のメンバー）')
  await expect(cc).toContainText('partner@third.example（あなたが入力）')
  await expect(card).toContainText('この宛先に送るのは初めてです')
  await expect(card).toContainText('本文にリンクが 1 つあります')
  await expect(card.getByLabel('本文')).toContainText('資料: https://example.com/doc')
  // No jargon on the card.
  await expect(card).not.toContainText('ハッシュ')
  await expect(card).not.toContainText('OAuth')

  await card.getByRole('button', { name: '確かめて送る' }).click()
  // Nothing sent yet: the confirm step shows everything again.
  await expect(page.getByLabel('受け取った印')).toHaveCount(0)
  await expect(card).toContainText('送る前に、もう一度確かめてください')
  await expect(card).toContainText('中身が変わっていないことを確かめて送ります')
  await expect(card.getByRole('list', { name: '宛先' })).toContainText('（HubSpot の連絡先）')
  // A draft without the AI's mark (made before it existed): 「返事を待つ」 offered, unticked; nothing waits.
  await expect(card.getByRole('checkbox', { name: /返事を待つ/ })).not.toBeChecked()
  await card.getByRole('button', { name: 'この内容で送る' }).click()
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  await expect(page.getByLabel('受け取った返事待ち')).toHaveText('null')
  await expect(card).toHaveAttribute('data-state', 'sent')
  await expect(card.getByRole('status')).toHaveText('メールを送りました。')
  await expect(card.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
  await expect(card).not.toContainText('相手の返事を待っています')
  expectNoPageErrors(state)
})

test('「返事を待つ」: pre-ticked when the AI marked the mail, the day can be changed, and the send carries that day', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：お見積りのご送付' })
  // Not on the view step: chosen at the confirm step only.
  await expect(card.getByRole('checkbox')).toHaveCount(0)
  await card.getByRole('button', { name: '確かめて送る' }).click()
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
  await card.getByRole('button', { name: 'この内容で送る' }).click()
  await expect(page.getByLabel('受け取った返事待ち')).toHaveText('{"until":"2099-01-09"}')
  await expect(card).toContainText('相手の返事を待っています（来なければ 1月9日')
  expectNoPageErrors(state)
})

test('a mail on the same meeting already sent: the card shows who and when, and sends only with the reason written (「それでも送る」)', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：商談のお礼（2通目）' })
  await card.getByRole('button', { name: '確かめて送る' }).click()
  await card.getByRole('button', { name: 'この内容で送る' }).click()
  // The server said someone sent one: nothing went, the card shows it with a reason box.
  const earlier = card.getByRole('group', { name: '先に送られたメール' })
  await expect(earlier).toContainText('この会議のお礼メールは佐藤さんが 11/05 15:30 に送りました')
  await expect(card).toHaveAttribute('data-state', 'draft')
  const anyway = card.getByRole('button', { name: 'それでも送る' })
  await expect(anyway).toBeDisabled()
  await expect(card.getByRole('button', { name: '送らない' })).toBeEnabled()
  await earlier.getByLabel('それでも送る理由').fill('先方の別の担当者にも送るため')
  await anyway.click()
  await expect(page.getByLabel('受け取った理由')).toHaveText('先方の別の担当者にも送るため')
  await expect(card).toHaveAttribute('data-state', 'sent')
  await expect(card.getByRole('group', { name: '先に送られたメール' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('attached PDFs: each shown with its size, opened as stored, one taken off; the confirm step lists them again and the send names exactly those shown', async ({ page }) => {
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
  await card.getByRole('button', { name: '別紙_見積.pdfを外す' }).click()
  await expect(files.getByRole('listitem')).toHaveCount(1)
  await expect(card.getByRole('status')).toContainText('外しました')
  await card.getByRole('button', { name: '確かめて送る' }).click()
  // The confirm step shows the file again, with no way to take it off there.
  await expect(card.getByRole('list', { name: '付いているファイル' })).toContainText('提案書（株式会社サンプル様）.pdf')
  await expect(card.getByRole('list', { name: '付いているファイル' })).toContainText('限られた人だけが見られる資料です')
  await expect(card.getByRole('button', { name: /を外す$/ })).toHaveCount(0)
  await expect(card).toContainText('付いているファイルも、このまま送ります')
  await expect(page.getByLabel('受け取ったファイル')).toHaveCount(0)
  await card.getByRole('button', { name: 'この内容で送る' }).click()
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
  await expect(card.getByRole('button', { name: '確かめて送る' })).toBeDisabled()
  // A card drawn before the copy was removed: the send is refused (nothing sent) and the card reads the draft again.
  const stale = page.getByRole('group', { name: 'メール：以前の資料のお送り（開いたまま）' })
  await stale.getByRole('button', { name: '確かめて送る' }).click()
  await stale.getByRole('button', { name: 'この内容で送る' }).click()
  await expect(stale.getByRole('list', { name: '付いているファイル' })).toContainText('下書きが90日変わらなかった')
  await expect(stale.getByRole('button', { name: '古い提案書.pdfを開いて確かめる' })).toHaveCount(0)
  await expect(stale.getByRole('button', { name: '確かめて送る' })).toBeDisabled()
  // And one whose 「開いて確かめる」 finds the copy gone: told why, read again, no send offered.
  const openedStale = page.getByRole('group', { name: 'メール：以前の資料のお送り（開こうとした）' })
  await openedStale.getByRole('button', { name: '古い提案書.pdfを開いて確かめる' }).click()
  await expect(openedStale.getByRole('status')).toContainText('下書きが90日変わらなかった')
  await expect(openedStale.getByRole('button', { name: '古い提案書.pdfを開いて確かめる' })).toHaveCount(0)
  await expect(openedStale.getByRole('button', { name: '確かめて送る' })).toBeDisabled()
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
  await raced.getByRole('button', { name: '確かめて送る' }).click()
  await raced.getByRole('button', { name: 'この内容で送る' }).click()
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
  await expect(raced).toHaveAttribute('data-state', 'sent')
  await expect(raced.getByRole('button', { name: '確かめて送る' })).toHaveCount(0)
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

test('調べたことはカードに一行で出る（開くと同じ数の一覧）、送るまでの押す回数は変わらない — the basis line, and no extra press to send', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card')
  const card = page.getByRole('group', { name: 'メール：本日はありがとうございました' })
  const line = card.locator('[data-basis] summary')
  await expect(line).toHaveText('調べたこと：案件1・やること2　確かめられなかったこと1・書かなかったこと1')
  // Something could not be confirmed: the line asks for attention.
  await expect(line).toHaveClass(/text-warning-text/)
  // Closed until someone opens it; the list holds exactly what the line counts.
  const list = card.getByRole('list', { name: '調べた記録' })
  await expect(list).toBeHidden()
  await line.click()
  await expect(list.getByRole('listitem')).toHaveCount(5)
  await expect(list).toContainText('案件：A社 導入案件')
  await expect(list).toContainText('確かめられなかったこと：次回の日程（まだ決まっていない）')
  await expect(list).toContainText('書かなかったこと：値引きの上限（社内の決まり）')
  // Nothing of it is in the mail.
  await expect(card.getByLabel('本文')).not.toContainText('値引き')
  // Two presses send it, as for a card without the line.
  await card.getByRole('button', { name: '確かめて送る' }).click()
  await card.getByRole('button', { name: 'この内容で送る' }).click()
  await expect(page.getByLabel('受け取った印')).toHaveText(SHOWN_HASH)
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
  const toConfirm = card.getByRole('button', { name: '確かめて送る' })
  if (await toConfirm.count()) await toConfirm.click()
  await card.getByRole('button', { name: 'この内容で送る' }).click()
  await expect(page.getByLabel('受け取った理由')).toHaveText(/^印なし .*次回は1月9日 14時に、30分ほどいただけますでしょうか。/s)
  await expect(page.getByLabel('受け取った印')).toHaveText(`sha256:${'e5'.repeat(32)}`)
  await expect(card).toHaveAttribute('data-state', 'sent')
  expectNoPageErrors(state)
})

test('「（要確認：…）」 still there: the send press asks once more and sends nothing; only 「残したまま送る」 sends it', async ({ page }) => {
  const state = await openPreview(page, 'mail-draft-card', { unfilled: '1' })
  const card = page.getByRole('group', { name: 'メール：次回のお打ち合わせ' })
  const toConfirm = card.getByRole('button', { name: '確かめて送る' })
  if (await toConfirm.count()) await toConfirm.click()
  // A double click never gets past the question.
  await card.getByRole('button', { name: 'この内容で送る' }).dblclick()
  await expect(page.getByLabel('受け取った印')).toHaveCount(0)
  await expect(card).toHaveAttribute('data-state', 'draft')
  await expect(card.getByRole('alert')).toContainText('も相手に届きます')
  await card.getByRole('button', { name: '欄に入れる' }).click()
  await expect(card.getByLabel('要確認の所：日時')).toBeFocused()
  await card.getByRole('button', { name: 'この内容で送る' }).click()
  await expect(card.getByRole('alert')).toContainText('も相手に届きます')
  await card.getByRole('button', { name: '印を残したまま送る' }).click()
  await expect(page.getByLabel('受け取った理由')).toHaveText(/^残したまま .*（要確認：日時）/s)
  await expect(card).toHaveAttribute('data-state', 'sent')
  expectNoPageErrors(state)
})
