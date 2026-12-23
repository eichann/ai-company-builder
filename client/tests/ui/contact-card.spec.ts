// 「連絡」1枚 (inbox.md "One contact", owner decision 2026-11-28 「5番」) in the real inbox and its card beside the list
// (tests/inbox-ui.html?contact=<scene>, a fake server keeping the two records): one row per contact, only the buttons the
// server allows, one press ends both records and the next row takes its place (UX 11番), the list's ［取り消す］ brings
// both back, a refusal says nothing changed.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview, pressMailSend } from './helpers'

const row = (page: Page) => page.locator('[data-inbox-row="contact:interaction-prev01a"]')
const card = (page: Page) => page.getByRole('region', { name: '連絡', exact: true })
/** The list's line after the card moved on (「…を片づけました。次の件です」 ［取り消す］). */
const notice = (page: Page) => page.locator('[data-work-notice]')
async function openCard(page: Page) {
  await row(page).getByRole('button', { name: '開く', exact: true }).click()
  await expect(card(page).locator('[data-contact-card]')).toBeVisible()
}

test('a 来た連絡 and its 返事のお願い are one row 「連絡」 in the inbox; the 返事のお願い has no row of its own', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'own' })
  await expect(row(page)).toHaveCount(1)
  await expect(page.locator('[data-inbox-row="record:reply_request-prev01a"]')).toHaveCount(0)
  await expect(page.locator('[data-inbox-row="record:interaction-prev01a"]')).toHaveCount(0)
  await expect(row(page)).toContainText('返事が要る（期限 12/2）')
  expectNoPageErrors(state)
})

test('only the buttons the server allows: a reply box and ［ほかで返した］ to reply, ［済んだ（もう待たない）］ while waiting, none for someone else\'s', async ({ page }) => {
  await openPreview(page, 'inbox', { contact: 'own' })
  await openCard(page)
  await expect(card(page).getByRole('button', { name: 'ほかで返した', exact: true })).toBeVisible()

  await openPreview(page, 'inbox', { contact: 'waiting' })
  await openCard(page)
  await expect(card(page).getByRole('button', { name: '済んだ（もう待たない）' })).toBeVisible()
  await expect(card(page).getByRole('button', { name: 'ほかで返した', exact: true })).toHaveCount(0)
  await expect(card(page).getByRole('textbox', { name: '返事の本文' })).toHaveCount(0)
  await expect(card(page)).toContainText('追いかけの日 12/5')

  await openPreview(page, 'inbox', { contact: 'other' })
  await openCard(page)
  await expect(card(page)).toContainText('田中さんが返します（期限 12/2）')
  for (const name of ['返した', 'ほかで返した', '送る', '済んだ', '済んだ（もう待たない）', '下書きを確かめて送る']) await expect(card(page).getByRole('button', { name, exact: true })).toHaveCount(0)
  await expect(card(page).getByRole('textbox', { name: '返事の本文' })).toHaveCount(0)
  await expect(card(page).getByRole('button', { name: 'その他の操作' })).toHaveCount(0)
})

