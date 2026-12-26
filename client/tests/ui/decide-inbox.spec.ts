// The new 受け箱 on the real main screen (skill-layout-ui.html, inbox=1, `decide`; notifications.md
// "The new 受け箱"). Guards: with the switch on, 受け箱 is 決めること (one line a row, opening the card today's screens open)
// and お知らせ (today's 受け箱 as it is: nothing of it lost); ⑦'s mark reaches the やること row by record id; an older server
// and the switch turned off give today's screens; off line keeps what was shown with its time; nothing left = 決めることは
// ありません.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const strip = (page: Page) => page.locator('[data-destination-strip]')
const inboxPlace = (page: Page) => strip(page).locator('[data-destination="inbox"]')
const decideList = (page: Page) => page.locator('[data-inbox-place="decide"]')

// The AI's own change is the member's only chance to notice a wrong write: its row says what changed first and wraps to a
// second line instead of being cut after the 案件's name (owner FB 12-24); an older server's notice keeps its line.
for (const [look, wraps] of [['old', false], ['1', true]] as const) {
  test(`an AI change in お知らせ: ${wraps ? 'what changed first, on two lines' : 'an older server keeps its one cut line'}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const state = await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: '1', aichange: look })
    await inboxPlace(page).click()
    await decideList(page).getByRole('tab', { name: /お知らせ/ }).click()
    await decideList(page).getByRole('button', { name: /確認したもの/ }).click()
    const row = page.locator('[data-inbox-row="record:deal-aichg001"]')
    await expect(row).toBeVisible()
    if (wraps) {
      const line = row.locator('[data-inbox-line-text]')
      await expect(line).toHaveText('確度 C（低） → B（中）、次のアクション （なし） → 見積を送る、金額 800,000 → 1,500,000 — AI が変えました（顧客の台帳）')
      // Under the 案件's name, whole: never cut, the reason left to the opened view.
      expect(await line.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis')).toBe(true)
      const [name, changes] = await Promise.all([row.getByText('みなと商事 研修導入', { exact: true }).boundingBox(), line.boundingBox()])
      expect(changes!.y).toBeGreaterThan(name!.y)
      await expect(row).not.toContainText('理由')
      await expect(row).not.toContainText('さんの AI')
    }
    if (process.env.SCREENSHOTS) await row.screenshot({ path: `${process.env.SCREENSHOTS}/ai-change-row-${wraps ? 'after' : 'before'}.png` })
    expectNoPageErrors(state)
  })
}

test('switch on: 決めること one line a row, an approval opens its card, お知らせ is today\'s 受け箱, ⑦\'s mark on the やること row', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: '1' })
  await expect(inboxPlace(page).locator('[data-decide-count]')).toHaveText('3')
  await inboxPlace(page).click()
  const list = decideList(page)
  await expect(list.getByRole('tab', { name: /決めること/ })).toHaveAttribute('aria-selected', 'true')
  await expect(list.locator('[data-decide-row]')).toHaveCount(3)
  await expect(list.locator('[data-decide-row="record:approval-0000aa"]')).toContainText('承認のお願いです')
  await expect(list.locator('[data-decide-row="record:task-aaaaaa1"]')).toContainText('案ができました')
  await expect(list.locator('[data-decide-row="record:task-accept01"]')).toContainText('引き受けるか決めてください')
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/decide-list.png` })

  // An approval opens today's approval card (the inbox's card tab); deciding happens only on the card.
  await list.locator('[data-decide-row="record:approval-0000aa"] button').click()
  await expect(page.getByRole('region', { name: '承認のお願い' })).toBeVisible()

  // One count everywhere (memo 60): the title bar's ［受け箱］ = the strip's 受け箱 = the 決めること tab; お知らせ has a dot, no number.
  const button = page.locator('[data-inbox-button]')
  await expect(button.locator('[data-inbox-decide]')).toHaveText('3')
  await expect(button).toHaveAccessibleName('受け箱：決めること 3 件 (⌘J)')
  await expect(button.locator('[data-inbox-news], [data-inbox-waiting]')).toHaveCount(0)
  await expect(list.getByRole('tab', { name: /決めること/ })).toHaveText('決めること3')
  const noticesTab = list.getByRole('tab', { name: /お知らせ/ })
  await expect(noticesTab.getByTestId('notices-dot')).toBeVisible()
  await expect(noticesTab).toHaveText('お知らせ')
  await expect(noticesTab.locator('[data-inbox-news], [data-inbox-waiting]')).toHaveCount(0)

  // お知らせ: today's 受け箱 without what 決めること shows — the approval is only in 決めること; the notice stays here.
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  await expect(list.locator('[data-inbox-row="record:task-done0001"]')).toBeVisible()
  await expect(list.locator('[data-inbox-row="record:approval-0000aa"]')).toHaveCount(0)
  // Shown is seen (no ［確認した］): read on the server without a press, the dot of the tab gone; the row keeps its own dot
  // in this look.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __acbLayout: { calls: Array<{ name: string; args: unknown[] }> } }).__acbLayout.calls
    .filter(c => c.name === 'markNotificationsRead').map(c => c.args[1]))).toEqual([['n-1']])
  await expect(noticesTab.getByTestId('notices-dot')).toHaveCount(0)
  await expect(list.locator('[data-inbox-row="record:task-done0001"] [data-new-dot]')).toBeVisible()
  await expect(button.locator('[data-inbox-decide]')).toHaveText('3')
  // Another notice about that row while it is on screen is seen too (Codex review): no press, no dot left on the tab.
  await page.evaluate(() => (window as unknown as { __acbLayout: { noticeAgain: () => void } }).__acbLayout.noticeAgain())
  await expect.poll(() => page.evaluate(() => (window as unknown as { __acbLayout: { calls: Array<{ name: string; args: unknown[] }> } }).__acbLayout.calls
    .filter(c => c.name === 'markNotificationsRead').map(c => c.args[1]))).toEqual([['n-1'], ['n-1b']])
  await expect(noticesTab.getByTestId('notices-dot')).toHaveCount(0)
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/decide-notices.png` })

  // やること: committed work in one line a row; the come-back is marked from 決めること by its record id.
  await strip(page).locator('[data-destination="tasks"]').click()
  const row = page.locator('[data-row-line="back"]')
  await expect(row).toContainText('A社 提案書を仕上げる')
  await expect(row.locator('[data-next-step]')).toHaveText('案ができました')
  await expect(page.locator('[data-list-group="mine"]')).toBeVisible()
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/decide-tasks.png` })
  expectNoPageErrors(state)
})

