// The record screens (tests/record-card-ui.tsx, features/records RecordCard; tasks-ui.md "The card",
// 「Every record opens in one layout」). Guards: a meeting's summary is its body with 決めたこと and やること
// apart, its documents open outside; 「つながっているもの」 shows three per kind and folds the rest;
// a 来た連絡 shows its summary (no body) with 「Slack で開く」 and the screen's thread slot.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

test('a meeting: the summary as its body, 決めたこと and やること apart, the documents opened outside', async ({ page }) => {
  const state = await openPreview(page, 'record-card')
  const card = page.getByTestId('record-card')
  const body = card.getByRole('article')
  await expect(body.getByRole('region', { name: '要約' })).toContainText('窓口を2つから3つに増やす方向で合意')
  await expect(card).toContainText('参加 佐藤・阿部・会社のアドレス以外の人 2人')
  await expect(card.locator('[data-seen]')).toHaveText('営業部のみんな')
  await expect(body.getByRole('region', { name: '決めたこと' })).toContainText('窓口は3つにする')
  await expect(body.getByRole('region', { name: 'やること' })).toContainText('宿題 4')

  await card.getByRole('button', { name: /Gemini のメモを開く/ }).click()
  await card.getByRole('button', { name: /文字起こしを開く/ }).click()
  await card.getByRole('button', { name: /カレンダーの予定を開く/ }).click()
  await expect(page.locator('#opened')).toHaveText([
    'https://docs.google.com/document/d/notesDoc12345/edit',
    'https://docs.google.com/document/d/transcriptDoc123/edit',
    'https://calendar.google.com/calendar/r/day/2026/11/5',
  ].join('\n'))
  expectNoPageErrors(state)
})

test('「つながっているもの」: three per kind, the rest under 「ほか n 件」 until opened', async ({ page }) => {
  const state = await openPreview(page, 'record-card')
  const tasks = page.getByRole('complementary', { name: 'つながっているもの' }).getByRole('region', { name: 'やること' })
  await expect(tasks.getByRole('listitem')).toHaveCount(3)
  await tasks.getByRole('button', { name: 'ほか 1 件' }).click()
  await expect(tasks.getByRole('listitem')).toHaveCount(4)
  await tasks.getByRole('button', { name: 'たたむ' }).click()
  await expect(tasks.getByRole('listitem')).toHaveCount(3)
  expectNoPageErrors(state)
})

test('a 来た連絡 from Slack: its summary (the body stays in Slack), 「Slack で開く」, the thread slot', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'slack' })
  const card = page.getByTestId('record-card')
  await expect(card).toContainText('来た連絡')
  await expect(card).toContainText('返事が要る')
  await expect(card.locator('[data-seen]')).toHaveText('あなただけ')
  await expect(card).toContainText('山田 様（C社） から・Slack')
  // Owner FB 2026-11-04: the state chip read the raw 「unsure」.
  await expect(card).toContainText('確認待ち')
  await expect(card).not.toContainText('unsure')
  await expect(card.getByRole('region', { name: '要約' })).toContainText('要約（本文は Slack にあります）先日の打ち合わせ資料')
  await expect(page.getByTestId('thread')).toHaveText('スレッドの前後と返事の下書き：資料送付のお願い')
  await card.getByRole('button', { name: /Slack で開く/ }).click()
  await expect(page.locator('#opened')).toHaveText('https://slack.com/archives/C0123ABCD/p1730800000123456')
  // Only the web page here: 「…」 offers no other way to open it.
  await card.getByRole('button', { name: 'その他の操作' }).click()
  await expect(page.getByRole('menuitem', { name: /取り込まない/ })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /ブラウザで開く/ })).toHaveCount(0)
  expectNoPageErrors(state)
})

// Owner decision 2026-12-02: with the desktop app's link, the card's one 「…」 offers 「ブラウザで開く」, the web page alone
// (the app opened another workspace, or is not signed in). Catches the item missing, a second 「…」, or opening the app
// link again.
test('a 来た連絡 opened in the app: its 「…」 「ブラウザで開く」 opens only the web page', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'slack', app: '1' })
  const card = page.getByTestId('record-card')
  await card.getByRole('button', { name: /Slack で開く/ }).click()
  await expect(page.locator('#opened')).toHaveText('slack://channel?team=T0DIV123&id=C0123ABCD')
  await expect(card.locator('[data-more]')).toHaveCount(1)
  await card.getByRole('button', { name: 'その他の操作' }).click()
  await expect(page.getByRole('menuitem', { name: /取り込まない/ })).toBeVisible()
  await page.getByRole('menuitem', { name: /ブラウザで開く/ }).click()
  await expect(page.locator('#opened')).toHaveText('slack://channel?team=T0DIV123&id=C0123ABCD\nhttps://slack.com/archives/C0123ABCD/p1730800000123456')
  expectNoPageErrors(state)
})