test('with a draft the card shows the message that came and the AI\'s draft in a reply box whose ［送る］ is the main button; ［ほかで返した］ is beside it and ends both in one press, no dialog (small-fix memo 51, 52)', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'draft' })
  await openCard(page)
  // The message itself, read now: who, and its words (small-fix memo 51: the card was nearly empty).
  const message = card(page).getByRole('region', { name: '来た連絡' })
  await expect(message).toContainText('鈴木 一郎 <suzuki@a-corp.example>')
  // The server judged the sender outside the company (their address): 「（社外）」 after the name.
  await expect(message.locator('[data-outsider]')).toHaveText('（社外）')
  await expect(message).toContainText('件名：見積のご相談')
  await expect(message.getByLabel('来た連絡の本文')).toContainText('20名分の見積をいただけますでしょうか')
  // The draft right under it, editable where it is; ［送る］ is the one primary press — no second way to the draft.
  await expect(card(page).getByRole('textbox', { name: '返事の本文' })).toHaveValue(/金曜日までにお送りします/)
  await card(page).getByRole('button', { name: '送る', exact: true }).scrollIntoViewIfNeeded()
  await expect(card(page).getByRole('button', { name: '送る', exact: true })).toBeEnabled()
  for (const name of ['下書きを確かめて送る', '返した', '確かめて送る']) await expect(card(page).getByRole('button', { name, exact: true })).toHaveCount(0)
  await expect(card(page).getByRole('button', { name: '経緯を見る' })).toBeVisible()
  await expect(page.locator('#acted')).toHaveText('')

  await card(page).getByRole('button', { name: 'ほかで返した', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('#acted')).toHaveText('finish {"interaction":{"expectedVersion":7},"replyRequest":{"id":"reply_request-prev01a","expectedVersion":4,"action":"replied_elsewhere"}}')
  await expect(notice(page)).toContainText('「A社 見積のご相談」を片づけました。次の件です')
  expectNoPageErrors(state)
})

test('what the member wrote in the reply box is what is sent: the edit is saved as a new version and the send carries that version\'s hash; then the next row comes (small-fix memo 51)', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'draft' })
  await openCard(page)
  await card(page).getByRole('textbox', { name: '返事の本文' }).fill('鈴木様\n\n見積は木曜日にお送りします。\n\n阿部')
  await pressMailSend(card(page).getByRole('button', { name: '送る', exact: true }))
  await expect(page.locator('#acted')).toHaveText(`edit {"expectedVersion":2,"body":"鈴木様\\n\\n見積は木曜日にお送りします。\\n\\n阿部"}|send sha256:${'d5'.repeat(32)}`)
  await expect(notice(page)).toContainText('「A社 見積のご相談」を片づけました。次の件です')
  await expect(page.locator('#opened')).toHaveText('record task-asked0001')
  expectNoPageErrors(state)

  // Not changed: sent as it is, with the hash of the version shown (no new version).
  await openPreview(page, 'inbox', { contact: 'draft' })
  await openCard(page)
  await pressMailSend(card(page).getByRole('button', { name: '送る', exact: true }))
  await expect(page.locator('#acted')).toHaveText(`send sha256:${'c4'.repeat(32)}`)
})

test('a draft changed elsewhere while the card is open: an untouched box shows the new text and the next ［送る］ sends that version as it is; an edited box meets the server\'s refusal without the draft, reads it again, keeps the member\'s text and says so (Codex review, independent review of #1077)', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'draft', changed: '1' })
  await openCard(page)
  const box = card(page).getByRole('textbox', { name: '返事の本文' })
  await pressMailSend(card(page).getByRole('button', { name: '送る', exact: true }))
  await expect(box).toHaveValue(/見積は明日お送りします/)
  await pressMailSend(card(page).getByRole('button', { name: '送る', exact: true }))
  // No edit of the old text over the new version: the new version is sent as it is.
  await expect(page.locator('#acted')).toHaveText(`send sha256:${'c4'.repeat(32)}|send sha256:${'e6'.repeat(32)}`)
  expectNoPageErrors(state)

  await openPreview(page, 'inbox', { contact: 'draft', changed: '1' })
  await openCard(page)
  await box.fill('鈴木様\n\n見積は木曜日にお送りします。')
  await pressMailSend(card(page).getByRole('button', { name: '送る', exact: true }))
  // Refused as stale (the server sends no draft): read again, the member's words kept and the change said.
  await expect(card(page).getByRole('status')).toContainText('箱には、あなたが直した文を残しています')
  await expect(box).toHaveValue(/木曜日/)
  // The next press is an edit on the version now held, then the send of that version.
  await pressMailSend(card(page).getByRole('button', { name: '送る', exact: true }))
  await expect(page.locator('#acted')).toHaveText(`edit {"expectedVersion":2,"body":"鈴木様\\n\\n見積は木曜日にお送りします。"}|edit {"expectedVersion":3,"body":"鈴木様\\n\\n見積は木曜日にお送りします。"}|send sha256:${'d5'.repeat(32)}`)
})