test('議事録の宿題の案 row asks its meeting\'s question itself: who will see it before ［はい］, one press, and お知らせ does not ask it too', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', decide: 'question' })
  await inboxPlace(page).click()
  const list = decideList(page)
  const row = list.locator('[data-decide-row="record:task-review01"]')
  const question = row.getByRole('group', { name: '『B社 研修導入』の会議ですか？' })
  await expect(question).toContainText('案件につなぐと、この会議の内容の一部（次のアクションなど）が営業部のみんなに見えます。')
  await expect(list).not.toContainText('プロジェクト')
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/decide-question.png` })

  // The meeting's own row stays under お知らせ, without the question: read already, its card opened with 受け箱.
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  await list.getByRole('button', { name: /^確認したもの/ }).click()
  await expect(list.locator('[data-inbox-row="record:meeting-0000q1"]')).toBeVisible()
  await expect(list.getByRole('button', { name: 'はい', exact: true })).toHaveCount(0)

  await list.getByRole('tab', { name: /決めること/ }).click()
  await question.getByRole('button', { name: 'はい', exact: true }).click()
  // Said where it was pressed, also once the server's answer no longer asks; the review itself is still to be decided.
  await expect(row.getByRole('status')).toHaveText('「B社 研修導入」につなぎました')
  await expect(row.getByRole('button', { name: 'はい', exact: true })).toHaveCount(0)
  await expect(row).toContainText('議事録の宿題の案があります')
  expect(await page.evaluate(() => (window as unknown as { __acbLayout: { calls: Array<{ name: string; args: unknown[] }> } }).__acbLayout.calls
    .filter(c => c.name === 'linkMinutesBundle').map(c => c.args.slice(1)))).toEqual([['meeting-0000q1', 'deal-bsha0001', { onlyWhileUnlinked: true }]])
  // The 案件 taken off again: the server asks again, and so does the row.
  await page.evaluate(() => (window as unknown as { __acbLayout: { askMeetingAgain: () => void } }).__acbLayout.askMeetingAgain())
  await expect(question.getByRole('button', { name: 'はい', exact: true })).toBeVisible()
  expectNoPageErrors(state)
})

test('［はい］ on a 決めること row brings what was prepared for the meeting on screen, and the row still says what it was linked to', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', decide: 'question' })
  await inboxPlace(page).click()
  const row = decideList(page).locator('[data-decide-row="record:task-review01"]')
  const next = page.getByRole('region', { name: '次に確かめるもの' })
  await expect(row.getByRole('button', { name: 'はい', exact: true })).toBeVisible()
  await expect(next).toHaveCount(0)
  await row.getByRole('button', { name: 'はい', exact: true }).click()
  await expect(next.getByRole('button', { name: '承認する' })).toBeInViewport()
  await expect(row.getByRole('status')).toHaveText('「B社 研修導入」につなぎました')
  expectNoPageErrors(state)
})

test('the switch turned off in the member\'s menu gives today\'s screens back at once', async ({ page }) => {
  await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: '1' })
  await inboxPlace(page).click()
  await expect(decideList(page)).toBeVisible()
  await page.getByRole('button', { name: 'あなたのメニュー' }).click()
  const item = page.getByRole('menuitemcheckbox', { name: /新しい受け箱/ })
  await expect(item).toHaveAttribute('aria-checked', 'true')
  await item.click()
  await expect(decideList(page)).toHaveCount(0)
  await expect(page.locator('[data-inbox-place="inbox"]')).toBeVisible()
  await expect(inboxPlace(page).locator('[data-inbox-waiting]')).toHaveText('1')
  expect(await page.evaluate(() => localStorage.getItem('newInbox:demo'))).toBe('off')
  await strip(page).locator('[data-destination="tasks"]').click()
  await expect(page.locator('[data-list-group]')).toHaveCount(0)

  // On again: it starts from nothing — the rows read before the switch went off never come back as if fresh.
  await page.evaluate(() => (window as unknown as { __acbLayout: { holdDecideReads: (on: boolean) => void } }).__acbLayout.holdDecideReads(true))
  await page.getByRole('button', { name: 'あなたのメニュー' }).click()
  await page.getByRole('menuitemcheckbox', { name: /新しい受け箱/ }).click()
  await page.keyboard.press('Escape')
  await inboxPlace(page).click()
  await expect(decideList(page)).toContainText('読み込んでいます')
  await expect(decideList(page).locator('[data-decide-row]')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { __acbLayout: { holdDecideReads: (on: boolean) => void } }).__acbLayout.holdDecideReads(false))
  await expect(decideList(page).locator('[data-decide-row]')).toHaveCount(3)
})

test('an older server without 決めること: today\'s 受け箱 and やること, without a word', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: 'old' })
  await inboxPlace(page).click()
  await expect(page.locator('[data-inbox-place="inbox"]')).toBeVisible()
  await expect(decideList(page)).toHaveCount(0)
  await expect(inboxPlace(page).locator('[data-inbox-news]')).toHaveText('1')
  // Nothing of today's 受け箱 is left out without 決めること: the approval is its row again.
  await expect(page.locator('[data-inbox-row="record:approval-0000aa"]')).toBeVisible()
  await strip(page).locator('[data-destination="tasks"]').click()
  await expect(page.locator('[data-list-group]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('nothing to decide says so; off line keeps the rows with the time they were read', async ({ page }) => {
  await openPreview(page, 'skill-layout', { inbox: '1', decide: 'empty' })
  await inboxPlace(page).click()
  await expect(decideList(page).locator('[data-decide-empty]')).toContainText('決めることはありません')

  await openPreview(page, 'skill-layout', { inbox: '1', decide: '1' })
  await inboxPlace(page).click()
  await expect(decideList(page).locator('[data-decide-row]')).toHaveCount(3)
  await page.evaluate(() => (window as unknown as { __acbLayout: { goOffline: () => void } }).__acbLayout.goOffline())
  await expect(decideList(page).locator('[data-decide-stale]')).toContainText('確かめたときのもの')
  await expect(decideList(page).locator('[data-decide-row]')).toHaveCount(3)
})

test('a record 決めること shows is left out of お知らせ, and opening it from 決めること reads its notices there too', async ({ page }) => {
  await openPreview(page, 'skill-layout', { inbox: '1', decide: 'notice' })
  await inboxPlace(page).click()
  const list = decideList(page)
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  await expect(list.locator('[data-inbox-row="record:task-done0001"]')).toHaveCount(0)
  await list.getByRole('tab', { name: /決めること/ }).click()
  await list.locator('[data-decide-row="record:task-done0001"] button').click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __acbLayout: { calls: Array<{ name: string }> } }).__acbLayout.calls
    .filter(c => c.name === 'markNotificationsRead').length)).toBe(1)
})

test('とまり (気づき, the box, 頼んだこと) is drawn once above the tabs, the same under 決めること and お知らせ', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', decide: '1', insights: '1', tomari: '1' })
  await inboxPlace(page).click()
  const list = decideList(page)
  const once = async () => {
    await expect(page.locator('[data-tomari-talk]')).toHaveCount(1)
    await expect(page.getByRole('region', { name: '気づき' })).toHaveCount(1)
    // Outside the tab's panel: switching tabs neither draws it again nor takes it away.
    await expect(list.locator('[data-decide-top] [data-tomari-talk]')).toBeVisible()
    await expect(list.getByRole('tabpanel').locator('[data-tomari-talk]')).toHaveCount(0)
  }
  await once()
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  await once()
  await page.locator('[data-tomari-talk] textarea').fill('あとで聞きたいこと')
  await list.getByRole('tab', { name: /決めること/ }).click()
  // One part, kept mounted: what was typed stays when the tab changes.
  await expect(page.locator('[data-tomari-talk] textarea')).toHaveValue('あとで聞きたいこと')
  expectNoPageErrors(state)
})

test('お知らせ is one plain list: no second heading, no あなた待ち, no kinds — and a stop 決めること does not show stays reachable there', async ({ page }) => {
  await openPreview(page, 'skill-layout', { inbox: '1', decide: '1', stop: '1' })
  await inboxPlace(page).click()
  const list = decideList(page)
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  const panel = list.getByRole('tabpanel', { name: 'お知らせ' })
  await expect(panel.getByRole('heading')).toHaveCount(0)
  await expect(panel.getByText(/あなた待ち/)).toHaveCount(0)
  await expect(panel.locator('[data-inbox-elsewhere]')).toHaveCount(0)
  await expect(panel.locator('[data-inbox-kinds]')).toHaveCount(0)
  const chips = panel.getByRole('group', { name: '受け箱の絞り込み' })
  await expect(chips.getByRole('button')).toHaveText(['新着', /^確認したもの/])
  await expect(panel.getByRole('button', { name: '知らせの設定' })).toBeVisible()

  // The stopped job (あなた待ち today; not a decision of 決めること) is the first row, with its ［済んだ］; the notice under it.
  await expect(panel.locator('[data-inbox-row]')).toHaveCount(2)
  await expect(panel.locator('[data-inbox-row]').first()).toHaveAttribute('data-inbox-row', 'notice:n-stop')
  await expect(panel.locator('[data-inbox-row="record:task-done0001"]')).toBeVisible()
  await panel.locator('[data-inbox-row="notice:n-stop"]').getByRole('button', { name: '済んだ' }).click()
  await expect(panel.locator('[data-inbox-row="notice:n-stop"]')).toHaveCount(0)

  // 確認したもの: what was looked at, as today.
  await chips.getByRole('button', { name: /^確認したもの/ }).click()
  await expect(panel.locator('[data-inbox-row="notice:n-stop"]')).toBeVisible()
  // The notice was seen on screen (no press): it is history too, and 新着 is empty — no 「すべて確認した」 to press.
  await expect(panel.locator('[data-inbox-row="record:task-done0001"]')).toBeVisible()
  await chips.getByRole('button', { name: '新着' }).click()
  await expect(panel.getByText('新しいお知らせはありません。')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'すべて確認した' })).toHaveCount(0)
  await expect(panel.getByRole('button', { name: '確認した', exact: true })).toHaveCount(0)
})

test('お知らせ is what happened, one line each: no due coming up, a settled notice gone by itself, a row opens its home; the switch off shows today\'s', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', decide: '1', more: '1' })
  await inboxPlace(page).click()
  const list = decideList(page)
  await list.getByRole('tab', { name: /お知らせ/ }).click()
  const panel = list.getByRole('tabpanel', { name: 'お知らせ' })
  // やることができた stays; 明日が期限 is やること's (no row); the overdue of something finished is not 新着.
  await expect(panel.locator('[data-inbox-row="record:task-made0001"]')).toBeVisible()
  await expect(panel.locator('[data-inbox-row="record:task-done0001"]')).toBeVisible()
  await expect(panel.locator('[data-inbox-row="record:task-due0001"]')).toHaveCount(0)
  await expect(panel.locator('[data-inbox-row="record:task-over0001"]')).toHaveCount(0)
  // One line: what happened and when; nothing to press but the row itself.
  const made = panel.locator('[data-inbox-row="record:task-made0001"]')
  await expect(made).toHaveAttribute('data-inbox-line', 'true')
  await expect(made.getByRole('button')).toHaveCount(1)
  const box = await made.boundingBox()
  expect(box!.height).toBeLessThan(48)
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/notices-stream.png` })
  // Its home: the やること's card in the middle.
  await made.getByRole('button').click()
  await expect(page.locator('[data-tab="record:task-made0001"]')).toBeVisible()
  // The settled one is history, never asked to be read.
  await panel.getByRole('group', { name: '受け箱の絞り込み' }).getByRole('button', { name: /^確認したもの/ }).click()
  await expect(panel.locator('[data-inbox-row="record:task-over0001"]')).toBeVisible()
  const read = await page.evaluate(() => (window as unknown as { __acbLayout: { calls: Array<{ name: string; args: unknown[] }> } }).__acbLayout.calls
    .filter(c => c.name === 'markNotificationsRead').flatMap(c => c.args[1] as string[]))
  expect(read).not.toContain('n-settled')
  expect(read).not.toContain('n-due')
  expectNoPageErrors(state)

  // The switch off: today's 受け箱 exactly, 明日が期限 included, its two counts on the title bar.
  await openPreview(page, 'skill-layout', { inbox: '1', more: '1' })
  await inboxPlace(page).click()
  await expect(page.locator('[data-inbox-place="inbox"] [data-inbox-row="record:task-due0001"]')).toBeVisible()
  await expect(page.locator('[data-inbox-button] [data-inbox-news]')).toBeVisible()
  await expect(page.locator('[data-inbox-button] [data-inbox-decide]')).toHaveCount(0)
})