// Owner FB #20: a 確認待ち message whose talk was over could not be closed. Catches the main button,
// the 「…」 item or 元に戻す missing, and a press at another version than the one shown.
test('a 来た連絡 to confirm: ［済んだ］ closes it (「済んだ」, ［元に戻す］ brings it back); 「…」 ［取り込まない］', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'slack' })
  const card = page.getByTestId('record-card')
  await card.getByRole('button', { name: '済んだ', exact: true }).click()
  // 済んだ ends it: the screen closes its tab and automatic consultations (owner FB #29).
  await expect(page.locator('#opened')).toHaveText('act interaction-0000bb settle@3\nended interaction-0000bb')
  await expect(card).toContainText('対応済み')
  await expect(card.getByRole('button', { name: '済んだ', exact: true })).toHaveCount(0)
  await card.getByRole('button', { name: '元に戻す' }).click()
  await expect(page.locator('#opened')).toHaveText('act interaction-0000bb settle@3\nended interaction-0000bb\nundo interaction-0000bb 4@4')
  await expect(card).toContainText('確認待ち')

  await card.getByRole('button', { name: 'その他の操作' }).click()
  await page.getByRole('menuitem', { name: /取り込まない/ }).click()
  await expect(page.locator('#opened')).toContainText('act interaction-0000bb drop@5')
  // 取り込まない only moves it aside: nothing closes.
  await expect(page.locator('#opened')).not.toContainText('drop@5\nended')
  await expect(card).toContainText('やることにしなかった')
  await expect(card.getByRole('button', { name: '済んだ', exact: true })).toHaveCount(0)
  // Right after, 取り消す takes it back.
  await card.getByRole('status').getByRole('button', { name: '取り消す' }).click()
  await expect(page.locator('#opened')).toContainText('undo interaction-0000bb 6@6')
  await expect(card).toContainText('確認待ち')
  expectNoPageErrors(state)

  // Its 返事のお願い still open: the member is told to end it there (［済んだ］ never ends another record).
  const replies = await openPreview(page, 'record-card', { record: 'slack', replies: 'open' })
  await expect(page.getByTestId('record-card').getByRole('note')).toContainText('［もう返した］')
  expectNoPageErrors(replies)
})

// Owner report 2026-11-05: a 返事のお願い sat in 「AI が確かめている」 after the member's reply, with nothing to press.
test('a 返事のお願い in the AI\'s turn: its person\'s ［終わりにする］ ends it (「終わった」), 取り消す gives it back; ［もう返した］ beside it', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'reply' })
  const card = page.getByTestId('record-card')
  await expect(card).toContainText('AI が確かめている')
  await card.getByRole('button', { name: '終わりにする' }).click()
  await expect(page.locator('#opened')).toHaveText('act reply_request-0000c1 close@3\nended reply_request-0000c1')
  await expect(card).toContainText('終わった')
  await expect(card.getByRole('button', { name: '終わりにする' })).toHaveCount(0)
  await card.getByRole('status').getByRole('button', { name: '取り消す' }).click()
  await expect(page.locator('#opened')).toContainText('undo reply_request-0000c1 4@4')
  await expect(card).toContainText('AI が確かめている')
  // Small-fix memo 52: ［もう返した］ is a button of its own (the 来た連絡's note names it), one press.
  await card.getByRole('button', { name: 'もう返した', exact: true }).click()
  await expect(page.locator('#opened')).toContainText('act reply_request-0000c1 replied_elsewhere@')
  expectNoPageErrors(state)

  // An older server's type (close only from 返事をする / 返事待ち): no button it would refuse.
  const older = await openPreview(page, 'record-card', { record: 'reply', type: 'v4' })
  await expect(page.getByTestId('record-card')).toContainText('AI が確かめている')
  await expect(page.getByTestId('record-card').getByRole('button', { name: '終わりにする' })).toHaveCount(0)
  expectNoPageErrors(older)
})

test('a 案件: what for, who and how far, the approval request as its card, everyone\'s やること by turn, what the AI did', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'bundle' })
  const card = page.getByTestId('record-card')
  const body = card.getByRole('article')
  await expect(body).toContainText('なんのため新人研修の窓口を3つにする')
  await expect(body).toContainText('責任者阿部さん')
  await expect(body).toContainText('進み具合3つのうち 1つ終わった')
  await expect(page.getByTestId('approval')).toHaveText('承認のお願いのカード：approval-0000dd')
  const everyone = body.getByRole('region', { name: 'みんなのやること' })
  await expect(everyone.getByRole('region', { name: 'あなたの番' })).toContainText('見積書を作り直すあなたの番・11/7 17:00')
  await expect(everyone.getByRole('region', { name: 'ほかの人の番・返事待ち' })).toContainText('スケジュール案を出す阿部さんの番')
  await expect(everyone.getByRole('region', { name: '終わったこと' })).toContainText('お礼メールを送る')
  // One line in fixed words; what it did (and the AI's step names) only in 経緯, opened from the band. It only prepared
  // (the approval waits): never 「反映しました」, and who checks it.
  const band = card.getByRole('status')
  await expect(band).toHaveText(/^AI が変更を準備しました（11\/5 15:38）。柏木さんの確かめを待っています経緯で見る$/)
  await band.getByRole('button', { name: '経緯で見る' }).click()
  await expect(card.getByRole('region', { name: '経緯' })).toContainText('承認のお願い 1件を作りました')
  // The right column starts with the 案件's own やること, each saying whose turn it is.
  const side = card.getByRole('complementary', { name: 'つながっているもの' })
  await expect(side.getByRole('region').first()).toHaveAccessibleName('やること')
  await expect(side.getByRole('region', { name: 'やること' })).toContainText('スケジュール案を出す阿部さんの番')
  expectNoPageErrors(state)

  const working = await openPreview(page, 'record-card', { record: 'bundle', ai: 'working' })
  await expect(page.getByTestId('record-card').getByRole('status')).toHaveText('AI が反映しています…（あと少し）')
  expectNoPageErrors(working)
})

test('a 案件 the AI wrote to and left the rest for a check: the band says both', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'bundle', ai: 'wrote' })
  await expect(page.getByTestId('record-card').getByRole('status')).toHaveText(/^AI が反映しました（11\/5 15:38）。ほかの変更は、柏木さんの確かめを待っています経緯で見る$/)
  expectNoPageErrors(state)
})

