// The task list (tests/tasks-list-ui.tsx, features/tasks, tasks-ui.md). Guards: the sections by
// turn with today's meetings mixed in (to come with the member's turn, over with today's done);
// the far future folded until opened; the date view; 引き受ける from the list; finishing one's own
// task (start then complete at the versions it moves through); the one line adds a task with its
// due and tags; a tag narrows the list; a row opens its card; the 案件ごと view.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

test('by turn: sections, meetings mixed in, the far future folded, the date view', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const section = (name: string) => page.getByRole('region', { name, exact: true })
  await expect(section('引き受け待ち')).toContainText('セキュリティのチェックシート')
  await expect(section('今日')).toContainText('お礼メールを確かめて送る')
  await expect(section('今日')).toContainText('B社 見積のオンライン確認')
  await expect(section('今日')).toContainText('A社 問い合わせ対応')
  await expect(section('AI の番')).toContainText('日程の候補を探す')
  await expect(section('ほかの人の番・返事待ち')).toContainText('阿部さんの番')
  await expect(section('今日終わったこと')).toContainText('営業部 週次定例')
  await expect(section('今日終わったこと')).toContainText('経費の申請')

  const later = section('先のこと')
  await expect(later).not.toContainText('来期の研修メニュー')
  await later.getByRole('button', { name: /先のこと/ }).click()
  await expect(later).toContainText('来期の研修メニュー')
  // Not started with no due: 「いつか」, folded, not in あなたの番 (owner 2026-11-03).
  const someday = section('いつか')
  await expect(section('このあと')).not.toContainText('業界の本を読む')
  await expect(someday).not.toContainText('業界の本を読む')
  await someday.getByRole('button', { name: /いつか/ }).click()
  await expect(someday).toContainText('業界の本を読む')
  if (process.env.SCREENSHOTS) await page.getByRole('region', { name: 'やることの一覧' }).screenshot({ path: `${process.env.SCREENSHOTS}/list-someday.png` })

  // 〇〇ごと takes its word from the kinds in the list; each 案件 with its items, then 「案件なし」.
  await page.getByRole('button', { name: '案件ごと' }).click()
  await expect(section('A社 問い合わせ対応')).toContainText('お礼メールを確かめて送る')
  await expect(section('案件なし')).toContainText('見積書を作り直す')

  await page.getByRole('button', { name: '日付ごと' }).click()
  await expect(section('今日')).toContainText('お礼メールを確かめて送る')
  await expect(section('期限なし')).toContainText('日程の候補を探す')
  await expect(page.getByRole('region', { name: 'このあと' })).toHaveCount(0)
  expectNoPageErrors(state)
})

// Owner decision 2026-11-26 (受け箱の作り直し 依頼1): overdue tasks were a wall of red; now one line, and 「まとめて直す…」.
// Catches the rows shown outside the block, a press at another version, 「やめる」 offered on a task someone else asked, and
// 元に戻す not putting every moved one back.
test('期限切れ is one line with 「まとめて直す…」: all to next Monday or one by one, each with 元に戻す; やめる only on one\'s own task', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list', { overdue: '1' })
  const block = page.getByRole('region', { name: '期限切れ', exact: true })
  await expect(block).toContainText('期限切れ 2 件。期限を直すか、やめるかを選んでください。')
  await expect(block.locator('[data-overdue-row]')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'このあと' })).not.toContainText('経費の精算をする')
  await block.getByRole('button', { name: 'まとめて直す…' }).click()
  await expect(block.locator('[data-overdue-row="task-late01"]').getByRole('button', { name: 'やめる' })).toBeVisible()
  await expect(block.locator('[data-overdue-row="task-late02"]').getByRole('button', { name: 'やめる' })).toHaveCount(0)
  // Said before the press (owner decision 2026-11-26): moving what 田中さん asked tells 田中さん.
  await expect(block.locator('[data-overdue-asked]')).toHaveText('うち 1 件は頼まれたものです。頼んだ人に知らせが届きます。')
  await block.getByRole('button', { name: /^全部 来週の月曜へ/ }).click()
  await expect(page.locator('#acted')).toHaveText('task-late02:set_due@2,task-late01:set_due@2')
  await expect(page.getByRole('region', { name: '期限切れ', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'このあと' })).toContainText('経費の精算をする')
  // The block is gone with nothing left overdue, but what was done and its 元に戻す stay (Codex review).
  await page.locator('[data-overdue-done]').getByRole('button', { name: '元に戻す' }).click()
  await expect(page.locator('#acted')).toContainText('task-late02:undo 3@3,task-late01:undo 3@3')
  await expect(page.getByRole('region', { name: '期限切れ', exact: true })).toContainText('期限切れ 2 件')
  expectNoPageErrors(state)
})

