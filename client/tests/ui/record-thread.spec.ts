// The card's 元のスレッド (tests/record-thread-ui.tsx, outbound-mail.md "Replies"). Protects: the
// thread is shown on the card with who wrote what (the member's own marked, 「（社外）」 after a sender the
// server judged outside the company, never from a name); a Slack reply draft
// is a body only — no recipients or subject to choose — and its 「この内容で送る」
// sends exactly the hash shown; a record whose 連絡 the member cannot see shows nothing at all.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview, pressMailSend } from './helpers'

const SHOWN_HASH = `sha256:${'b2'.repeat(32)}`

test('the Slack thread and its reply: body only, confirmed, sent with the hash shown', async ({ page }) => {
  const state = await openPreview(page, 'record-thread')
  const panel = page.getByRole('region', { name: '元のスレッド' })
  await expect(panel).toContainText('鈴木 一郎')
  await expect(panel).toContainText('見積をいただけますか？')
  await expect(panel).toContainText('あなた')
  // 「（社外）」 only after the sender the server judged outside, as its own mark (a name spelling it is not one).
  const marks = panel.locator('[data-outsider]')
  await expect(marks).toHaveCount(1)
  await expect(marks).toHaveText('（社外）')
  await expect(panel.getByRole('listitem').filter({ hasText: '見積をいただけますか？' }).locator('[data-outsider]')).toHaveCount(1)

  const card = panel.getByRole('group', { name: 'Slack の返事の下書き' })
  await expect(card).toContainText('元の Slack のスレッドに、あなたとして返します。')
  await expect(card.getByLabel('本文')).toHaveText('承知しました。明日までにお送りします。')
  await expect(card.getByRole('list', { name: '宛先' })).toHaveCount(0)

  // Editing changes the body only.
  await card.getByRole('button', { name: '直す' }).click()
  await expect(card.getByLabel('件名')).toHaveCount(0)
  await expect(card.getByLabel('宛先を入力')).toHaveCount(0)
  await card.getByLabel('本文').fill('承知しました。本日中にお送りします。')
  await card.getByRole('button', { name: '保存する' }).click()
  await expect(page.getByRole('list', { name: 'メインが受け取ったもの' })).toContainText('edit {"expectedVersion":1,"body":"承知しました。本日中にお送りします。"}')

  await expect(page.getByRole('list', { name: 'メインが受け取ったもの' })).not.toContainText('send')
  await pressMailSend(card.getByRole('button', { name: 'この内容で送る' }))
  await expect(page.getByRole('list', { name: 'メインが受け取ったもの' })).toContainText(`send ${SHOWN_HASH}`)
  await expect(card.getByRole('status')).toHaveText('Slack に返事を送りました。')

  // A task whose 連絡 the member cannot see: nothing, not even an error.
  const hidden = page.getByRole('region', { name: '見えない連絡のタスク' })
  await expect(hidden).toHaveText('ここまで')
  expectNoPageErrors(state)
})

// The record card of a 来た連絡 / 返事のお願い (inbox.md "The message and the reply on the card"): 「連絡」1枚's reply box under
// 元のスレッド, exactly when that card would show it — the member's own 返事のお願い still to answer — and nowhere else.
const replyBox = (page: Page) => page.getByRole('region', { name: '連絡のカード' }).getByRole('region', { name: '返事', exact: true })
const MINE_HASH = `sha256:${'f7'.repeat(32)}`
/** The contact has been read and the answer drawn (absence checked before that would prove nothing). */
async function contactRead(page: Page) {
  await expect(page.locator('body')).toHaveAttribute('data-contact-reads', /^[1-9]/)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 50))))
}

for (const record of ['interaction', 'reply'] as const) {
  test(`the member's own open 返事のお願い: the ${record === 'reply' ? '返事のお願い' : '来た連絡'}'s card has the empty reply box under 元のスレッド; ［送る］ makes the typed draft and sends its hash, as on 「連絡」1枚`, async ({ page }) => {
    const state = await openPreview(page, 'record-thread', { box: 'open', ...(record === 'reply' ? { record: 'reply' } : {}) })
    const card = page.getByRole('region', { name: '連絡のカード' })
    await expect(card.getByRole('region', { name: '元のスレッド' })).toContainText('見積をいただけますか？')
    const box = replyBox(page)
    await expect(box).toContainText('元の Slack のスレッドに、あなたとして返します。')
    const send = box.getByRole('button', { name: '送る', exact: true })
    await expect(send).toBeDisabled()
    await box.getByRole('textbox', { name: '返事の本文' }).fill('確認して、今日中に返します。')
    await pressMailSend(send)
    // The contact card's path: the member's own draft with exactly the typed text, then that draft's hash — nothing else.
    await expect(page.getByRole('list', { name: 'メインが受け取ったもの' }).getByRole('listitem'))
      .toHaveText(['create {"interactionId":"interaction-0123456789ab","body":"確認して、今日中に返します。"}', `send ${MINE_HASH}`, 'sent'])
    // A task's card never has it.
    await expect(page.getByRole('region', { name: '見えない連絡のタスク' })).toHaveText('ここまで')
    expectNoPageErrors(state)
  })
}