// Owner 2026-11-02: with a consultation already, its row opens it, so 「相談する」 would only repeat
// it — only 「＋新しい相談」 (fresh); with none, only 「相談する」. Catches both buttons shown again.
test('「AIへの相談」 in 「つながっているもの」: with consultations only 「＋新しい相談」, with none only 「相談する」', async ({ page }) => {
  const state = await openPreview(page, 'record-card')
  const group = page.getByRole('complementary', { name: 'つながっているもの' }).getByRole('region', { name: 'AIへの相談' })
  await expect(group).toContainText('A社 打ち合わせのあと')
  await expect(group.getByRole('button', { name: '相談する' })).toHaveCount(0)
  await group.getByRole('button', { name: '新しい相談' }).click()
  await expect(page.locator('#opened')).toHaveText('consult meeting-0000aa fresh')
  expectNoPageErrors(state)

  const none = await openPreview(page, 'record-card', { consult: 'none' })
  const empty = page.getByRole('complementary', { name: 'つながっているもの' }).getByRole('region', { name: 'AIへの相談' })
  await expect(empty.getByRole('button', { name: '新しい相談' })).toHaveCount(0)
  await empty.getByRole('button', { name: '相談する' }).click()
  await expect(page.locator('#opened')).toHaveText('consult meeting-0000aa start')
  expectNoPageErrors(none)
})

test('a meeting\'s 案件 sits at its head (not on the right); a link is taken off from its 「…」 and put back', async ({ page }) => {
  const state = await openPreview(page, 'record-card')
  await expect(page.getByTestId('bundle-field')).toHaveText('A社 研修導入・外せる')
  const side = page.getByRole('complementary', { name: 'つながっているもの' })
  await expect(side).not.toContainText('A社 研修導入')
  await side.getByRole('button', { name: '「窓口は3つにする」の操作' }).click()
  await page.getByRole('menuitem', { name: /つながりを外す/ }).click()
  await expect(page.locator('#opened')).toHaveText('unlink decision-000001 meeting=meeting-0000aa@3')
  await side.getByRole('status').getByRole('button', { name: '取り消す' }).click()
  await expect(page.locator('#opened')).toHaveText('unlink decision-000001 meeting=meeting-0000aa@3\nundo decision-000001 4@4')
  expectNoPageErrors(state)
})

test('「新しいプロジェクトにする」: the name from the meeting, its 相手, similar ones first, and the 宿題 put in', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { field: 'real' })
  const field = page.getByTestId('record-card').getByRole('group', { name: 'プロジェクト' })
  await field.getByRole('button', { name: '新しいプロジェクトにする' }).click()
  const dialog = page.getByRole('dialog', { name: '新しいプロジェクトにする' })
  await expect(dialog.getByLabel('名前')).toHaveValue('A社 研修導入のお打ち合わせ')
  await expect(dialog).toContainText('株式会社エー（A社）')
  await expect(dialog.getByRole('group', { name: '似たプロジェクト' })).toContainText('A社 研修導入の相談（去年）')
  await expect(dialog.getByRole('group', { name: '似たプロジェクト' })).not.toContainText('B社 新人研修')
  await expect(dialog.getByRole('checkbox')).toBeChecked()
  await expect(dialog).toContainText('この会議の宿題（3）も入れる')
  await dialog.getByRole('button', { name: '作る' }).click()
  // A meeting is seen by its attendees only: who will see part of it is said before anything is made.
  await expect(page.getByText('プロジェクトにつなぐと、この会議の内容の一部（次のアクションなど）がこのプロジェクトを見られる人に見えます。')).toBeVisible()
  await expect(page.locator('#opened')).toHaveText('')
  await page.getByRole('button', { name: 'つなぐ', exact: true }).click()
  await expect(page.locator('#opened')).toHaveText([
    'create project A社 研修導入のお打ち合わせ folder=営業部 counterpart=company-0000ff',
    'linkMeeting meeting-0000aa=project-0000nn',
    'link task-000001 bundle=project-0000nn@2', 'link task-000002 bundle=project-0000nn@2', 'link task-000003 bundle=project-0000nn@2',
  ].join('\n'))
  await expect(page.getByRole('status')).toContainText('「A社 研修導入のお打ち合わせ」を作り、つなぎました（宿題 3件も入れました）')
  expectNoPageErrors(state)
})

test('a row of 「つながっているもの」 says no raw type name under it (never 「タスク」)', async ({ page }) => {
  const state = await openPreview(page, 'record-card')
  await expect(page.getByRole('complementary', { name: 'つながっているもの' })).not.toContainText('タスク')
  expectNoPageErrors(state)
})