test('期限切れ with only one\'s own tasks: nobody is told, so nothing is said before 「全部…」', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list', { overdue: 'own' })
  const block = page.getByRole('region', { name: '期限切れ', exact: true })
  await block.getByRole('button', { name: 'まとめて直す…' }).click()
  await expect(block.getByRole('button', { name: '全部 期限なしに' })).toBeVisible()
  await expect(block.locator('[data-overdue-asked]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('期限切れ: 元に戻す after 「来週へ」 puts the due back; 「やめる」 archives one\'s own task', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list', { overdue: '1' })
  const block = page.getByRole('region', { name: '期限切れ', exact: true })
  await block.getByRole('button', { name: 'まとめて直す…' }).click()
  await block.locator('[data-overdue-row="task-late02"]').getByRole('button', { name: '来週へ' }).click()
  await expect(block.getByRole('status')).toContainText('1 件の期限を')
  await block.getByRole('button', { name: '元に戻す' }).click()
  await expect(page.locator('#acted')).toHaveText('task-late02:set_due@2,task-late02:undo 3@3')
  await expect(block).toContainText('期限切れ 2 件')
  await block.locator('[data-overdue-row="task-late01"]').getByRole('button', { name: 'やめる' }).click()
  await expect(page.locator('#acted')).toContainText('task-late01:cancel@2')
  await expect(block).toContainText('期限切れ 1 件')
  expectNoPageErrors(state)
})

// Owner FB #20: a 来た連絡 in 確認待ち had no box, so a message already settled could not be closed.
// Catches the box missing, a press at another version, and 元に戻す not offered in 今日終わったこと.
test('a 来た連絡 to confirm: its ☑ is 「済んだ」, it moves to 今日終わったこと with 「元に戻す」', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  await page.getByRole('region', { name: 'このあと' }).getByRole('button', { name: '「日程のご相談」を済んだ' }).click()
  await expect(page.locator('#acted')).toHaveText('interaction-0001:settle@2')
  await expect(page.getByRole('region', { name: '今日終わったこと' })).toContainText('日程のご相談')
  await expect(page.getByRole('region', { name: 'このあと' })).not.toContainText('日程のご相談')
  await page.getByRole('region', { name: '今日終わったこと' }).getByRole('button', { name: '「日程のご相談」を元に戻す' }).click()
  await expect(page.locator('#acted')).toHaveText('interaction-0001:settle@2,interaction-0001:undo 3@3')
  await expect(page.getByRole('region', { name: 'このあと' })).toContainText('日程のご相談')
  expectNoPageErrors(state)
})

test('accepting and finishing from the list; a row opens its card', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  await page.getByRole('region', { name: '引き受け待ち' }).getByRole('button', { name: '引き受ける' }).click()
  await expect(page.locator('#acted')).toHaveText('task-acc001:accept@2')
  await expect(page.getByRole('region', { name: 'このあと' })).toContainText('セキュリティのチェックシート')
  await expect(page.getByRole('region', { name: '引き受け待ち' })).toHaveCount(0)

  // ☑ completes at once from any state (task v9: no made-up start); not offered where the card decides.
  await expect(page.getByRole('button', { name: '「お礼メールを確かめて送る」を完了にする' })).toHaveCount(0)
  await page.getByRole('button', { name: '「見積書を作り直す」を完了にする' }).click()
  await expect(page.locator('#acted')).toHaveText('task-acc001:accept@2,task-mine02:complete@2')
  await expect(page.getByRole('region', { name: '今日終わったこと' })).toContainText('見積書を作り直す')
  await expect(page.getByRole('button', { name: '「見積書を作り直す」をやり直す' })).toBeVisible()
  // Asked with 確かめてから: the ☑ is 「終わったので見てもらう」 and it becomes the checker's turn.
  await page.getByRole('button', { name: '「提案書の数字を直す」を終わったので見てもらう' }).click()
  await expect(page.locator('#acted')).toContainText('task-chk001:request_review@2>u-abe')
  await expect(page.getByRole('region', { name: 'ほかの人の番・返事待ち' })).toContainText('提案書の数字を直す')

  await page.getByRole('button', { name: /日程の候補を探す/ }).click()
  await expect(page.getByTestId('card')).toHaveText('カード：task-ai0001')
  // The small chip of what it belongs to opens that 案件.
  await page.getByRole('link', { name: /A社 問い合わせ対応/ }).first().click()
  await expect(page.getByTestId('card')).toHaveText('カード：deal-a00001')
  expectNoPageErrors(state)
})

