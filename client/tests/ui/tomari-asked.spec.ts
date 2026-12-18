// とまり's 「頼んだこと」 (piece T12) through the real slot, on tests/tomari-asked-ui.html. Pins: three rows in T1's order and
// the rest folded under 「ほかに N 件」; ② 「2時間待ち」 and ⌘K opening the longest waiting; ⑤ 「動きがありません」 as a note;
// ① ［答える］ only on a question (not on a permission), sending the member's words as written, marked in とまり's
// conversation; ④ 「昨日から」 under the inbox box and at the head of the conversation, never counting or naming a
// record the member cannot read; ⑥ 「とまりから」 on the consultations とまり started only; the settle card's answer taking
// its 「あなたの番です」 off; every row named (a card by its kind, never 「頼んだこと」), ［開く］ on a card going to its message in
// とまり's conversation, a deleted consultation said plainly, 済みました put away by ［確認した］ or by opening it. SCREENSHOTS=<dir> shoots the panel, the open answer and the list.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const SCREENSHOTS = process.env.SCREENSHOTS
type Seen = { finishes: Array<{ groupId: string; action: string; seen: string[]; mark: string }>; summaries: Array<{ groupId: string; mark: string }>; answers: Array<{ requestId: string; words: string; mark: string }>; marks: Array<{ conversationId: string; text: string }>; cardsAnswered: string[]; observed: Array<{ sessionId: string; state: string; kind?: string }>; cleared: string[] }
const seen = (page: Page) => page.evaluate(() => (window as unknown as { __acbAsked: Seen }).__acbAsked)
const inbox = (page: Page) => page.getByRole('region', { name: '受け箱' })
const asked = (page: Page) => inbox(page).getByRole('region', { name: '頼んだこと' })
const rows = (page: Page) => asked(page).locator('li[data-asked-row]')

test('three rows in their order, the rest folded; ② the wait and ⌘K; ⑤ the note', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  await expect(rows(page)).toHaveCount(3)
  await expect(rows(page).nth(0)).toContainText('止まりました')
  await expect(rows(page).nth(0)).toContainText('競合の調べもの（パソコンが閉じていたため）')
  // ② The member's turn, the longest waiting first, with its wait.
  await expect(rows(page).nth(1)).toContainText('提案書のたたき台')
  await expect(rows(page).nth(1).locator('[data-asked-waited]')).toHaveText('2時間待ち')
  await expect(rows(page).nth(2)).toContainText('ファイルの整理')
  const more = asked(page).getByRole('button', { name: 'ほかに 5 件' })
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await more.click()
  await expect(rows(page)).toHaveCount(8)
  // ⑤ A note on 進めています, the state unchanged.
  const meeting = rows(page).filter({ hasText: '会議の準備' })
  await expect(meeting).toContainText('進めています')
  await expect(meeting.locator('[data-asked-detail]')).toHaveText('（45分 動きがありません）')
  if (SCREENSHOTS) await inbox(page).screenshot({ path: `${SCREENSHOTS}/tomari-asked.png` })
  await inbox(page).locator('[data-palette-row="tomariNextYourTurn"]').click()
  await expect(page.locator('#opened')).toHaveText('s-prop')
  expectNoPageErrors(state)
})

test('a consultation とまり handed a request to, open in any tab, tells main its status (state and kind, no words) once per change', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  await expect.poll(async () => (await seen(page)).observed.map(o => o.sessionId).sort()).toEqual(['s-files', 's-prop', 's-research2'])
  const s = await seen(page)
  expect(s.observed.find(o => o.sessionId === 's-prop')).toEqual({ sessionId: 's-prop', state: 'needs-you', kind: 'review' })
  expect(JSON.stringify(s.observed)).not.toContain('骨子')
  expectNoPageErrors(state)
})