// 「落とすと、つながります」 on any record (owner decision 2026-11-03): a やること from the list dropped on
// a 案件 becomes that 案件's (the link is the やること's own `bundle`), with ［取り消す］ on the やること.
test('a やること dropped on a 案件 is linked to it, held by the やること, with ［取り消す］', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'bundle' })
  const links = page.getByRole('complementary', { name: 'つながっているもの' })
  const data = await page.evaluateHandle(() => { const dt = new DataTransfer(); dt.setData('application/x-acb-record', JSON.stringify({ id: 'task-0000zz', title: '会場を押さえる' })); return dt })
  await links.dispatchEvent('dragover', { dataTransfer: data })
  await links.dispatchEvent('drop', { dataTransfer: data })
  await expect(page.locator('#opened')).toHaveText('drop deal-0000cc task-0000zz dropped:bundle')
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/drop-on-deal.png` })
  await links.getByRole('status').filter({ hasText: 'をつなぎました' }).getByRole('button', { name: '取り消す' }).click()
  await expect(page.locator('#opened')).toContainText('undo task-0000zz 9@9')
  expectNoPageErrors(state)
})

// 非公開 案件・プロジェクト (records.md "Private 案件・プロジェクト"): 参加者 on the 案件's card.
test('a 非公開 案件 shows who takes part; who may change it adds and takes off, others only see the names', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'bundle', private: 'edit' })
  const box = page.getByRole('region', { name: '参加者' })
  await expect(box).toContainText('見られる人：『A社 研修導入』の参加者（3人）')
  await expect(box).toContainText('佐藤')
  await expect(box).toContainText('ほかに管理者 1人')
  await box.getByRole('button', { name: '参加者を足す' }).click()
  await box.getByLabel('足す人').selectOption({ label: '加藤' })
  await expect(page.locator('#opened')).toHaveText('members scope-1 viewers=u-sato|u-abe|u-kato editors=u-sato|u-kato')
  await expect(box).toContainText('加藤')
  await box.getByRole('button', { name: '阿部さんを外す' }).click()
  await expect(page.getByText('阿部さんのパソコンにあるこの案件のフォルダも消えます')).toBeVisible()
  await page.getByRole('button', { name: '外す', exact: true }).click()
  await expect(page.locator('#opened')).toContainText('members scope-1 viewers=u-sato|u-kato editors=u-sato|u-kato')
  expectNoPageErrors(state)

  const reader = await openPreview(page, 'record-card', { record: 'bundle', private: 'read' })
  const named = page.getByRole('region', { name: '参加者' })
  await expect(named).toContainText('阿部')
  await expect(named.getByRole('button', { name: '参加者を足す' })).toHaveCount(0)
  await expect(named.getByRole('button', { name: /を外す$/ })).toHaveCount(0)
  expectNoPageErrors(reader)
})

// 「使う機能」 (owner decision 2026-11-07): a record of a feature turned off is 「見るだけ」 — the card
// says so and offers nothing to press. Catches the note missing and ［済んだ］ / ［取り込まない］ still shown.
// Writing for members: a card that could not be read says what to do next and offers ［もう一度］, which reads it again.
test('a card not reached: the calm line with ［もう一度］, which reads it again', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { unreached: '1' })
  const failed = page.getByRole('alert')
  await expect(failed).toContainText('うまくいきませんでした。少し待ってから、もう一度押してください')
  await failed.getByRole('button', { name: 'もう一度' }).click()
  await expect(page.getByTestId('record-card').getByRole('region', { name: '要約' })).toContainText('窓口を2つから3つに増やす方向で合意')
  expectNoPageErrors(state)
})

test('a record of a feature turned off: 「この機能は今オフです」 and nothing to press', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'slack', off: '1' })
  const card = page.getByTestId('record-card')
  await expect(card.getByTestId('feature-off')).toContainText('この機能は今オフです')
  await expect(card.getByText('資料送付のお願い').first()).toBeVisible()
  await expect(card.getByRole('button', { name: '済んだ', exact: true })).toHaveCount(0)
  expectNoPageErrors(state)
})

// Retired types (records.md "Retired types"): a record of a type a migration retired is 「見るだけ」 in its own
// words — never 「この機能は今オフです」 — and offers nothing to press.
test('a record of a retired type: 「新しい形に移しました」 and nothing to press', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'slack', retired: 'retired' })
  const card = page.getByTestId('record-card')
  await expect(card.getByTestId('feature-off')).toContainText('新しい形に移しました')
  await expect(card.getByTestId('feature-off')).toContainText('これまでの記録として見られます')
  await expect(card.getByTestId('feature-off')).not.toContainText('この機能は今オフです')
  await expect(card.getByRole('button', { name: '済んだ', exact: true })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a new type after a rollback: 「移すのを取りやめました」, never 「新しい形に移しました」', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'slack', retired: 'withdrawn' })
  const card = page.getByTestId('record-card')
  await expect(card.getByTestId('feature-off')).toContainText('移すのを取りやめました')
  await expect(card.getByTestId('feature-off')).not.toContainText('新しい形に移しました')
  await expect(card.getByRole('button', { name: '済んだ', exact: true })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a record whose feature is on has no such note', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'slack' })
  const card = page.getByTestId('record-card')
  await expect(card.getByRole('button', { name: '済んだ', exact: true })).toBeVisible()
  await expect(card.getByTestId('feature-off')).toHaveCount(0)
  expectNoPageErrors(state)
})

// Owner FB #30: a プロジェクト could not be ended in the app. Its 責任者 gets ［終える］ beside the title and
// ［やめる］ (with an optional reason), 責任者を替える, 期限を変える, なんのためを書く in 「…」; ending tells the screen
// (its tab and automatic consultations close); a finished one offers ［もう一度始める］, which does not.
test('a プロジェクト: its 責任者 ends it with ［終える］ (the screen is told), 取り消す; ［やめる］ in 「…」 asks for an optional reason; ［もう一度始める］', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'project' })
  const card = page.getByTestId('record-card')
  const opened = page.locator('#opened')
  await card.getByRole('button', { name: '終える', exact: true }).click()
  await expect(opened).toHaveText('act project-0000p1 finish@3\nended project-0000p1')
  await expect(card.getByRole('button', { name: '終える', exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'もう一度始める' })).toBeVisible()
  await expect(card.getByRole('status')).toContainText('終えました')
  // 取り消す is offered like the other record actions (the real screen has closed the tab by then).
  await card.getByRole('status').getByRole('button', { name: '取り消す' }).click()
  await expect(opened).toContainText('undo project-0000p1 4@4')
  await expect(card.getByRole('button', { name: '終える', exact: true })).toBeVisible()

  await card.getByRole('button', { name: 'その他の操作' }).click()
  // なんのため・責任者・期限 are corrected in their tiles now (owner 2026-11-27), not from 「…」.
  for (const name of ['責任者を替える', '期限を変える', 'なんのためを書く']) await expect(page.getByRole('menuitem', { name: new RegExp(name) })).toHaveCount(0)
  await page.getByRole('menuitem', { name: /やめる/ }).click()
  const dialog = page.getByRole('dialog', { name: 'やめる' })
  await expect(dialog).toContainText('一覧から外れ、このタブは閉じます。消しません')
  await dialog.getByRole('textbox', { name: '理由' }).fill('予算がなくなった')
  await dialog.getByRole('button', { name: 'やめる' }).click()
  await expect(opened).toContainText('act project-0000p1 cancel@5 note=予算がなくなった\nended project-0000p1')
  await expect(dialog).toHaveCount(0)

  // A finished one: only ［もう一度始める］, and bringing it back closes nothing.
  await card.getByRole('button', { name: 'もう一度始める' }).click()
  await expect(opened).toContainText('act project-0000p1 reopen@6')
  await expect(opened).not.toContainText('reopen@6\nended')
  await expect(card.getByRole('button', { name: '終える', exact: true })).toBeVisible()
  expectNoPageErrors(state)
})

// A change after which the member no longer sees the record (records.md "Audiences": a type read by its 担当): the
// server asks once; ［やめる］ (where the focus starts) sends nothing more, ［変える］ sends it again with the yes and ends it.
test('a change that takes the member out: asked once in the server\'s words; ［やめる］ keeps it, ［変える］ goes through', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'project', losesight: '1' })
  const card = page.getByTestId('record-card')
  const opened = page.locator('#opened')
  await card.getByRole('button', { name: '終える', exact: true }).click()
  const ask = page.getByRole('alertdialog', { name: 'この記録が見られなくなります' })
  await expect(ask).toContainText('「担当の営業」を変えると、あなたはこの記録を見られなくなります。')
  await expect(ask.getByRole('button', { name: 'やめる' })).toBeFocused()
  await ask.getByRole('button', { name: 'やめる' }).click()
  await expect(opened).toHaveText('act project-0000p1 finish@3')
  await card.getByRole('button', { name: '終える', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '変える' }).click()
  await expect(opened).toHaveText('act project-0000p1 finish@3\nact project-0000p1 finish@3\nact project-0000p1 finish@3 loseSight\nended project-0000p1')
  expectNoPageErrors(state)
})

// An action asking for a choice used to vanish from the card without a word (trial 2026-12-21).
test('a 案件\'s own actions: a choice and a number are asked for, what is left as it was is not sent; what has no input here says so', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'project', asks: '1' })
  const card = page.getByTestId('record-card')
  await card.getByRole('button', { name: 'その他の操作' }).click()
  const mark = page.getByRole('menuitem', { name: /印をつける/ })
  await expect(mark).toBeDisabled()
  await expect(mark).toContainText('「印」は、この画面では入れられません')
  await page.getByRole('menuitem', { name: /まとめて直す/ }).click()
  const dialog = page.getByRole('dialog', { name: 'まとめて直す' })
  await expect(dialog).toContainText('人数（入れなければ今のまま）')
  // Nothing filled in: nothing to press for.
  await expect(dialog.getByRole('button', { name: 'まとめて直す' })).toBeDisabled()
  await dialog.getByRole('combobox', { name: '段階' }).selectOption({ label: 'おわり' })
  await dialog.getByRole('button', { name: 'まとめて直す' }).click()
  await expect(page.locator('#opened')).toContainText('act project-0000p1 fix_some@3 {"phase":"b"}')
  await expect(page.locator('#opened')).not.toContainText('heads')
  expectNoPageErrors(state)
})

// Owner 2026-11-27 (「その場で直す」): the tiles are corrected where they are shown — 期限 by its date (a chooser holding the
// value now), なんのため as words in place, 責任者 by choosing among the members in place — never a separate window.
test('a プロジェクト: 期限・なんのため・責任者 corrected in their tiles, prefilled with today\'s, ending nothing', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'project' })
  const card = page.getByTestId('record-card')
  const opened = page.locator('#opened')
  await card.getByRole('button', { name: '期限を変える' }).click()
  const due = page.getByRole('dialog', { name: '期限を変える' })
  await expect(due.getByLabel('日付')).toHaveValue('2026-12-01')
  await due.getByLabel('日付').fill('2026-12-15')
  await due.getByRole('button', { name: 'この日にする' }).click()
  await expect(opened).toHaveText('act project-0000p1 set_due@3 {"due":"2026-12-15"}')
  await expect(card.getByRole('status')).toContainText('期限を変えました')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await card.getByRole('button', { name: 'なんのためを直す' }).click()
  const purpose = card.getByRole('textbox', { name: 'なんのため' })
  await purpose.fill('窓口を4つに')
  await purpose.press('ControlOrMeta+Enter')
  await expect(opened).toContainText('act project-0000p1 set_purpose@4 {"purpose":"窓口を4つに"}')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await card.getByRole('button', { name: '責任者を替える' }).click()
  await card.getByLabel('責任者').selectOption({ label: '阿部さん' })
  // Moving the choice sends nothing (a new 責任者 is told): only ［替える］ does.
  await expect(opened).not.toContainText('set_owner')
  await card.getByRole('button', { name: '替える', exact: true }).click()
  await expect(opened).toContainText('act project-0000p1 set_owner@5 {"owner":"u-abe"}')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(opened).not.toContainText('ended')
  // No longer its 責任者: nothing left to press (the server would refuse it).
  await expect(card.getByRole('button', { name: '終える', exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'その他の操作' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a プロジェクト someone else is responsible for: no button to end or change it', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'project', owner: 'other' })
  const card = page.getByTestId('record-card')
  await expect(card).toContainText('新人研修の見直し')
  await expect(card.getByRole('button', { name: '終える', exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'その他の操作' })).toHaveCount(0)
  // Its tiles are plain text for them: nothing to press in place.
  for (const name of ['期限を変える', 'なんのためを直す', '責任者を替える']) await expect(card.getByRole('button', { name })).toHaveCount(0)
  await expect(card.locator('[data-tile="期限"]')).toContainText('12/1')
  expectNoPageErrors(state)
})

// A プロジェクト links Google Drive files like a やること (owner decision 2026-11-13; records.md "Drive and PC file links"):
// ［Google Drive のファイルをつなぐ］ offers the member's own files first, then Google's chooser; a pasted or dropped Drive link
// opens the chooser on that file; the member's own linked file by name, someone else's as 「Google Drive のファイル」, both
// opened in Drive, and taken off from 「…」. Not set up for the company: the button is off with the plain note.
test('a プロジェクト links Google Drive files: own list, chooser, a pasted / dropped link; names only for the linker; opened in Drive; taken off', async ({ page }) => {
  const ID = '1AbC-def_GhIjKlMnOpQrStUv'
  const state = await openPreview(page, 'record-card', { record: 'project', drive: '1' })
  const links = page.getByTestId('record-card').getByRole('complementary', { name: 'つながっているもの' })
  const opened = page.locator('#opened')
  await expect(links).toContainText('研修の進め方（作業中）')
  await expect(links).toContainText('Google Drive のファイルは、このプロジェクトを見られる人みんなにリンクが見えます（名前は、つないだ人だけ）。開けるのは Drive で共有されている人だけで、つないでも共有はされません')
  await links.getByRole('button', { name: 'Google Drive のファイルをつなぐ' }).click()
  const list = links.getByRole('group', { name: 'つなぐ Google Drive のファイル' })
  await list.getByRole('checkbox', { name: /去年の研修資料\.pdf/ }).check()
  await list.getByRole('button', { name: 'つなぐ', exact: true }).click()
  await expect(opened).toHaveText('drive project-0000p1@3 chosen=1PickedEarlier001')
  await expect(page.getByTestId('record-card').getByRole('status').filter({ hasText: '「去年の研修資料.pdf」をつなぎました' })).toBeVisible()

  const box = links.getByRole('textbox', { name: 'Google Drive のリンクを貼りつけてつなぐ' })
  await box.fill(`https://docs.google.com/document/d/${ID}/edit`)
  await box.press('Enter')
  await expect(opened).toContainText(`drive project-0000p1@3 show=${ID}`)
  await box.fill('https://example.com/not-drive')
  await box.press('Enter')
  await expect(links.getByRole('alert')).toHaveText('Google Drive のファイルのリンクではないため、つなげません。')
  const data = await page.evaluateHandle(url => { const dt = new DataTransfer(); dt.setData('text/uri-list', url); return dt }, `https://drive.google.com/file/d/${ID}/view`)
  await links.dispatchEvent('dragover', { dataTransfer: data })
  await links.dispatchEvent('drop', { dataTransfer: data })
  await expect(opened).toHaveText(`drive project-0000p1@3 chosen=1PickedEarlier001\ndrive project-0000p1@3 show=${ID}\ndrive project-0000p1@3 show=${ID}`)

  // Someone else's file: neutral words; opened in Drive.
  await links.getByRole('button', { name: /^Google Drive のファイル(?!をつなぐ)/ }).first().click()
  await expect(opened).toContainText('https://drive.google.com/file/d/1ProjDocOther001/view')
  await page.getByRole('button', { name: '「研修の進め方（作業中）」の操作' }).click()
  await page.getByRole('menuitem', { name: /つながりを外す/ }).click()
  await expect(opened).toContainText('unlinkTarget project-0000p1 drive 1ProjDocMine0001@3')
  await expect(page.getByTestId('record-card').getByRole('status').filter({ hasText: '「研修の進め方（作業中）」とのつながりを外しました' })).toBeVisible()
  expectNoPageErrors(state)

  await openPreview(page, 'record-card', { record: 'project', drive: 'off' })
  await expect(links.getByRole('button', { name: 'Google Drive のファイルをつなぐ' })).toBeDisabled()
  await expect(links.locator('[data-drive-link-note]')).toContainText('会社の管理者による準備が必要です')
})