test('without 決めること (an older server) or with the switch off, 受け箱 keeps today\'s heading, あなた待ち, kinds and とまり inside', async ({ page }) => {
  for (const decide of ['old', undefined]) {
    await openPreview(page, 'skill-layout', { inbox: '1', insights: '1', tomari: '1', stop: '1', ...(decide ? { decide } : {}) })
    await inboxPlace(page).click()
    const today = page.locator('[data-inbox-place="inbox"]')
    await expect(today.getByRole('heading', { name: '受け箱' })).toBeVisible()
    await expect(today.getByRole('group', { name: '受け箱の絞り込み' }).getByRole('button', { name: 'あなた待ち' })).toBeVisible()
    await expect(today.getByRole('region', { name: 'あなた待ち' })).toBeVisible()
    await expect(today.locator('[data-inbox-kinds]')).toBeVisible()
    await expect(today.locator('[data-inbox-row="record:approval-0000aa"]')).toBeVisible()
    await expect(today.locator('[data-tomari-talk]')).toHaveCount(1)
    await expect(decideList(page)).toHaveCount(0)
  }
})

// 「AI が済ませたもの」 (decide-list.md "What the AI dealt with by itself"): a quiet entry under 決めること with the count; open,
// one line a row with why; each row's button is what the server listed — 「やることに戻す」 sends the type's own 「やることにする」
// at the listed version, 「返事が要る」 (inbox.md "返事が要る") asks for a 返事のお願い at the listed version, and its line offers
// ［連絡を開く］ and ［取り消す］ (the 返事のお願い's 返事をしない at the version the press answered); a row whose action this app does
// not know has no button; a server without it (404) shows no entry at all.
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __acbLayout: { calls: Array<{ name: string; args: unknown[] }> } }).__acbLayout.calls)