test('what the confirm step warns of still goes through it: a link added, a file attached, an address written to for the first time; nothing of these → one press (independent review of #1077)', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'draft' })
  await openCard(page)
  await expect(card(page)).toContainText('送ったメールは取り消せません。')
  await card(page).getByRole('textbox', { name: '返事の本文' }).fill('鈴木様\n\n資料: https://example.com/doc')
  await pressMailSend(card(page).getByRole('button', { name: '送る', exact: true }))
  // Saved, not sent: the confirm step shows the mail again with its link warning.
  await expect(card(page)).toContainText('送る前に、もう一度確かめてください')
  await expect(card(page)).toContainText('本文にリンクが 1 つあります')
  await expect(page.locator('#acted')).toHaveText('edit {"expectedVersion":2,"body":"鈴木様\\n\\n資料: https://example.com/doc"}')
  await pressMailSend(card(page).getByRole('button', { name: 'この内容で送る' }))
  await expect(page.locator('#acted')).toHaveText(`edit {"expectedVersion":2,"body":"鈴木様\\n\\n資料: https://example.com/doc"}|send sha256:${'d5'.repeat(32)}`)
  expectNoPageErrors(state)

  for (const risky of ['first', 'files']) {
    await openPreview(page, 'inbox', { contact: 'draft', risky })
    await openCard(page)
    await pressMailSend(card(page).getByRole('button', { name: '送る', exact: true }))
    await expect(card(page).getByRole('button', { name: 'この内容で送る' })).toBeVisible()
    await expect(page.locator('#acted')).toHaveText('')
  }
})

test('the message is shown only to someone who may read the 連絡: the server\'s 404 draws nothing, a reading turned off says why (small-fix memo 51)', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'draft', reader: 'no' })
  await openCard(page)
  await expect(card(page).getByRole('textbox', { name: '返事の本文' })).toBeVisible()
  await expect(card(page).getByRole('region', { name: '来た連絡' })).toHaveCount(0)
  await expect(card(page)).not.toContainText('見積をいただけますでしょうか')
  expectNoPageErrors(state)

  await openPreview(page, 'inbox', { contact: 'draft', thread: 'off' })
  await openCard(page)
  await expect(card(page).getByRole('region', { name: '来た連絡' })).toContainText('受信を読む がオフのため、元のメールを読めません。')
})

test('［返事は要らなくなった］ is one press with no dialog (the app writes 「返事は要らない」); ［わけを書いて返事をしない］ sends the reason written (small-fix memo 52)', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'own' })
  await openCard(page)
  await card(page).getByRole('button', { name: 'その他の操作' }).click()
  await card(page).getByRole('menuitem', { name: /^返事は要らなくなった/ }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('#acted')).toHaveText('finish {"interaction":{"expectedVersion":7},"replyRequest":{"id":"reply_request-prev01a","expectedVersion":4,"action":"drop","note":"返事は要らない"}}')
  await expect(notice(page)).toContainText('「A社 見積のご相談」を片づけました。次の件です')
  expectNoPageErrors(state)

  await openPreview(page, 'inbox', { contact: 'own' })
  await openCard(page)
  await card(page).getByRole('button', { name: 'その他の操作' }).click()
  await card(page).getByRole('menuitem', { name: /^わけを書いて返事をしない/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox', { name: '返事をしないわけ' }).fill('電話で話がつきました')
  await dialog.getByRole('button', { name: '返事をしない' }).click()
  await expect(page.locator('#acted')).toHaveText('finish {"interaction":{"expectedVersion":7},"replyRequest":{"id":"reply_request-prev01a","expectedVersion":4,"action":"drop","note":"電話で話がつきました"}}')
})