// Owner 2026-11-02: a task asked of someone else showed the task icon in a box-like shape, read as
// 「もう済んだ」. It shows 「人に頼んだもの」, and no row has a box it cannot press.
test('a task asked of someone else shows 「人に頼んだもの」, not a box', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const row = page.getByTestId('task-row').filter({ hasText: 'セキュリティ資料を送る' })
  await expect(row.getByRole('img', { name: '人に頼んだもの' })).toBeVisible()
  await expect(row.getByLabel('やること', { exact: true })).toHaveCount(0)
  await expect(row.getByRole('button', { name: /を完了にする/ })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the one line adds a task with its due and tags; a tag narrows the list', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const input = page.getByRole('textbox', { name: 'やることを足す' })
  await input.fill('請求書を出す 明日15時まで #ｴｲｷﾞｮｳ')
  // What the line says shows in the chips under it (no window): 期限, the tag, 担当 自分.
  const preview = page.getByTestId('quick-add-chips')
  await expect(preview.getByRole('button', { name: '期限 明日 15:00' })).toBeVisible()
  await expect(preview).toContainText('担当 自分')
  await expect(preview).toContainText('あなただけに見えます')
  await input.fill('請求書を出す 明日15時まで #経理')
  await input.press('Enter')
  await expect(input).toHaveValue('')
  await expect(page.getByRole('region', { name: 'このあと' })).toContainText('請求書を出す')

  await page.getByRole('group', { name: 'タグで絞る' }).getByRole('button', { name: /#経理/ }).click()
  await expect(page.getByTestId('task-row')).toHaveCount(1)
  await expect(page.getByTestId('event-row')).toHaveCount(0)
  await page.getByRole('group', { name: 'タグで絞る' }).getByRole('button', { name: 'すべて' }).click()
  await expect(page.getByTestId('event-row')).toHaveCount(2)
  expectNoPageErrors(state)
})

test('担当 another person makes it 「頼む」 with 「終わったら」; the 案件 chip picks what it belongs to', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const input = page.getByRole('textbox', { name: 'やることを足す' })
  await input.fill('見積を直す')
  const chips = page.getByTestId('quick-add-chips')
  await chips.getByRole('button', { name: '担当 自分' }).click()
  await chips.getByRole('button', { name: '田中さん' }).click()
  await expect(chips.getByRole('button', { name: '田中さんに頼む' })).toBeVisible()
  await expect(chips.getByRole('button', { name: '終わったら：知らせるだけ' })).toBeVisible()
  await chips.getByRole('button', { name: '終わったら：知らせるだけ' }).click()
  await page.getByRole('button', { name: /確かめてから/ }).click()
  await chips.locator('[data-quick-chip="bundle"]').click()
  await page.getByRole('button', { name: 'C社 研修導入' }).click()
  await expect(page.getByText('Enter で頼む')).toBeVisible()
  await input.press('Enter')
  await expect(page.locator('#acted')).toContainText('"assignee":"u-tanaka","whenDone":"check","bundleId":"deal-c00001"')
  await expect(input).toHaveValue('')
  await expect(chips.getByRole('button', { name: '担当 自分' })).toBeVisible()
  expectNoPageErrors(state)
})

// No department tab (design memo 2026-12-11 §3): with no department of the member's, a request is never shown to 全社.
test('asking someone with no department of the member\'s: the line asks which department, and sends nothing until chosen', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list', { ask: 'none' })
  const input = page.getByRole('textbox', { name: 'やることを足す' })
  await input.fill('見積を直す')
  const chips = page.getByTestId('quick-add-chips')
  await chips.getByRole('button', { name: '担当 自分' }).click()
  await chips.getByRole('button', { name: '田中さん' }).click()
  await input.press('Enter')
  await expect(page.getByRole('alert')).toHaveText('どの部署の人に見せるかを選んでから頼んでください。')
  await expect(page.locator('#acted')).not.toContainText('create')
  await chips.getByLabel('見せる部署').selectOption({ label: '開発部の人に見せる' })
  await input.press('Enter')
  await expect(page.locator('#acted')).toContainText('"assignee":"u-tanaka","whenDone":"notify","folder":"開発部"')
  expectNoPageErrors(state)
})