test('a プロジェクト whose type offers no Drive link (or any other record card) has no Drive button', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'project' })
  const links = page.getByTestId('record-card').getByRole('complementary', { name: 'つながっているもの' })
  await expect(page.getByTestId('record-card')).toBeVisible()
  await expect(links.getByRole('button', { name: 'Google Drive のファイルをつなぐ' })).toHaveCount(0)
  await openPreview(page, 'record-card', { record: 'meeting' })
  await expect(page.getByTestId('record-card').getByRole('button', { name: 'Google Drive のファイルをつなぐ' })).toHaveCount(0)
  expectNoPageErrors(state)
})

// Owner FB #34 (2026-11-13): a プロジェクト the AI made without a 責任者 had no button for anyone. Project v2's
// 責任者を替える has `who_fallback: [anyone]`: every reader gets that one action (never 終える / やめる);
// once a 責任者 is named, the card is the 責任者's as before.
test('a プロジェクト without a 責任者: only 責任者を替える, and after naming oneself ［終える］', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'project', owner: 'none' })
  const card = page.getByTestId('record-card')
  const opened = page.locator('#opened')
  await expect(card.getByRole('button', { name: '終える', exact: true })).toHaveCount(0)
  // The 責任者 tile is the one thing to press (in place); the others are text and there is no 「…」.
  await expect(card.getByRole('button', { name: 'その他の操作' })).toHaveCount(0)
  for (const name of ['期限を変える', '期限を決める', 'なんのためを直す', 'なんのためを書く']) await expect(card.getByRole('button', { name })).toHaveCount(0)
  await card.getByRole('button', { name: '責任者を替える' }).click()
  await card.getByLabel('責任者').selectOption({ label: '自分（佐藤）' })
  await card.getByRole('button', { name: '替える', exact: true }).click()
  await expect(opened).toContainText('act project-0000p1 set_owner@3 {"owner":"u-sato"}')
  await expect(card.getByRole('button', { name: '終える', exact: true })).toBeVisible()
  expectNoPageErrors(state)
})