test('Esc that closes the card’s 「…」 menu stops there: the focus stays on 「…」 and only the next Esc goes back to the row (2nd Codex review of stage 5)', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'draft' })
  await openCard(page)
  const more = card(page).getByRole('button', { name: 'その他の操作' })
  await more.focus()
  await page.keyboard.press('Enter')
  await expect(card(page).getByRole('menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(card(page).getByRole('menu')).toHaveCount(0)
  await expect(more).toBeFocused()
  await expect(card(page).locator('[data-contact-card]')).toBeVisible()
  // The next Esc is the card's: back to its row.
  await page.keyboard.press('Escape')
  await expect(row(page).locator('[data-work-row]')).toBeFocused()
  expectNoPageErrors(state)
})

test('a contact whose first read did not reach the server is read again when the PC is back online, without a new notice (Codex review)', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'own', firstread: 'offline' })
  // Not read: each notice keeps its own row, as before.
  await expect(page.locator('[data-inbox-row="record:reply_request-prev01a"]')).toHaveCount(1)
  await expect(row(page)).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { __acbInbox: { reconnect(): void } }).__acbInbox.reconnect())
  await expect(row(page)).toHaveCount(1)
  await expect(row(page)).toContainText('返事が要る（期限 12/2）')
  expectNoPageErrors(state)
})

test('［取り消す］ of a contact ACB archived in Gmail says the mail stays archived; one never archived says nothing of Gmail', async ({ page }) => {
  for (const [scene, stays] of [['archived', true], ['own', false]] as const) {
    await openPreview(page, 'inbox', { contact: scene })
    await openCard(page)
    await card(page).getByRole('button', { name: 'ほかで返した', exact: true }).click()
    await notice(page).getByRole('button', { name: '取り消す' }).click()
    await expect(notice(page)).toContainText('元に戻しました（返事のお願いも連絡も）')
    if (stays) await expect(notice(page)).toContainText('メールは Gmail でアーカイブされたままです')
    else await expect(notice(page)).not.toContainText('Gmail')
  }
})

test('one press of ［ほかで返した］ ends both records and the next row takes its place; the list\'s ［取り消す］ brings both back and the contact again', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'own' })
  await openCard(page)
  await card(page).getByRole('button', { name: 'ほかで返した', exact: true }).click()
  await expect(page.locator('#acted')).toHaveText('finish {"interaction":{"expectedVersion":7},"replyRequest":{"id":"reply_request-prev01a","expectedVersion":4,"action":"replied_elsewhere"}}')
  // The next row of 新着 (a task: it opens in the middle) and the line with ［取り消す］.
  await expect(notice(page)).toContainText('「A社 見積のご相談」を片づけました。次の件です')
  await expect(page.locator('#opened')).toHaveText('record task-asked0001')
  await expect(card(page)).toHaveCount(0)

  await notice(page).getByRole('button', { name: '取り消す' }).click()
  await expect(page.locator('#acted')).toHaveText('undo {"interaction":{"version":8,"expectedVersion":8},"replyRequest":{"id":"reply_request-prev01a","version":5,"expectedVersion":5}}')
  await expect(notice(page)).toContainText('元に戻しました（返事のお願いも連絡も）')
  await expect(card(page).getByText('返事が要る（期限 12/2）')).toBeVisible()
  await expect(card(page).getByRole('button', { name: 'ほかで返した', exact: true })).toBeVisible()
  expectNoPageErrors(state)
})

test('refused because someone changed it first: says neither was changed, and offers no ［取り消す］', async ({ page }) => {
  await openPreview(page, 'inbox', { contact: 'conflict' })
  await openCard(page)
  await card(page).getByRole('button', { name: 'ほかで返した', exact: true }).click()
  await expect(card(page).getByRole('alert')).toContainText('ほかの人か AI が先に変えたため、どちらも変えていません')
  await expect(card(page).getByRole('button', { name: '取り消す' })).toHaveCount(0)
  await expect(card(page).getByRole('button', { name: 'ほかで返した', exact: true })).toBeVisible()
})