// Codex review: a company known to have no department refused every request without a 案件 (nothing to pick, 全社 not
// offered). There the company is the one place: the request goes with no folder.
test('asking someone in a company with no department: sent at once, with no folder (the company is the place)', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list', { ask: 'company' })
  const input = page.getByRole('textbox', { name: 'やることを足す' })
  await input.fill('見積を直す')
  const chips = page.getByTestId('quick-add-chips')
  await chips.getByRole('button', { name: '担当 自分' }).click()
  await chips.getByRole('button', { name: '田中さん' }).click()
  await input.press('Enter')
  await expect(page.locator('#acted')).toContainText('"assignee":"u-tanaka"')
  await expect(page.locator('#acted')).not.toContainText('"folder"')
  await expect(page.getByRole('alert')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a tag suggested for the title (a reading variant) is added to the line only when picked', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const input = page.getByRole('textbox', { name: 'やることを足す' })
  await input.fill('えいぎょう資料を直す')
  const suggested = page.getByLabel('タグの候補')
  await expect(suggested.getByRole('button', { name: '#営業' })).toBeVisible()
  await expect(input).toHaveValue('えいぎょう資料を直す')
  await suggested.getByRole('button', { name: '#営業' }).click()
  await expect(input).toHaveValue('えいぎょう資料を直す #営業 ')
  await expect(page.getByLabel('タグの候補')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a file dragged from the file tree onto a task row is linked to it, named inside the company folder; a record or consultation too; a row drags as its record', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const target = page.getByTestId('task-row').filter({ hasText: '見積書を作り直す' })
  const data = await page.evaluateHandle(() => {
    const dt = new DataTransfer()
    dt.setData('application/x-file-paths', JSON.stringify(['/Users/me/company/営業/見積書_v2.xlsx']))
    return dt
  })
  await target.dispatchEvent('dragover', { dataTransfer: data })
  await target.dispatchEvent('drop', { dataTransfer: data })
  await expect(page.locator('#acted')).toHaveText('drop task-mine02 営業/見積書_v2.xlsx target:files')
  await expect(page.getByRole('status').filter({ hasText: '「見積書_v2.xlsx」をつなぎました' })).toBeVisible()

  // A row is a drag source: what it puts on the drag is its record (tasks-ui.md "Dropping links").
  const other = page.getByTestId('task-row').nth(0)
  const carried = await page.evaluateHandle(() => new DataTransfer())
  await other.dispatchEvent('dragstart', { dataTransfer: carried })
  const record = await carried.evaluate(dt => JSON.parse(dt.getData('application/x-acb-record')) as { id: string })
  expect(record.id).toMatch(/^[a-z_]+-[0-9a-z]{6,}$/)

  const fromRow = await page.evaluateHandle(() => { const dt = new DataTransfer(); dt.setData('application/x-acb-record', JSON.stringify({ id: 'task-0000zz', title: '会場を押さえる' })); return dt })
  await target.dispatchEvent('dragover', { dataTransfer: fromRow })
  await target.dispatchEvent('drop', { dataTransfer: fromRow })
  await expect(page.locator('#acted')).toContainText('drop task-mine02 task-0000zz target:related')

  const consultation = await page.evaluateHandle(() => { const dt = new DataTransfer(); dt.setData('application/x-acb-consultation', JSON.stringify({ sessionId: 's-7', title: '見積の相談' })); return dt })
  await target.dispatchEvent('dragover', { dataTransfer: consultation })
  await target.dispatchEvent('drop', { dataTransfer: consultation })
  await expect(page.locator('#acted')).toContainText('topic s-7=task-mine02')
  await expect(page.getByRole('status').filter({ hasText: '「見積の相談」をこのやることについての相談にしました' })).toBeVisible()

  // A refusal shows right under the row it was dropped on (owner 2026-11-03, 使い心地のメモ #4), then fades.
  const thanks = page.getByTestId('task-row').filter({ hasText: 'お礼メールを確かめて送る' })
  const decision = await page.evaluateHandle(() => { const dt = new DataTransfer(); dt.setData('application/x-acb-record', JSON.stringify({ id: 'decision-0000yy', title: '今回だけ値引き' })); return dt })
  await thanks.dispatchEvent('dragover', { dataTransfer: decision })
  await thanks.dispatchEvent('drop', { dataTransfer: decision })
  const under = thanks.locator('xpath=following-sibling::*[1]')
  await expect(under.getByRole('alert')).toHaveText('やることには決めたことはつなげません')
  await expect(page.getByRole('alert')).toHaveCount(1)
  await expect(under.getByRole('alert')).toHaveCount(0, { timeout: 8000 })
  expectNoPageErrors(state)
})

test('a meeting read without a まとまり asks in このあと (the member\'s turn); choosing links it and the item goes', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const mine = page.getByRole('region', { name: 'このあと' })
  // In the department's kind's name (営業部 → 案件), never 「まとまり」 (owner 2026-11-02).
  await expect(mine).toContainText('どの案件の会議か選んでください')
  await expect(mine).not.toContainText('まとまり')
  await mine.getByTestId('task-row').filter({ hasText: 'C社 打ち合わせ' }).getByRole('button', { name: '案件を選ぶ', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'どの案件の会議ですか？' })
  await dialog.getByLabel('案件を探す').fill('研修')
  await dialog.getByRole('button', { name: /C社 研修導入/ }).click()
  await expect(page.locator('#acted')).toHaveText('meeting-00aa11:bundle deal-c00001')
  await expect(dialog).toHaveCount(0)
  await expect(mine).not.toContainText('C社 打ち合わせ')
  expectNoPageErrors(state)
})