// FB #36: a long URL in なんのため ran into the next tile (進み具合). It wraps inside its own tile now.
test('a プロジェクト: a long URL in なんのため wraps inside its tile', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 })
  const state = await openPreview(page, 'record-card', { record: 'project', purpose: 'url' })
  const card = page.getByTestId('record-card')
  await expect(card).toContainText('https://docs.google.com/document/d/')
  const boxes = await card.evaluate(root => {
    const label = (t: string) => [...root.querySelectorAll('div')].find(d => d.children.length === 0 && d.textContent === t)?.parentElement ?? null
    const purpose = label('なんのため')
    const next = label('責任者')
    const text = purpose?.lastElementChild as HTMLElement | null
    if (!purpose || !next || !text) return null
    return { right: Math.max(text.getBoundingClientRect().right, purpose.getBoundingClientRect().left + purpose.scrollWidth), tileRight: purpose.getBoundingClientRect().right, nextLeft: next.getBoundingClientRect().left, overflow: text.scrollWidth - text.clientWidth }
  })
  expect(boxes).not.toBeNull()
  expect(boxes!.overflow).toBeLessThanOrEqual(0)
  expect(boxes!.right).toBeLessThanOrEqual(boxes!.tileRight + 0.5)
  expect(boxes!.tileRight).toBeLessThanOrEqual(boxes!.nextLeft)
  expectNoPageErrors(state)
})