test('「AI が済ませたもの」: the entry under 決めること opens the rows; やることに戻す sends やることにする at the listed version', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', decide: '1' })
  await inboxPlace(page).click()
  const list = decideList(page)
  const entry = list.locator('[data-ai-done-entry]')
  await expect(entry).toHaveText(/AI が済ませたもの\s*4件/)
  await expect(list.locator('[data-ai-done-row]')).toHaveCount(0)
  await entry.click()
  await expect(list.locator('[data-ai-done-row]')).toHaveCount(4)
  await expect(list.locator('[data-ai-done-row="interaction-ad0001"]')).toContainText('やることにしないと判断')
  await expect(list.locator('[data-ai-done-row="interaction-ad0002"]')).toContainText('返事は要らないと判断')
  await expect(list.locator('[data-ai-done-row="interaction-ad0003"]')).toContainText('メルマガ・一斉送信')
  await expect(list.locator('[data-ai-done-row="interaction-ad0002"] [data-ai-done-put-back]')).toHaveText('返事が要る')
  // A put-back this app does not know: no button.
  await expect(list.locator('[data-ai-done-row="interaction-ad0004"] [data-ai-done-put-back]')).toHaveCount(0)
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/decide-ai-done.png` })

  await list.locator('[data-ai-done-row="interaction-ad0001"] [data-ai-done-put-back]').click()
  await expect(list.locator('[data-ai-done-said]')).toContainText('やることに戻しました。AI の番です。')
  await expect(list.locator('[data-ai-done-row="interaction-ad0001"]')).toHaveCount(0)
  await expect(entry).toHaveText(/3件/)
  const acts = (await calls(page)).filter(c => c.name === 'actOnTask')
  expect(acts.map(c => c.args)).toEqual([['demo', 'interaction-ad0001', { action: 'take_up', expectedVersion: 2 }]])
  expectNoPageErrors(state)
})

// H08 (audit 12-17): with 「自動で進める」 off the AI does not take it up by itself, so the line says when it will, never
// 「AI の番です」 alone; ［連絡を開く］ opens the contact's card.
test('「AI が済ませたもの」: やることに戻す with 自動で進める off says when the AI looks; its line opens the contact', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', decide: '1', autorun: 'off' })
  await inboxPlace(page).click()
  const list = decideList(page)
  await list.locator('[data-ai-done-entry]').click()
  await list.locator('[data-ai-done-row="interaction-ad0001"] [data-ai-done-put-back]').click()
  const said = list.locator('[data-ai-done-said]')
  await expect(said).toContainText('やることに戻しました。AI が見るのは「自動で進める」がオンのときです。')
  await expect(said).not.toContainText('AI の番です')
  await said.locator('[data-ai-done-open-contact]').click()
  await expect(page.getByRole('region', { name: '連絡' })).toBeVisible()
  await expect.poll(async () => (await calls(page)).filter(c => c.name === 'getContact').map(c => c.args)).toContainEqual(['interaction-ad0001'])
  expectNoPageErrors(state)
})

test('「AI が済ませたもの」: 返事が要る makes a 返事のお願い at the listed version; its line offers the contact and takes it back', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', decide: '1' })
  await inboxPlace(page).click()
  const list = decideList(page)
  await list.locator('[data-ai-done-entry]').click()
  await list.locator('[data-ai-done-row="interaction-ad0002"] [data-ai-done-put-back]').click()
  const said = list.locator('[data-ai-done-said]')
  await expect(said).toContainText('返事のお願いにしました。AI が下書きを用意します')
  await expect(list.locator('[data-ai-done-row="interaction-ad0002"]')).toHaveCount(0)
  expect((await calls(page)).filter(c => c.name === 'markNeedsReply').map(c => c.args)).toEqual([['demo', 'interaction-ad0002', 2]])
  await expect(said.locator('[data-ai-done-open-contact]')).toBeVisible()
  await said.locator('[data-ai-done-undo]').click()
  // While the undo runs, no other row can be pressed (its answer must not land on another press's line).
  await expect(list.locator('[data-ai-done-row="interaction-ad0003"] [data-ai-done-put-back]')).toBeDisabled()
  await expect(said).toContainText('返事のお願いを取り消しました')
  await expect(list.locator('[data-ai-done-row="interaction-ad0003"] [data-ai-done-put-back]')).toBeEnabled()
  await expect(said.locator('[data-ai-done-undo]')).toHaveCount(0)
  const acts = (await calls(page)).filter(c => c.name === 'actOnTask')
  expect(acts.map(c => c.args)).toEqual([['demo', 'reply_request-ad0002', { action: 'drop', expectedVersion: 1, note: '返事が要るを取り消しました' }]])
  expectNoPageErrors(state)
})

test('「AI が済ませたもの」 is not there with the switch off, nor on a server without it (404)', async ({ page }) => {
  await openPreview(page, 'skill-layout', { inbox: '1', decide: '1', aidone: 'old' })
  await inboxPlace(page).click()
  await expect(decideList(page).locator('[data-decide-row]')).toHaveCount(3)
  await expect(page.locator('[data-ai-done]')).toHaveCount(0)

  await openPreview(page, 'skill-layout', { inbox: '1', decide: '1' })
  await inboxPlace(page).click()
  await expect(decideList(page).locator('[data-ai-done-entry]')).toBeVisible()
  await page.getByRole('button', { name: 'あなたのメニュー' }).click()
  await page.getByRole('menuitemcheckbox', { name: /新しい受け箱/ }).click()
  await expect(page.locator('[data-ai-done]')).toHaveCount(0)
  await expect(page.locator('[data-inbox-place="inbox"]')).toBeVisible()
})

test('決めること shows the member\'s outside works still moving or waiting for a person, never a finished one (memo 67)', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', decide: '1', outside: '1' })
  await inboxPlace(page).click()
  const works = decideList(page).getByRole('region', { name: '外から届いた仕事' })
  await expect(works.locator('li')).toHaveCount(2)
  await expect(works).toContainText('T-101')
  await expect(works).toContainText('AI が途中で止まりました')
  await expect(works).not.toContainText('T-103')
  await expect(works.getByRole('button', { name: '片付ける' })).toHaveCount(1)
  expectNoPageErrors(state)
})

// 「確かめて送る」 (one job, one row): the approvals and the mail the member's AI prepared on a 案件 are one row with the 案件's
// name, and a job of only a thank-you mail has its row too; a server before sets keeps one row per approval.
for (const look of ['sets-before', 'sets'] as const) {
  test(`prepared jobs in 決めること: ${look === 'sets' ? 'one row a job, 「確かめて送る（N件）」' : 'an older server, one row an approval'}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const state = await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: look })
    await inboxPlace(page).click()
    const list = decideList(page)
    if (look === 'sets') {
      await expect(list.locator('[data-decide-row="set:run-deal01"]')).toContainText('みなと商事 研修導入')
      await expect(list.locator('[data-decide-row="set:run-deal01"]')).toContainText('確かめて送る（3件）')
      await expect(list.locator('[data-decide-row="set:run-mail01"]')).toContainText('あおば工業 研修導入')
      await expect(list.locator('[data-decide-row="set:run-mail01"]')).toContainText('確かめて送る（1件）')
      // A job to press is no やること coming back.
      await expect(list.locator('[data-decide-row="set:run-mail01"] [data-decide-tasks-tag]')).toHaveCount(0)
      await expect(list.locator('[data-decide-row^="record:approval-0000s"]')).toHaveCount(0)
    } else {
      await expect(list.locator('[data-decide-row^="record:approval-0000s"]')).toHaveCount(2)
      await expect(list.locator('[data-decide-row^="set:"]')).toHaveCount(0)
    }
    if (process.env.SCREENSHOTS) await list.screenshot({ path: `${process.env.SCREENSHOTS}/decide-${look}.png` })
    expectNoPageErrors(state)
  })
}