test('［取り消す］ after someone else changed the contact is refused: it sends the versions the finish answered, never the ones read later', async ({ page }) => {
  await openPreview(page, 'inbox', { contact: 'changed' })
  await openCard(page)
  await card(page).getByRole('button', { name: 'ほかで返した', exact: true }).click()
  await expect(notice(page)).toContainText('を片づけました')
  // The contact was read again (version 9 now); the undo still names 8, so the change in between is not taken back.
  await notice(page).getByRole('button', { name: '取り消す' }).click()
  await expect(page.locator('#acted')).toHaveText('undo {"interaction":{"version":8,"expectedVersion":8},"replyRequest":{"id":"reply_request-prev01a","version":5,"expectedVersion":5}}')
  await expect(notice(page)).toContainText('ほかの人か AI が先に変えたため、取り消せませんでした（どちらもそのままです）')
  await expect(notice(page).getByRole('button', { name: '取り消す' })).toHaveCount(0)
})

test('a contact whose reply is over with a やること left is in 「確認したもの」 and its card lists the やること', async ({ page }) => {
  await openPreview(page, 'inbox', { contact: 'made' })
  await expect(row(page)).toHaveCount(0)
  await page.getByRole('group', { name: '受け箱の絞り込み' }).getByRole('button', { name: /^確認したもの/ }).click()
  await expect(row(page)).toContainText('返事は済みました・やることが 1 件残っています')
  await openCard(page)
  await card(page).locator('[data-contact-task="task-prev01a"]').click()
  await expect(page.locator('#opened')).toHaveText('record task-prev01a')
})

test('taken off the contact\'s 「この人たちだけ」: once a read answers missing, no row shows its title — neither the contact\'s nor a notice\'s — and main is asked to read the notices again (Codex review)', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'own' })
  await expect(row(page)).toContainText('A社 見積のご相談')
  await page.evaluate(() => (window as unknown as { __acbInbox: { takenOff: () => void } }).__acbInbox.takenOff())
  // Opening reads the contact again: the server now answers it as missing, while the notices on screen are the old ones.
  await row(page).getByRole('button', { name: '開く', exact: true }).click()
  await expect(card(page)).toContainText('この連絡は見つからないか、見られなくなりました。')
  await expect(row(page)).toHaveCount(0)
  for (const key of ['record:interaction-prev01a', 'record:reply_request-prev01a']) await expect(page.locator(`[data-inbox-row="${key}"]`)).toHaveCount(0)
  await expect(page.locator('[data-inbox-row]').filter({ hasText: 'A社 見積のご相談' })).toHaveCount(0)
  await expect(page.locator('#refreshes')).not.toHaveText('0')
  // Opening marked its notices read: they are not in 「確認したもの」 either.
  await page.getByRole('group', { name: '受け箱の絞り込み' }).getByRole('button', { name: /^確認したもの/ }).click()
  await expect(page.locator('[data-inbox-row]').first()).toBeVisible()
  await expect(page.locator('[data-inbox-row]').filter({ hasText: 'A社 見積のご相談' })).toHaveCount(0)
  for (const key of ['contact:interaction-prev01a', 'record:interaction-prev01a', 'record:reply_request-prev01a']) await expect(page.locator(`[data-inbox-row="${key}"]`)).toHaveCount(0)
  expectNoPageErrors(state)
})

// Owner 2026-12-02 (0.7.2): a 返事が要る card with no AI draft showed only ［返した］ and 「…」 — no way to reply from it. The
// card now has an empty reply box; ［送る］ makes the member's own draft (the route the AI's drafts take) and sends it.
const sendButton = (page: Page) => card(page).getByRole('button', { name: '送る', exact: true })
const box = (page: Page) => card(page).getByRole('textbox', { name: '返事の本文' })
const MINE_HASH = `sha256:${'f7'.repeat(32)}`