test('a kind only found by name: the chooser and the one line say so, and the name finds it', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list', { byname: '1' })
  const mine = page.getByRole('region', { name: 'このあと' })
  await mine.getByTestId('task-row').filter({ hasText: 'C社 打ち合わせ' }).getByRole('button', { name: '案件を選ぶ', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'どの案件の会議ですか？' })
  await expect(dialog).toContainText('案件は、名前で探すと出ます')
  await dialog.getByLabel('案件を探す').fill('ない名前')
  await expect(dialog).toContainText('見つかりません。')
  // An earlier search answering after a later one changes nothing.
  await dialog.getByLabel('案件を探す').fill('遅い')
  await page.waitForTimeout(400)
  await dialog.getByLabel('案件を探す').fill('サンプル')
  await page.waitForTimeout(1300)
  await dialog.getByRole('button', { name: /株式会社サンプル 研修/ }).click()
  await expect(page.locator('#acted')).toHaveText('meeting-00aa11:bundle deal-c00009')
  const input = page.getByRole('textbox', { name: 'やることを足す' })
  await input.fill('見積を直す')
  await page.getByTestId('quick-add-chips').locator('[data-quick-chip="bundle"]').click()
  await page.getByRole('textbox', { name: '案件を探す' }).fill('サンプル')
  await page.getByRole('button', { name: '株式会社サンプル 研修' }).click()
  await input.press('Enter')
  await expect(page.locator('#acted')).toContainText('"bundleId":"deal-c00009"')
  expectNoPageErrors(state)
})

test('the likely 案件 are offered before anything is typed; one press on one links it', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list', { byname: '1', likely: '1' })
  const mine = page.getByRole('region', { name: 'このあと' })
  await mine.getByTestId('task-row').filter({ hasText: 'C社 打ち合わせ' }).getByRole('button', { name: '案件を選ぶ', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'どの案件の会議ですか？' })
  await expect(dialog).toContainText('この会議に近いもの')
  await expect(dialog).toContainText('ほかの案件は、名前で探すと出ます')
  await expect(page.locator('#acted')).toHaveText('')
  await dialog.getByRole('button', { name: /株式会社サンプル 追加の相談/ }).click()
  await expect(page.locator('#acted')).toHaveText('meeting-00aa11:bundle deal-c00010')
  expectNoPageErrors(state)
})