test('受け箱: an AI about to start says 「これから始めます」, never 「AI が始めました」 before it began', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  // The badge is drawn in today's 受け箱 (the new one's お知らせ shows the line, the server's own words).
  const state = await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', tostart: '1' })
  await inboxPlace(page).click()
  await expect(page.locator('[data-inbox-row="record:deal-soon0001"]')).toContainText('これから始めます')
  await expect(page.locator('[data-inbox-row="record:deal-soon0001"]')).not.toContainText('AI が始めました')
  await expect(page.locator('[data-inbox-row="record:deal-began001"]')).toContainText('AI が始めました')
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/notices-tostart.png` })
  expectNoPageErrors(state)
})

const activeTab = (page: Page) => page.locator('[data-work-card], [data-testid="record-card"]')
const clickNotice = (page: Page, recordId?: string) => page.evaluate(id => (window as unknown as { __acbLayout: { macNotificationClicked: (id?: string) => void } }).__acbLayout.macNotificationClicked(id), recordId)

test('受け箱 opened with nothing in the middle opens what waits first; something open is never replaced', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: '1' })
  await inboxPlace(page).click()
  const list = decideList(page)
  await expect(list.locator('[data-decide-row="record:approval-0000aa"] button').first()).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('region', { name: '承認のお願い' })).toBeVisible()
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/opened-first.png` })
  // Another row is open: leaving 受け箱 and coming back leaves it where it is.
  await list.locator('[data-decide-row="record:task-accept01"] button').first().click()
  await expect(page.getByRole('region', { name: '承認のお願い' })).toBeHidden()
  await strip(page).locator('[data-destination="tasks"]').click()
  await inboxPlace(page).click()
  await expect(list.locator('[data-decide-row="record:task-accept01"] button').first()).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('region', { name: '承認のお願い' })).toBeHidden()
  expectNoPageErrors(state)
})