// A clicked Mac notification, another row or another tab takes the card off the screen: what was being written is there when it
// comes back — in that company, for that member, until it is sent.
const screen = (page: Page, call: 'away' | 'signOut' | 'rewriteElsewhere', ...args: unknown[]) =>
  page.evaluate(([c, a]) => { (window as unknown as { __screen: Record<string, (...x: unknown[]) => void> }).__screen[c as string](...(a as unknown[])) }, [call, args] as const)
const leaveAndBack = async (page: Page, company?: string) => {
  await screen(page, 'away', true)
  await expect(replyBox(page)).toHaveCount(0)
  await screen(page, 'away', false, ...(company ? [company] : []))
}
const text = (page: Page) => replyBox(page).getByRole('textbox', { name: '返事の本文' })

test('a reply being written survives leaving the card; another company\'s box, a sent one and a sign-out keep nothing', async ({ page }) => {
  const state = await openPreview(page, 'record-thread', { box: 'open' })
  await text(page).fill('書きかけの返事')
  await leaveAndBack(page)
  await expect(text(page)).toHaveValue('書きかけの返事')
  await leaveAndBack(page, 'co-other')
  await expect(text(page)).toHaveValue('')
  await leaveAndBack(page)
  await expect(text(page)).toHaveValue('書きかけの返事')
  await pressMailSend(replyBox(page).getByRole('button', { name: '送る', exact: true }))
  await expect(page.getByRole('list', { name: 'メインが受け取ったもの' })).toContainText('sent')
  await leaveAndBack(page)
  await expect(text(page)).toHaveValue('')
  await text(page).fill('また書きかけ')
  await screen(page, 'signOut')
  await leaveAndBack(page)
  await expect(text(page)).toHaveValue('')
  expectNoPageErrors(state)
})

test('the AI\'s draft edited but not sent survives leaving the card; rewritten elsewhere meanwhile, the member\'s text stays and it is said', async ({ page }) => {
  const state = await openPreview(page, 'record-thread', { box: 'draft' })
  await text(page).fill('承知しました。今日中にお送りします。')
  await leaveAndBack(page)
  await expect(text(page)).toHaveValue('承知しました。今日中にお送りします。')
  await expect(replyBox(page)).not.toContainText('下書きがほかの所')
  await screen(page, 'rewriteElsewhere', 'AI が書き直した返事')
  await leaveAndBack(page)
  await expect(text(page)).toHaveValue('承知しました。今日中にお送りします。')
  await expect(replyBox(page)).toContainText('下書きがほかの所（AI など）で変わりました。')
  // Nothing of the member's in the box: the draft of now, as before.
  await text(page).fill('AI が書き直した返事')
  await screen(page, 'rewriteElsewhere', 'もう一度書き直した返事')
  await leaveAndBack(page)
  await expect(text(page)).toHaveValue('もう一度書き直した返事')
  await expect(page.getByRole('list', { name: 'メインが受け取ったもの' }).getByRole('listitem')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('with the AI\'s draft: the box is that draft, editable, and the thread does not list it a second time; nothing is sent until ［送る］', async ({ page }) => {
  const state = await openPreview(page, 'record-thread', { box: 'draft' })
  await expect(replyBox(page).getByRole('textbox', { name: '返事の本文' })).toHaveValue('承知しました。明日までにお送りします。')
  await contactRead(page)
  await expect(page.getByRole('region', { name: '連絡のカード' }).getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
  await expect(page.getByRole('list', { name: 'メインが受け取ったもの' }).getByRole('listitem')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the thread waits for the contact: the AI\'s draft is never editable in the thread\'s list first and then moved into the box (edits lost; Codex review)', async ({ page }) => {
  const state = await openPreview(page, 'record-thread', { box: 'draft', late: '1' })
  const card = page.getByRole('region', { name: '連絡のカード' })
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)))
  await expect(card.getByRole('region', { name: '元のスレッド' })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { __answerContact: () => void }).__answerContact())
  await expect(replyBox(page).getByRole('textbox', { name: '返事の本文' })).toHaveValue('承知しました。明日までにお送りします。')
  await expect(card.getByRole('region', { name: '元のスレッド' })).toContainText('見積をいただけますか？')
  await expect(card.getByRole('button', { name: 'この内容で送る' })).toHaveCount(0)
  expectNoPageErrors(state)
})

for (const box of ['other', 'none', 'waiting'] as const) {
  test(`no reply box when the 返事のお願い is ${box === 'other' ? 'someone else\'s' : box === 'none' ? 'not there' : 'waiting for their answer'}: the thread alone`, async ({ page }) => {
    const state = await openPreview(page, 'record-thread', { box })
    await expect(page.getByRole('region', { name: '連絡のカード' }).getByRole('region', { name: '元のスレッド' })).toContainText('見積をいただけますか？')
    await contactRead(page)
    await expect(replyBox(page)).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: '返事の本文' })).toHaveCount(0)
    expectNoPageErrors(state)
  })
}