// 「部署・全社に出す」 on a プロジェクト the AI made for the member alone (owner report 2026-11-30: no button to show it to the
// whole company). The badge opens the choice in place; nothing is shown before the press; the linked 決めたことの案 of hers
// follow only when she ticks them; one refused is said, the others go; a shared one is never touched.
test('a プロジェクト of the member alone: 「あなただけ」 offers 全社 and departments; linked ones follow only when chosen', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'project', own: '1' })
  const card = page.getByTestId('record-card')
  const badge = card.getByRole('button', { name: 'あなただけ（部署・全社に出す）' })
  await badge.click()
  const form = page.getByRole('dialog', { name: '部署・全社に出す' })
  await expect(form.getByLabel('出す先').locator('option')).toHaveText(['選んでください', '営業部', '経理部', '全社（会社のみんな）'])
  const linked = form.getByRole('checkbox', { name: 'つながっている4件（あなただけのもの）も同じ人たちに見せる' })
  await expect(linked).not.toBeChecked()
  await form.getByLabel('出す先').selectOption({ label: '全社（会社のみんな）' })
  await expect(form).toContainText('会社のみんなに見えるようになります。あとから「あなただけ」には戻せません。')
  await expect(page.locator('#opened')).toHaveText('')
  await form.getByRole('button', { name: '全社に出す' }).click()
  // Not chosen: only the プロジェクト.
  await expect(page.locator('#opened')).toHaveText('share project-0000p1 company@3')
  await expect(card.getByRole('status')).toContainText('全社に出しました')
  await expect(badge).toHaveCount(0)
  expectNoPageErrors(state)

  const chosen = await openPreview(page, 'record-card', { record: 'project', own: '1' })
  await page.getByRole('button', { name: 'あなただけ（部署・全社に出す）' }).click()
  const again = page.getByRole('dialog', { name: '部署・全社に出す' })
  await again.getByLabel('出す先').selectOption({ label: '営業部' })
  await again.getByRole('checkbox').check()
  await again.getByRole('button', { name: 'この部署に出す' }).click()
  await expect(page.locator('#opened')).toHaveText([
    'share project-0000p1 営業部@3', 'share decision-0000d1 営業部@1', 'share decision-0000d2 営業部@2',
    'share decision-0000d3 営業部@3', 'share decision-0000d4 営業部@4',
  ].join('\n'))
  await expect(page.getByTestId('record-card').getByRole('status'))
    .toContainText('「営業部」に出しました（つながっている3件も）。つながっている1件は出せませんでした：この決めたことは、いまは出せません')
  expectNoPageErrors(chosen)

  // Shown to a department already: the badge says who sees it and offers nothing.
  const shared = await openPreview(page, 'record-card', { record: 'project' })
  await expect(page.getByTestId('record-card').locator('[data-seen]')).toHaveText('営業部のみんな')
  await expect(page.getByRole('button', { name: /^あなただけ（/ })).toHaveCount(0)
  expectNoPageErrors(shared)
})