test('「『…』の会議ですか？」 under its row says who will see it: はい links the suggested まとまり; ちがう／選ぶ opens the chooser instead', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const row = page.getByRole('region', { name: 'このあと' }).getByRole('group', { name: '『E社 研修導入』の会議ですか？' })
  await expect(row).toContainText('が営業部のみんなに見えます。')
  await row.getByRole('button', { name: 'ちがう／選ぶ' }).click()
  const dialog = page.getByRole('dialog', { name: '案件につなぐ' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '閉じる' }).click()
  await expect(page.locator('#acted')).toHaveText('')
  await row.getByRole('button', { name: 'はい', exact: true }).click()
  await expect(page.locator('#acted')).toHaveText('meeting-00cc31:bundle deal-e00001')
  await expect(page.getByRole('region', { name: 'このあと' })).not.toContainText('E社 打ち合わせ')
  expectNoPageErrors(state)
})

test('meetings of one series are one row 「案件を選ぶ会議 n件」 that opens; 「案件はない」 closes a question without choosing', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const mine = page.getByRole('region', { name: 'このあと' })
  const group = mine.getByTestId('bundle-group')
  await expect(group).toContainText('案件を選ぶ会議 2件')
  await expect(group).toContainText('D社 定例')
  await expect(mine).not.toContainText('D社 定例 第1回')
  await group.getByRole('button', { name: /案件を選ぶ会議 2件/ }).click()
  await expect(group.getByTestId('task-row')).toHaveCount(2)
  await group.getByTestId('task-row').filter({ hasText: 'D社 定例 第1回' }).getByRole('button', { name: '案件はない', exact: true }).click()
  await expect(page.locator('#acted')).toHaveText('meeting-00bb21:no bundle')
  // One left of the series: an ordinary row again.
  await expect(mine.getByTestId('bundle-group')).toHaveCount(0)
  const second = mine.getByTestId('task-row').filter({ hasText: 'D社 定例 第2回' })
  await expect(second).toHaveCount(1)
  // From the chooser too.
  await second.getByRole('button', { name: '案件を選ぶ', exact: true }).click()
  await page.getByRole('dialog', { name: 'どの案件の会議ですか？' }).getByRole('button', { name: '案件はない（社内の会議など）' }).click()
  await expect(page.locator('#acted')).toHaveText('meeting-00bb21:no bundle,meeting-00bb22:no bundle')
  await expect(mine).not.toContainText('D社 定例')
  expectNoPageErrors(state)
})

test('a task row\'s 「相談する」 asks for a consultation about that task, not opening its card', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  const row = page.getByTestId('task-row').filter({ hasText: 'お礼メールを確かめて送る' })
  await row.hover()
  await row.getByRole('button', { name: '相談する' }).click()
  await expect(page.locator('#acted')).toHaveText('consult task-mine01')
  await expect(page.getByTestId('card')).toHaveCount(0)
  expectNoPageErrors(state)
})

// The folded 「アーカイブ」 (owner decision 2026-11-03): read only when opened, 20 at a time, newest
// first, 「さらに読み込む」 until the end; a row opens its card. SCREENSHOTS=<dir> writes the section.
test('「アーカイブ」 at the bottom: folded until opened, 20 newest first, then 20 more, then the rest', async ({ page }) => {
  const state = await openPreview(page, 'tasks-list')
  // Screenshots: the narrow column the list lives in, tall enough for a whole page of 20.
  if (process.env.SCREENSHOTS) await page.setViewportSize({ width: 360, height: 2400 })
  const archive = page.getByTestId('archive')
  await expect(archive.getByRole('button', { name: /アーカイブ/ })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('#acted')).not.toContainText('archived')
  await archive.getByRole('button', { name: /アーカイブ/ }).click()
  const rows = archive.locator('[data-record-id]')
  await expect(rows).toHaveCount(20)
  await expect(rows.first()).toContainText('アーカイブした 1')
  if (process.env.SCREENSHOTS) await archive.screenshot({ path: `${process.env.SCREENSHOTS}/archive-section.png` })
  await archive.getByRole('button', { name: 'さらに読み込む' }).click()
  await expect(rows).toHaveCount(40)
  await archive.getByRole('button', { name: 'さらに読み込む' }).click()
  await expect(rows).toHaveCount(45)
  await expect(archive.getByRole('button', { name: 'さらに読み込む' })).toHaveCount(0)
  // At the end: where the older ones are (the fold shows the last 30 days; nothing is deleted).
  await expect(archive).toContainText('30日より前のものは、探すタブから見つかります')
  if (process.env.SCREENSHOTS) await archive.screenshot({ path: `${process.env.SCREENSHOTS}/archive-section-end.png` })
  await expect(page.locator('#acted')).toHaveText('archived 0,archived 20,archived 40')
  await rows.nth(44).click()
  await expect(page.getByTestId('card')).toHaveText('カード：task-arc044')
  expectNoPageErrors(state)
})