test('no draft yet: the card shows an empty reply box with where it goes; what the member typed is the draft made and the hash sent; then the next row comes', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'own' })
  await openCard(page)
  await expect(card(page).getByRole('region', { name: '来た連絡' })).toContainText('20名分の見積をいただけますでしょうか')
  // A reply, not a reply to all: the sender of the message ticked, the rest of the thread offered; the thread's subject.
  const to = card(page).getByRole('group', { name: '宛先' })
  await expect(to.getByRole('checkbox', { name: /suzuki@a-corp\.example/ })).toBeChecked()
  await expect(to.getByRole('checkbox', { name: /boss@a-corp\.example/ })).not.toBeChecked()
  await expect(card(page)).toContainText('件名：Re: 見積のご相談')
  await expect(card(page)).toContainText('送ったメールは取り消せません。')
  await expect(box(page)).toHaveValue('')
  await expect(sendButton(page)).toBeDisabled()
  await expect(card(page).getByRole('button', { name: 'ほかで返した', exact: true })).toBeVisible()
  for (const name of ['返した', '下書きを確かめて送る']) await expect(card(page).getByRole('button', { name, exact: true })).toHaveCount(0)

  await box(page).fill('鈴木様\n\n見積は金曜日にお送りします。\n\n阿部')
  await pressMailSend(sendButton(page))
  // One press: the draft made with exactly the text typed, then that draft's hash sent — no other text, no edit.
  await expect(page.locator('#acted')).toHaveText(`create {"interactionId":"interaction-prev01a","body":"鈴木様\\n\\n見積は金曜日にお送りします。\\n\\n阿部","toRefs":["r${'9'.repeat(24)}"],"subject":"Re: 見積のご相談"}|send ${MINE_HASH}`)
  await expect(notice(page)).toContainText('「A社 見積のご相談」を片づけました。次の件です')
  expectNoPageErrors(state)
})

test('a Slack 連絡 with no draft: the box replies in its thread, the body only; the 返事のお願い moves as for an AI draft', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'own', channel: 'slack' })
  await openCard(page)
  await expect(card(page)).toContainText('元の Slack のスレッドに、あなたとして返します。')
  await expect(card(page)).toContainText('送った返事は取り消せません。')
  await expect(card(page).getByRole('group', { name: '宛先' })).toHaveCount(0)
  await box(page).fill('確認して、今日中に返します。')
  await pressMailSend(sendButton(page))
  await expect(page.locator('#acted')).toHaveText(`create {"interactionId":"interaction-prev01a","body":"確認して、今日中に返します。"}|send ${MINE_HASH}`)
  await expect(notice(page)).toContainText('を片づけました')
  // Read again, the 返事のお願い is the AI's to check (確かめ中), as after any reply of ours in the thread: no box any more.
  await row(page).getByRole('button', { name: '開く', exact: true }).click()
  await expect(card(page).locator('[data-contact-card]')).toBeVisible()
  await expect(box(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a reply written on the card goes through the same confirm step: a link typed in, an address written to for the first time; nothing sent until confirmed', async ({ page }) => {
  for (const [risky, text, warn] of [[null, '資料: https://example.com/doc', '本文にリンクが 1 つあります'], ['first', 'お世話になっております。', 'この宛先に送るのは初めてです']] as const) {
    await openPreview(page, 'inbox', { contact: 'own', ...(risky ? { risky } : {}) })
    await openCard(page)
    await box(page).fill(text)
    await pressMailSend(sendButton(page))
    await expect(card(page)).toContainText('送る前に、もう一度確かめてください')
    await expect(card(page)).toContainText(warn)
    await expect(page.locator('#acted')).not.toContainText('send')
    await pressMailSend(card(page).getByRole('button', { name: 'この内容で送る' }))
    await expect(page.locator('#acted')).toContainText(`|send ${MINE_HASH}`)
  }
})