test('① a check is answered on its row with the member\'s own words; a question card is quoted and opened; a permission only opened', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  const files = rows(page).filter({ hasText: 'ファイルの整理' })
  await expect(files.getByRole('button', { name: '［答える］' })).toHaveCount(0)
  await expect(files).toContainText('［開く］')
  await expect(files.locator('[data-asked-question]')).toHaveCount(0)
  await asked(page).getByRole('button', { name: 'ほかに 5 件' }).click()
  const cases = rows(page).filter({ hasText: '事例の選び直し' })
  await expect(cases.locator('[data-asked-question]')).toHaveText('どの事例を使いますか？')
  await expect(cases.getByRole('button', { name: '［答える］' })).toHaveCount(0)
  await expect(cases).toContainText('［開く］')
  const prop = rows(page).filter({ hasText: '提案書のたたき台' })
  await prop.getByRole('button', { name: '［答える］' }).click()
  await expect(prop.locator('[data-asked-question]')).toHaveText('確認をお願いします：骨子')
  await prop.getByRole('textbox', { name: '答える' }).fill('  去年のサンプル商事の事例で  ')
  if (SCREENSHOTS) await inbox(page).screenshot({ path: `${SCREENSHOTS}/tomari-asked-answer.png` })
  await prop.getByRole('button', { name: '伝える' }).click()
  await expect(prop.getByRole('status')).toContainText('伝えました')
  const s = await seen(page)
  expect(s.answers).toEqual([{ requestId: 'q-prop', words: '去年のサンプル商事の事例で', mark: 'mark-1' }])
  expect(s.marks).toEqual([{ conversationId: 'tomari-preview0000000000000000000000', text: '去年のサンプル商事の事例で' }])
  // The answer waits for the consultation's turn: the row says so, still the member's turn.
  await expect(prop.locator('[data-asked-detail]')).toHaveText('（答えを預かっています。質問が終わったら届きます）')
  // A second press is not offered twice by main either (node test); the box closed after it went.
  await expect(prop.getByRole('textbox', { name: '答える' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('④ 「昨日から」 under the inbox box and at the head of the conversation, without what the member cannot read', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  const since = inbox(page).locator('[data-tomari-since]')
  await expect(since).toContainText('昨日から')
  await expect(since.locator('[data-since-line="result"]')).toHaveText('結果が届いたもの 1：議事録のまとめ')
  await expect(since.locator('[data-since-line="stopped"]')).toHaveText('閉じていた間に止まったもの 1：競合の調べもの')
  await expect(page.getByRole('region', { name: 'とまりの会話' }).locator('[data-tomari-since]')).toBeVisible()
  // Put away: both go (the same answer).
  await since.getByRole('button', { name: '閉じる' }).click()
  await expect(page.locator('[data-tomari-since]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the pinned row says what waits, by state and count, whole (it wraps, never cut mid-phrase)', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  const line = page.getByRole('region', { name: 'AIへの相談' }).locator('[data-tomari-row-line]')
  await expect(line).toHaveText('止まりました 1件・あなたの番 4件・ほか 3件')
  // Not cut: the whole text is drawn (it may wrap), never clipped with an ellipsis.
  expect(await line.evaluate(el => el.scrollWidth <= el.clientWidth && getComputedStyle(el).textOverflow !== 'ellipsis')).toBe(true)
  expectNoPageErrors(state)
})

test('⑥ 「とまりから」 on the consultations とまり started, and none on the member\'s own', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  const list = page.getByRole('region', { name: 'AIへの相談' })
  const row = (title: string) => list.locator('[draggable], li, div').filter({ hasText: title }).last()
  await expect(list).toContainText('自分で始めた相談')
  await expect(list.locator('[data-started-by-pinned]')).toHaveCount(2)
  await expect(row('提案書のたたき台').locator('[data-started-by-pinned]')).toContainText('とまりから')
  await expect(row('自分で始めた相談').locator('[data-started-by-pinned]')).toHaveCount(0)
  if (SCREENSHOTS) await list.screenshot({ path: `${SCREENSHOTS}/tomari-from-tag.png` })
  expectNoPageErrors(state)
})

test('the settle card\'s answer takes its 「あなたの番です」 off 「頼んだこと」', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  await asked(page).getByRole('button', { name: 'ほかに 5 件' }).click()
  const card = rows(page).filter({ hasText: 'カードを確かめて押す' })
  await expect(card).toContainText('あなたの番です')
  await page.getByRole('group', { name: 'まとめて片づける案（1件）' }).getByRole('button', { name: 'やめる' }).click()
  await expect.poll(async () => (await seen(page)).cardsAnswered).toEqual(['c1'])
  await expect(rows(page).filter({ hasText: 'カードを確かめて押す' })).toHaveCount(0)
  await asked(page).getByRole('button', { name: '済んだもの（3）' }).click()
  await expect(rows(page).filter({ hasText: '済みました' }).filter({ hasText: 'まとめて片づける案' })).toHaveCount(1)
  expectNoPageErrors(state)
})

test('every row has a real name; ［開く］ always does something; 済みました goes by ［確認した］ or by opening it', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  await asked(page).getByRole('button', { name: 'ほかに 5 件' }).click()
  // What is over waits apart, folded.
  await expect(rows(page).filter({ hasText: '済みました' })).toHaveCount(0)
  await asked(page).getByRole('button', { name: '済んだもの（2）' }).click()
  // Never the heading's own word as a row's name.
  const names = await asked(page).locator('[data-asked-name]').allInnerTexts()
  expect(names).toHaveLength(10)
  expect(names).not.toContain('頼んだこと')
  // A card: named by its kind; ［開く］ shows とまり's conversation at the card's message.
  const card = rows(page).filter({ hasText: 'カードを確かめて押す' })
  await expect(card).toContainText('まとめて片づける案')
  await card.getByRole('button', { name: /［開く］/ }).click()
  await expect(page.locator('#opened')).toHaveText('tomari-preview0000000000000000000000#m-card')
  // A handed consultation no longer on this PC: said plainly, nothing opened.
  const gone = rows(page).filter({ hasText: 'とまりが渡した相談' })
  await gone.getByRole('button', { name: /［開く］/ }).click()
  await expect(gone.getByRole('alert')).toHaveText('この相談はもう見つかりません（消されたか、このパソコンにありません）。')
  await expect(page.locator('#opened')).toHaveText('tomari-preview0000000000000000000000#m-card')
  // ［確認した］ puts a 済みました away.
  await gone.getByRole('button', { name: '「とまりが渡した相談」を確認しました（一覧から外す）' }).click()
  await expect.poll(async () => (await seen(page)).cleared).toEqual(['q-gone'])
  await expect(rows(page).filter({ hasText: 'とまりが渡した相談' })).toHaveCount(0)
  // Opening a 済みました is looking at it: it goes too.
  const asked0 = rows(page).filter({ hasText: '頼む案' })
  await expect(asked0).toContainText('済みました')
  await asked0.getByRole('button', { name: /［開く］/ }).click()
  await expect(page.locator('#opened')).toHaveText('tomari-preview0000000000000000000000#m-card,tomari-preview0000000000000000000000#m-card0')
  await expect.poll(async () => (await seen(page)).cleared).toEqual(['q-gone', 'card-c0'])
  await expect(rows(page).filter({ hasText: '頼む案' })).toHaveCount(0)
  // Nothing over is left: no fold for it.
  await expect(asked(page).locator('[data-asked-over]')).toHaveCount(0)
  // One waiting for the member offers no way to put it away; a stopped one goes by ［片づける］.
  await expect(card.locator('[data-asked-clear]')).toHaveCount(0)
  await rows(page).filter({ hasText: '競合の調べもの' }).getByRole('button', { name: '「競合の調べもの」を片づける（一覧から外す）' }).click()
  await expect.poll(async () => (await seen(page)).cleared).toEqual(['q-gone', 'card-c0', 'q-research'])
  await expect(rows(page).filter({ hasText: '止まりました' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('under とまり\'s line that a consultation asks: its name, its question and the same ［答える］; a finished one names it and opens it', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  const conversation = page.getByRole('region', { name: 'とまりの会話' })
  const asks = conversation.locator('[data-preview-line="yourTurn"]')
  await expect(asks.locator('[data-line-name]')).toHaveText('提案書のたたき台')
  await expect(asks.locator('[data-line-question]')).toContainText('確認をお願いします：骨子')
  await asks.getByRole('button', { name: '［答える］' }).click()
  await asks.getByRole('textbox', { name: '答える' }).fill('骨子はこのままで')
  await asks.getByRole('button', { name: '伝える' }).click()
  await expect(asks.getByRole('status')).toContainText('伝えました')
  const s = await seen(page)
  expect(s.answers).toEqual([{ requestId: 'q-prop', words: '骨子はこのままで', mark: 'mark-1' }])
  expect(s.marks).toEqual([{ conversationId: 'tomari-preview0000000000000000000000', text: '骨子はこのままで' }])
  const finished = conversation.locator('[data-preview-line="finished"]')
  await expect(finished.locator('[data-line-name]')).toHaveText('議事録のまとめ')
  await expect(finished.locator('[data-line-question]')).toHaveCount(0)
  await finished.getByRole('button', { name: '［見る］' }).click()
  await expect(page.locator('#opened')).toHaveText('s-minutes')
  expectNoPageErrors(state)
})

test('［まとめを聞く］ under a group\'s 「全部終わった」 line: one press, a mark for the app\'s words, then とまり is asked as the app (once)', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  const group = page.getByRole('region', { name: 'とまりの会話' }).locator('[data-preview-line="group"]')
  await group.getByRole('button', { name: '［まとめを聞く］' }).click()
  await expect(page.locator('#pinned-request')).toHaveText('appSend:ts-msg-g:頼んだ2件（まとまり msg-g）の結果を読んで、1つの報告にまとめてください。')
  const s = await seen(page)
  expect(s.summaries).toEqual([{ groupId: 'msg-g', mark: 'mark-1' }])
  expect(s.marks).toEqual([{ conversationId: 'tomari-preview0000000000000000000000', text: '頼んだ2件（まとまり msg-g）の結果を読んで、1つの報告にまとめてください。' }])
  // Once: the button is gone.
  await expect(group.getByRole('button', { name: '［まとめを聞く］' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a handed consultation\'s mirrorable card is drawn under its row by the chat\'s own drawing; the other cards are pressed in the consultation (［開く］)', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  await asked(page).getByRole('button', { name: 'ほかに 5 件' }).click()
  const meeting = rows(page).filter({ hasText: '会議の準備' })
  await expect(meeting.locator('[data-drawn-card="data-approval"]')).toHaveCount(1)
  // A part of a kind not mirrorable is never drawn here, whatever main handed.
  await expect(meeting.locator('[data-drawn-card]')).toHaveCount(1)
  await expect(meeting.locator('[data-tomari-cards-others]')).toContainText('ほかに確かめてほしいカードが1件あります')
  // The consultation saved a new card: it shows here without any change of とまり.
  await page.evaluate(() => (window as unknown as { __acbHandedCardCame: () => void }).__acbHandedCardCame())
  await expect(meeting.locator('[data-drawn-card="data-approval"]')).toHaveCount(2)
  await meeting.locator('[data-tomari-cards-others]').getByRole('button', { name: '［開く］' }).click()
  await expect(page.locator('#opened')).toHaveText('s-meeting#m-cards')
  expectNoPageErrors(state)
})

test('［ある分で仕上げる］ under a finishing\'s line: the member\'s own words, one press with the finished members shown, then gone', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  const line = page.getByRole('region', { name: 'とまりの会話' }).locator('[data-preview-line="finish"]')
  await expect(line.locator('[data-finish-words]')).toHaveText('仕上げの頼み：「終わったら比較表に仕上げて」')
  const start = line.getByRole('button', { name: '［ある分で仕上げる］' })
  await expect(line.getByRole('button', { name: '［やめる］' })).toBeVisible()
  // A double click is one press (the button waits for main's answer).
  await start.dblclick()
  await expect(start).toHaveCount(0)
  const s = await seen(page)
  expect(s.finishes).toEqual([{ groupId: 'msg-f', action: 'start', seen: ['q-minutes'], mark: 'mark-1' }])
  expect(s.marks).toEqual([{ conversationId: 'tomari-preview0000000000000000000000', text: 'tomari-finish:start:msg-f' }])
  expectNoPageErrors(state)
})

test('how a handed consultation ended (owner 2026-12-17 B): the state, what needs the member as links, what it made with record links', async ({ page }) => {
  const state = await openPreview(page, 'tomari-asked')
  const inbox = page.getByRole('region', { name: '受け箱' })
  // 提案書のたたき台 asks for a check: 「あなたが要る・確認」; its need opens the consultation.
  const check = inbox.locator('[data-report-need="check"]').first()
  await expect(check).toHaveText('確認')
  await check.click()
  await expect(page.locator('#opened')).toHaveText('s-prop')
  // ファイルの整理 waits for a permission (its status's kind), named 許可1件 (the AI asks to run a tool; 承認 is a business approval).
  await expect(inbox.locator('[data-report-need="approval"]').first()).toHaveText('許可1件')
  // 議事録のまとめ finished and made three things; under とまり's 「終わりました」 line too.
  const finished = page.getByRole('region', { name: 'とまりの会話' }).locator('[data-preview-line="finished"]')
  await expect(finished.locator('[data-tomari-report]')).toHaveAttribute('data-tomari-report', 'finished')
  await expect(finished.locator('[data-report-outputs]')).toHaveText('作ったもの3件')
  // The made list names the record read now, counts the one the member cannot read, and opens the record's card.
  await finished.getByRole('button', { name: /作ったもの（3）/ }).click()
  await expect(finished.locator('[data-made-item="rtask-0000bb"]')).toContainText('記録：請求書を作る')
  await expect(finished.locator('[data-made-item="rtask-0000ff"]')).toHaveCount(0)
  await expect(finished.locator('[data-made-hidden]')).toContainText('ほかに1件')
  await finished.locator('[data-made-item="rtask-0000bb"]').getByRole('button', { name: '［開く］' }).click()
  await expect(page.locator('#opened')).toContainText('record:task-0000bb')
  // Access taken away, with nothing telling the app: unfolding the list again reads the titles again.
  await page.evaluate(() => (window as unknown as { __acbRevoke: () => void }).__acbRevoke())
  await finished.getByRole('button', { name: /作ったもの（3）/ }).click()
  await finished.getByRole('button', { name: /作ったもの（3）/ }).click()
  await expect(finished.locator('[data-made-item="rtask-0000bb"]')).toHaveCount(0)
  await expect(finished.locator('[data-made-hidden]')).toContainText('ほかに2件')
  // The three shown rows are handed ones, each with its report.
  await expect(inbox.locator('[data-tomari-report]')).toHaveCount(3)
  // Unfolded: two more reports (事例の選び直し asks, 議事録のまとめ finished); none on a card in とまり's own conversation,
  // a request handed to no consultation, or one still working.
  await inbox.getByRole('button', { name: 'ほかに 5 件' }).click()
  await expect(inbox.locator('[data-tomari-report]')).toHaveCount(5)
  // More records than one reading holds: the 201st readable one is named too.
  await inbox.getByRole('button', { name: /作ったもの（201）/ }).click()
  await expect(inbox.locator('[data-made-item="rtask-m00200"]')).toContainText('会議メモ00200')
  // An older reading coming back late never puts back what it read: held, then a newer one with one more file lands first.
  const W = (name: string) => page.evaluate(n => (window as unknown as Record<string, () => void>)[n](), name)
  await W('__acbHoldMade')
  await W('__acbMoreMade')
  await expect(finished.locator('[data-report-outputs]')).toHaveText('作ったもの4件')
  await W('__acbReleaseMade')
  await page.waitForTimeout(200)
  await expect(finished.locator('[data-report-outputs]')).toHaveText('作ったもの4件')
  // Its consultation gone from this computer: the report stays (no link), what it made still counted.
  await W('__acbGoneMinutes')
  const goneRow = inbox.locator('[data-tomari-report="finished"]')
  await expect(goneRow).toHaveCount(1)
  await expect(goneRow.locator('[data-report-outputs]')).toHaveText('作ったもの4件')
  // The list's badge on the consultation: the state word, with the whole line as its name.
  const list = page.getByRole('region', { name: 'AIへの相談' })
  await expect(list.locator('[data-tomari-report="needsYou"]').first()).toHaveAttribute('aria-label', /渡した相談の結果：あなたが要る/)
  expectNoPageErrors(state)
})