// A plugin's record that began by itself and was not pressed for stays its person's alone: shown from its own card, to a
// department only, in words that do not promise everyone there sees it.
test('a plugin’s record of the member alone: shown to a department from its card', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'looked' })
  await page.getByRole('button', { name: 'あなただけ（部署に出す）' }).click()
  const form = page.getByRole('dialog', { name: '部署に出す' })
  await expect(form.getByLabel('出す先').locator('option')).toHaveText(['選んでください', '営業部', '経理部'])
  await form.getByLabel('出す先').selectOption({ label: '営業部' })
  await expect(form).toContainText('「営業部」に出します。そこで、この種類の記録を見られる人に見えるようになります。')
  await form.getByRole('button', { name: 'この部署に出す' }).click()
  await expect(page.locator('#opened')).toHaveText('share sample_look-0000k1 営業部@3')
  await expect(page.getByTestId('record-card').getByRole('status')).toHaveText(/に出しました/)
  await expect(page.getByText('AI が一緒に作った物は')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^あなただけ（/ })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('…with something the AI made still theirs alone: it says that one is shown from its own card', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'looked', made: '1' })
  await page.getByRole('button', { name: 'あなただけ（部署に出す）' }).click()
  const form = page.getByRole('dialog', { name: '部署に出す' })
  await form.getByLabel('出す先').selectOption({ label: '営業部' })
  await form.getByRole('button', { name: 'この部署に出す' }).click()
  await expect(page.getByTestId('record-card').getByRole('status')).toContainText('「営業部」に出しました。AI が一緒に作った物は、それぞれのカードから出せます')
  await expect(page.locator('#opened')).toHaveText('share sample_look-0000k1 営業部@3')
  expectNoPageErrors(state)
})

// Usability memo 70: the badge was not seen as something to press, so the same chooser is also a plain ［部署・全社に出す］
// beside the title — linked ones still off until chosen; gone once shown, and never on a record others already see.
test('a プロジェクト of the member alone: ［部署・全社に出す］ beside the title opens the same chooser', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { record: 'project', own: '1' })
  const card = page.getByTestId('record-card')
  // Beside the title (the row of the title's actions), not up in the badge's row.
  const button = card.locator('header h1 + div').getByRole('button', { name: '部署・全社に出す', exact: true })
  await button.click()
  const form = page.getByRole('dialog', { name: '部署・全社に出す' })
  await expect(form.getByLabel('出す先').locator('option')).toHaveText(['選んでください', '営業部', '経理部', '全社（会社のみんな）'])
  await expect(form.getByRole('checkbox', { name: 'つながっている4件（あなただけのもの）も同じ人たちに見せる' })).not.toBeChecked()
  await expect(page.locator('#opened')).toHaveText('')
  await form.getByLabel('出す先').selectOption({ label: '営業部' })
  await form.getByRole('button', { name: 'この部署に出す' }).click()
  await expect(page.locator('#opened')).toHaveText('share project-0000p1 営業部@3')
  await expect(card.getByRole('status')).toContainText('「営業部」に出しました')
  await expect(button).toHaveCount(0)
  expectNoPageErrors(state)

  const shared = await openPreview(page, 'record-card', { record: 'project' })
  await expect(page.getByTestId('record-card').getByRole('button', { name: '部署・全社に出す', exact: true })).toHaveCount(0)
  expectNoPageErrors(shared)

  // Narrow: the button wraps under the title at the left, and its chooser stays inside the card (Codex review).
  await page.setViewportSize({ width: 600, height: 800 })
  const narrow = await openPreview(page, 'record-card', { record: 'project', own: '1' })
  await page.getByTestId('record-card').locator('header').getByRole('button', { name: '部署・全社に出す', exact: true }).click()
  const chooser = await page.getByRole('dialog', { name: '部署・全社に出す' }).boundingBox()
  const article = await page.getByTestId('record-card').locator('article').boundingBox()
  expect(chooser!.x).toBeGreaterThanOrEqual(article!.x - 0.5)
  // From the keyboard, focus leaving it closes it (no press outside happens).
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByRole('dialog', { name: '部署・全社に出す' })).toHaveCount(0)
  expectNoPageErrors(narrow)
})

test('［状況を見る］: the place is shown and nothing is kept before the press; pressed, it is kept and the card says it', async ({ page }) => {
  const state = await openPreview(page, 'record-card', { sites: 'confirm' })
  const site = page.getByRole('region', { name: 'サイトの状況' })
  await expect(site).toContainText('まだ見ていません')
  await site.getByRole('button', { name: '状況を見る' }).click()
  const asked = page.getByRole('dialog', { name: 'AI が見た場所は、合っていますか？' })
  await expect(asked).toContainText('番号「R-2041」の「申請の状態」として「承認済み」と読みました')
  await expect(asked).toContainText('いまの番：2次承認 森下 葵')
  await expect(asked.getByRole('img')).toHaveCount(2)
  await asked.getByRole('button', { name: '違います' }).click()
  await expect(site.getByRole('status')).toContainText('記録には残していません')
  await expect(page.locator('body')).not.toContainText('keep held-1')
  await site.getByRole('button', { name: '状況を見る' }).click()
  await asked.getByRole('button', { name: '合っています' }).click()
  await expect(site).toContainText('に見た時は「承認済み」')
  expectNoPageErrors(state)
})

test('［状況を見る］ that cannot say it: what was seen before stays, and a login that ran out has its button', async ({ page }) => {
  await openPreview(page, 'record-card', { sites: 'unsure' })
  const site = page.getByRole('region', { name: 'サイトの状況' })
  await site.getByRole('button', { name: '状況を見る' }).click()
  await expect(site.getByRole('status')).toContainText('いまは確かめられませんでした')
  await openPreview(page, 'record-card', { sites: 'login' })
  await site.getByRole('button', { name: '状況を見る' }).click()
  await site.getByRole('button', { name: '開いてログインする' }).click()
  await expect(page.locator('body')).toContainText('open request.example')
})