// The new 受け箱 on (tasks-ui.md "The list with the new 受け箱"): committed work only, in one-line rows. 引き受け待ち is the
// 受け箱's (③), never here; a row that came back (⑦, handed in by record id) is first in 今日 with its words.
test('with the new 受け箱: 自分の番 / 待っている / 終わった, no 引き受け待ち, the marked rows first with their words', async ({ page }) => {
  await openPreview(page, 'tasks-list', { newInbox: '1' })
  const list = page.getByRole('region', { name: 'やることの一覧' })
  await expect(list.locator('[data-list-group="mine"]')).toContainText('自分の番')
  await expect(list.locator('[data-list-group="waiting"]')).toContainText('待っている')
  await expect(list).not.toContainText('セキュリティのチェックシート')
  await expect(page.getByRole('region', { name: '引き受け待ち', exact: true })).toHaveCount(0)
  const today = page.getByRole('region', { name: '今日', exact: true })
  const rows = today.getByTestId('task-row')
  await expect(rows.nth(0)).toContainText('見積書を作り直す')
  await expect(rows.nth(0).locator('[data-next-step]')).toHaveText('案ができました')
  await expect(page.locator('[data-row-line="stopped"]')).toContainText('止まりました：許可がない')
  // Others' turn and the AI's are 待っている; finished ones are folded under 終わった.
  await expect(list).toContainText('阿部さんの番')
  await expect(list).not.toContainText('経費の申請')
  await list.locator('[data-list-group="done"]').click()
  await expect(list).toContainText('経費の申請')
  if (process.env.SCREENSHOTS) await list.screenshot({ path: `${process.env.SCREENSHOTS}/new-inbox-tasks.png` })
  // The other views are unchanged.
  await page.getByRole('button', { name: '日付ごと' }).click()
  await expect(list).not.toContainText('自分の番')
})

test('a 来た連絡 of the member\'s own the AI stopped on is ended on its row by 「対応済みにする」; a shared one keeps 「人に渡す」', async ({ page }) => {
  await openPreview(page, 'tasks-list', { newInbox: '1', stopped: '1' })
  const own = page.getByTestId('task-row').filter({ hasText: '講座の骨子の共有' })
  const shared = page.getByTestId('task-row').filter({ hasText: '共有の窓口への連絡' })
  await expect(own.getByRole('button', { name: 'もう一度' })).toBeVisible()
  await expect(own.getByRole('button', { name: '人に渡す' })).toHaveCount(0)
  await expect(shared.getByRole('button', { name: '対応済みにする' })).toHaveCount(0)
  await expect(shared.getByRole('button', { name: '人に渡す' })).toBeVisible()
  await own.getByRole('button', { name: '対応済みにする' }).click()
  await expect(page.locator('#acted')).toHaveText(/interaction-st01:handle@/)
})

for (const newInbox of ['', '1']) test(`a request’s row says how the member’s own 催促 stands${newInbox && ', in the one-line rows too'}`, async ({ page }) => {
  const state = await openPreview(page, 'tasks-list', { reminder: '1', ...(newInbox ? { newInbox } : {}) })
  const row = page.getByTestId('task-row').filter({ hasText: '会議室のモニター' })
  await expect(row).toContainText('柏木さんの承認を待っています・次の催促は 明日 10:00〜17:00')
  if (process.env.SCREENSHOTS) await page.getByRole('region', { name: 'やることの一覧' }).screenshot({ path: `${process.env.SCREENSHOTS}/rot-list-reminder${newInbox}.png` })
  expectNoPageErrors(state)
})