test('the clicked Mac notification of several things opens the first of 決めること, over what is open and from お知らせ', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: '1' })
  await inboxPlace(page).click()
  await decideList(page).locator('[data-decide-row="record:task-accept01"] button').first().click()
  await expect(page.getByRole('region', { name: '承認のお願い' })).toBeHidden()
  await page.getByRole('tab', { name: /^お知らせ/ }).click()
  await page.evaluate(() => (window as unknown as { __acbLayout: { gatheredNoticeClicked(): void } }).__acbLayout.gatheredNoticeClicked())
  await expect(decideList(page).locator('[data-decide-row="record:approval-0000aa"] button').first()).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('region', { name: '承認のお願い' })).toBeVisible()
  expectNoPageErrors(state)
})

test('a clicked Mac notification opens the card it is about: the meeting that still asks, the set\'s record, over what is open', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: 'question' })
  await clickNotice(page, 'task-review01')
  await expect(decideList(page)).toBeVisible()
  await expect(decideList(page).locator('[data-decide-row="record:task-review01"] button').first()).toHaveAttribute('aria-current', 'true')
  await expect(activeTab(page).first()).toContainText('B社 商談')
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/notice-meeting.png` })
  await clickNotice(page, 'approval-0000aa')
  await expect(page.getByRole('region', { name: '承認のお願い' })).toBeVisible()
  expectNoPageErrors(state)
  await openPreview(page, 'skill-layout', { inbox: '1', tasks: '1', decide: 'sets' })
  await clickNotice(page, 'approval-0000s2')
  await expect(decideList(page).locator('[data-decide-row="set:run-deal01"] button').first()).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('region', { name: '承認のお願い' })).toHaveCount(0)
})