test('the AI still preparing: the empty box says so; a draft arriving while the member writes keeps their text and lets them choose', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'preparing' })
  await openCard(page)
  await expect(card(page)).toContainText('AI が返事の下書きを作っています。待たずに、ここに書いて送ることもできます。')
  await box(page).fill('鈴木様\n\n承知しました。')
  await page.evaluate(() => (window as unknown as { __acbInbox: { aiDraftArrives(): void } }).__acbInbox.aiDraftArrives())
  await expect(card(page).getByRole('status').filter({ hasText: 'この連絡の返事の下書きがあります' })).toBeVisible()
  await expect(box(page)).toHaveValue('鈴木様\n\n承知しました。')
  // ［送る］ sends the member's own words, never the AI's unseen.
  await pressMailSend(sendButton(page))
  await expect(page.locator('#acted')).toHaveText(`create {"interactionId":"interaction-prev01a","body":"鈴木様\\n\\n承知しました。","toRefs":["r${'9'.repeat(24)}"],"subject":"Re: 見積のご相談"}|send ${MINE_HASH}`)
  expectNoPageErrors(state)

  // Or the AI's draft instead: the box becomes the draft's (#1077's box), its text shown before anything is sent.
  await openPreview(page, 'inbox', { contact: 'preparing' })
  await openCard(page)
  await box(page).fill('自分の文')
  await page.evaluate(() => (window as unknown as { __acbInbox: { aiDraftArrives(): void } }).__acbInbox.aiDraftArrives())
  await card(page).getByRole('button', { name: /^下書きを使う/ }).click()
  await expect(box(page)).toHaveValue(/金曜日までにお送りします/)
  await expect(page.locator('#acted')).toHaveText('')
})

test('a reply that did not reach the server: the member\'s text stays and nothing is sent; ［AI に相談する］ opens the consultation about the 連絡', async ({ page }) => {
  await openPreview(page, 'inbox', { contact: 'own', create: 'offline' })
  await openCard(page)
  await box(page).fill('鈴木様')
  await pressMailSend(sendButton(page))
  await expect(card(page).getByRole('alert')).toContainText('サーバーに接続できない')
  await expect(box(page)).toHaveValue('鈴木様')
  await expect(page.locator('#acted')).not.toContainText('send')
  await card(page).getByRole('button', { name: 'AI に相談する' }).click()
  await expect(page.locator('#opened')).toHaveText('ask interaction-prev01a')
})

test('a mail 連絡 whose thread\'s people cannot be read: no box to send from, the server\'s sentence instead', async ({ page }) => {
  await openPreview(page, 'inbox', { contact: 'own', people: 'off' })
  await openCard(page)
  await expect(card(page)).toContainText('いまはスレッドを読めません。')
  await expect(box(page)).toHaveCount(0)
})

// One flow, one card (inbox.md, owner decision 2026-12-16): a draft the member wrote and the flow outdated is kept with a
// line under the box; a draft the flow put away is offered back with ［戻す］, which sends only that draft's version.
test('a draft out of date says 古いかも under the box; a put-away draft comes back with ［戻す］', async ({ page }) => {
  const state = await openPreview(page, 'inbox', { contact: 'stale' })
  await openCard(page)
  await expect(card(page).locator('[data-contact-stale]')).toContainText('古いかもしれません')

  await openPreview(page, 'inbox', { contact: 'tidied' })
  await openCard(page)
  const line = card(page).locator('[data-contact-tidied="outbound_message-tidy01a"]')
  await expect(line).toContainText('古くなった下書きを片付けました')
  await line.getByRole('button', { name: '戻す', exact: true }).click()
  await expect(page.locator('#acted')).toContainText('restore outbound_message-tidy01a 3')
  await expect(card(page)).toContainText('下書きを戻しました')
  await expect(line).toHaveCount(0)
  expectNoPageErrors(state)
})
