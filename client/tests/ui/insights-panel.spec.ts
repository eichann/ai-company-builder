// 気づき's panel at the top of 受け箱 (notifications.md "気づき in the app", orchestrator design §2), in the 受け箱
// list column. tests/skill-layout-ui.html?inbox=1&insights=….
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const inboxButton = (page: Page) => page.locator('[data-inbox-button]')
const panel = (page: Page) => page.getByRole('region', { name: '気づき' })
const card = (page: Page, recordId: string) => page.locator(`[data-insight*=":${recordId}:"]`)
const calls = (page: Page, name: string) => page.evaluate(n =>
  (window as unknown as { __acbLayout: { calls: Array<{ name: string; args: unknown[] }> } }).__acbLayout.calls.filter(c => c.name === n).map(c => c.args), name)

test('the panel sits at the top of 受け箱: three cards, the rest folded, the server’s words and check time, never an id', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: '1' })
  await inboxButton(page).click()
  const inbox = page.getByRole('region', { name: '受け箱' })
  await expect(inbox.getByRole('region', { name: '気づき' })).toBeVisible()
  await expect(panel(page)).toContainText('気になることが 4 件あります')
  // The member's own character, noticing; named only by its one name, never another.
  const character = panel(page).locator('[data-insights-character] svg.watch-character')
  await expect(character).toHaveAttribute('data-state', 'noticed')
  await expect(character).toHaveAttribute('aria-label', 'とまり')
  await expect(panel(page)).toContainText('14:30 に確かめました')
  await expect(panel(page).locator('[data-insight]')).toHaveCount(3)
  await expect(card(page, 'task-prep0001')).toContainText('佐藤さんから、まだ返事が来ていません')
  await expect(card(page, 'task-prep0001')).toContainText('返事の見込みは 11/25 で、今日で3営業日すぎています')
  // Above the inbox's own list.
  const panelBox = (await panel(page).boundingBox())!
  const listBox = (await inbox.locator('[data-inbox-row]').first().boundingBox())!
  expect(panelBox.y).toBeLessThan(listBox.y)
  // Folded by default: the 4th is not there until 「ほかに 1 件」 opens it; open, the toggle reads 「たたむ」 and folds again.
  await expect(card(page, 'task-asked0002')).toHaveCount(0)
  const fold = panel(page).locator('[data-insights-fold]')
  await expect(fold).toHaveText('ほかに 1 件')
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await fold.click()
  await expect(panel(page).locator('[data-insight]')).toHaveCount(4)
  await expect(card(page, 'task-asked0002')).toContainText('頼んだ「議事録のまとめ」の期限が過ぎています')
  await expect(fold).toHaveText('たたむ')
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  await fold.click()
  await expect(panel(page).locator('[data-insight]')).toHaveCount(3)
  await expect(fold).toHaveText('ほかに 1 件')
  // Plain Japanese: no record id, kind code or member id anywhere in the panel.
  const text = await panel(page).innerText()
  for (const id of ['task-prep0001', 'reply_overdue', 'asked_overdue', 'u_takahashi', 'outbound_message']) expect(text).not.toContain(id)
  // ［見張っているもの］: what is watched, the server's time, what is not seen.
  await panel(page).getByRole('button', { name: '見張っているもの' }).click()
  const watched = page.getByRole('dialog', { name: '見張っているもの' })
  await expect(watched).toContainText('頼んだやること')
  await expect(watched).toContainText('サーバーで 14:30 に確かめました')
  await expect(watched).toContainText('ACB の外（Gmail から直接など）で送ったメールの返事待ちは見ていません')
  await page.keyboard.press('Escape')
  await expect(watched).toHaveCount(0)
  // Always on the panel, small (design §2-4), not only inside 見張っているもの.
  await expect(panel(page).locator('[data-insights-never]')).toBeVisible()
  await expect(panel(page).locator('[data-insights-never]')).toHaveText('ACB の外（Gmail から直接など）で送ったメールの返事待ちは見ていません')
  await page.screenshot({ path: `test-results/insights.png` })
  expectNoPageErrors(state)
})

test('a card’s buttons only open: the nudge consultation, the draft’s card, the record’s card; each press counted as acted', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: '1' })
  await inboxButton(page).click()
  // ［催促の下書きを作る］ whose title this screen has not read (no task list here): the record's card, where the same
  // button is — and while it is open in the middle, its 気づき waits.
  await card(page, 'task-prep0001').getByRole('button', { name: '催促の下書きを作る' }).click()
  await expect(page.getByTestId('record-tab')).toBeVisible()
  await expect(card(page, 'task-prep0001')).toHaveCount(0)
  // ［下書きを確かめて送る…］: the inbox's mail card, where the inbox shows its cards.
  await card(page, 'reply_request-draft0001').getByRole('button', { name: '下書きを確かめて送る…' }).click()
  await expect(page.locator('[data-inbox-beside="mail"]')).toBeVisible()
  await expect(page.getByRole('tablist', { name: '開いているもの' }).getByTitle('acb-view:inbox', { exact: true })).toBeVisible()
  // While that draft's card is shown, its 気づき waits.
  await expect(card(page, 'reply_request-draft0001')).toHaveCount(0)
  // ［やることを開く］: that record's card in the middle instead; the first 気づき comes back, this one waits.
  await card(page, 'task-asked0001').getByRole('button', { name: 'やることを開く' }).click()
  await expect(card(page, 'task-asked0001')).toHaveCount(0)
  await expect(card(page, 'task-prep0001')).toBeVisible()
  const acted = (await calls(page, 'markInsight')).map(a => [(a[1] as string).split(':')[1], a[2]])
  expect(acted).toEqual([
    ['task-prep0001', { mark: 'acted', action: 'consultNudge' }],
    ['reply_request-draft0001', { mark: 'acted', action: 'openMailDraft' }],
    ['task-asked0001', { mark: 'acted', action: 'openRecord' }],
  ])
  expectNoPageErrors(state)
})

test('「…」: 後回し and 要らない mark the card (then it goes), 要らない offers a reason', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: '1' })
  await inboxButton(page).click()
  await card(page, 'task-asked0001').getByRole('button', { name: 'この気づきのほかの操作' }).click()
  await page.getByRole('menuitem', { name: /後回し：明日の朝まで/ }).click()
  await expect(card(page, 'task-asked0001')).toHaveCount(0)
  await expect(panel(page).getByRole('status')).toHaveText('明日の朝まで後回しにしました')
  await card(page, 'task-prep0001').getByRole('button', { name: 'この気づきのほかの操作' }).click()
  await page.getByRole('menuitem', { name: /要らない/ }).click()
  await expect(card(page, 'task-prep0001')).toHaveCount(0)
  await panel(page).getByRole('button', { name: '待つと決めている' }).click()
  const marks = (await calls(page, 'markInsight')).map(a => [(a[1] as string).split(':')[1], a[2]])
  expect(marks).toEqual([
    ['task-asked0001', { mark: 'snooze', until: 'tomorrow' }],
    ['task-prep0001', { mark: 'dismiss' }],
    ['task-prep0001', { mark: 'dismiss', reason: 'waiting_on_purpose' }],
  ])
  expectNoPageErrors(state)
})

test('「確認した」 on the card itself: the card goes at once, no reason asked, 後回し / 要らない still in 「…」', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: '1' })
  await inboxButton(page).click()
  const checked = card(page, 'task-prep0001').getByRole('button', { name: '確認した' })
  await expect(checked).toBeVisible()
  await checked.click()
  await expect(card(page, 'task-prep0001')).toHaveCount(0)
  await expect(panel(page).getByRole('status')).toHaveText('確認済みにしました')
  await expect(page.locator('[data-insights-reason]')).toHaveCount(0)
  await card(page, 'task-asked0001').getByRole('button', { name: 'この気づきのほかの操作' }).click()
  await expect(page.getByRole('menuitem', { name: /要らない/ })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /後回し：明日の朝まで/ })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /確認した/ })).toHaveCount(0)
  const marks = (await calls(page, 'markInsight')).map(a => [(a[1] as string).split(':')[1], a[2]])
  expect(marks).toEqual([['task-prep0001', { mark: 'checked' }]])
  expectNoPageErrors(state)
})

test('［催促の下書きを作る］: the title is read again at the press with the member’s session (never one kept from before), and no card opens instead', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: 'title' })
  await inboxButton(page).click()
  // Looked at once already (its card read, its title on screen), then another record opened instead.
  await card(page, 'task-prep0001').getByRole('button', { name: '待つ日を変える…' }).click()
  await expect(page.getByTestId('record-tab')).toBeVisible()
  await card(page, 'task-asked0001').getByRole('button', { name: 'やることを開く' }).click()
  await expect(card(page, 'task-prep0001')).toBeVisible()
  const before = (await calls(page, 'getRecordCard')).filter(a => a[1] === 'task-prep0001').length
  await card(page, 'task-prep0001').getByRole('button', { name: '催促の下書きを作る' }).click()
  await expect.poll(async () => (await calls(page, 'getRecordCard')).filter(a => a[1] === 'task-prep0001').length).toBe(before + 1)
  expectNoPageErrors(state)
})

test('the last card put away with 要らない: the cards go, the optional reason stays until chosen, then the quiet head row', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: 'one' })
  await inboxButton(page).click()
  await card(page, 'task-prep0001').getByRole('button', { name: 'この気づきのほかの操作' }).click()
  await page.getByRole('menuitem', { name: /要らない/ }).click()
  await expect(card(page, 'task-prep0001')).toHaveCount(0)
  await panel(page).getByRole('button', { name: 'もう済んでいる' }).click()
  await expect(panel(page).locator('[data-insights-reason]')).toHaveCount(0)
  await expect(panel(page).locator('[data-insight]')).toHaveCount(0)
  await expect(panel(page)).toContainText('いまは気になることはありません')
  expect((await calls(page, 'markInsight')).map(a => a[2])).toEqual([{ mark: 'dismiss' }, { mark: 'dismiss', reason: 'done_already' }])
  expectNoPageErrors(state)
})

test('with reduced motion the noticing character does not move; its posture and the words carry it', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: '1' })
  await inboxButton(page).click()
  const character = panel(page).locator('[data-insights-character] svg.watch-character')
  await expect(character).toHaveAttribute('data-state', 'noticed')
  const moving = await character.evaluate(svg => [svg, ...svg.querySelectorAll('*')].filter(el => getComputedStyle(el).animationName !== 'none').length)
  expect(moving).toBe(0)
  expectNoPageErrors(state)
})

test('off line: 「14:05 からサーバーにつながっていません…」 on the head row, and only opening offered (no 「…」)', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: 'offline' })
  await inboxButton(page).click()
  await expect(panel(page)).toContainText('14:05 からサーバーにつながっていません。それより後のことは確かめられていません')
  // Not confirmed: the character stands still (owner decision), nothing of it moves.
  const character = panel(page).locator('[data-insights-character] svg.watch-character')
  await expect(character).toHaveAttribute('data-state', 'stale')
  const moving = await character.evaluate(svg => [svg, ...svg.querySelectorAll('*')].filter(el => getComputedStyle(el).animationName !== 'none').length)
  expect(moving).toBe(0)
  await expect(card(page, 'task-prep0001').getByRole('button', { name: '催促の下書きを作る' })).toBeVisible()
  await expect(panel(page).getByRole('button', { name: 'この気づきのほかの操作' })).toHaveCount(0)
  await expect(panel(page).getByRole('button', { name: '確認した' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the member’s switch off (the default): no panel, the inbox as before', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: 'off' })
  await inboxButton(page).click()
  await expect(page.getByRole('region', { name: '受け箱' }).locator('[data-inbox-row]').first()).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

// Owner decision 2026-11-30: とまり no longer follows 「気づきを出す」. With 気づき off and とまり shown, its box still sits at the
// top of 受け箱, above the list, with no 気づき head row (before: nothing of とまり in the inbox).
test('「気づきを出す」 off but とまり shown: its box at the top of 受け箱, no 気づき panel', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: 'off', tomari: '1' })
  await inboxButton(page).click()
  const inbox = page.getByRole('region', { name: '受け箱' })
  const box = inbox.getByRole('textbox', { name: 'とまりに話しかける' })
  await expect(box).toBeVisible()
  await expect(panel(page)).toHaveCount(0)
  const row = inbox.locator('[data-inbox-row]').first()
  await expect(row).toBeVisible()
  expect((await box.boundingBox())!.y).toBeLessThan((await row.boundingBox())!.y)
  expectNoPageErrors(state)
})

// Design §2-4: while the switch is on the panel never goes silent — no notice is not 「何も止まっていない」.
test(`the switch on with nothing to show — the compact head row: とまり at rest, the check time, 見張っているもの`, async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: 'empty' })
  await inboxButton(page).click()
  await expect(page.getByRole('region', { name: '受け箱' }).getByRole('region', { name: '気づき' })).toBeVisible()
  await expect(panel(page)).toHaveAttribute('data-insights-quiet', 'true')
  await expect(panel(page).getByRole('heading')).toHaveText('いまは気になることはありません')
  const character = panel(page).locator('[data-insights-character] svg.watch-character')
  await expect(character).toHaveAttribute('data-state', 'idle')
  await expect(character).toHaveAttribute('aria-label', 'とまり')
  await expect(panel(page).locator('[data-insights-checked]')).toHaveText('14:30 に確かめました')
  await expect(panel(page).locator('[data-insight]')).toHaveCount(0)
  await expect(panel(page).locator('[data-insights-fold]')).toHaveCount(0)
  await expect(panel(page).locator('[data-insights-unchecked]')).toHaveCount(0)
  await panel(page).getByRole('button', { name: '見張っているもの' }).click()
  await expect(page.getByRole('dialog', { name: '見張っているもの' })).toContainText('サーバーで 14:30 に確かめました')
  await page.keyboard.press('Escape')
  // Compact: it does not push the inbox's list down much.
  const box = (await panel(page).boundingBox())!
  expect(box.height).toBeLessThan(120)
  await page.screenshot({ path: `test-results/insights-empty.png` })
  expectNoPageErrors(state)
})

test('every kind turned off: the head row and 見張っているもの say so — nothing reads as 「何も止まっていない」', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: 'empty-none-watched' })
  await inboxButton(page).click()
  await expect(panel(page).getByRole('heading')).toHaveText('見張っている種類がありません')
  await panel(page).getByRole('button', { name: '見張っているもの' }).click()
  const watched = page.getByRole('dialog', { name: '見張っているもの' })
  await expect(watched).toContainText('どの種類もオフです')
  await expect(watched).not.toContainText('頼んだやること')
  expectNoPageErrors(state)
})

test('the switch on, off line with nothing to show: the head row says so honestly and とまり stands still', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: 'empty-offline' })
  await inboxButton(page).click()
  await expect(panel(page).getByRole('heading')).toHaveText('気になることは見つかっていません')
  await expect(panel(page).locator('[data-insights-checked]')).toHaveText('14:05 に確かめました')
  await expect(panel(page).locator('[data-insights-unchecked]')).toHaveText('14:05 からサーバーにつながっていません。それより後のことは確かめられていません')
  const character = panel(page).locator('[data-insights-character] svg.watch-character')
  await expect(character).toHaveAttribute('data-state', 'stale')
  await expect(character).toHaveAttribute('aria-label', 'とまり')
  await expect(panel(page)).not.toContainText('いまは気になることはありません')
  expectNoPageErrors(state)
})

test('the switch on, never checked yet: 「まだ確かめられていません」, no check time, とまり stands still', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: 'unchecked' })
  await inboxButton(page).click()
  await expect(panel(page).getByRole('heading')).toHaveText('まだ確かめられていません')
  await expect(panel(page).locator('[data-insights-checked]')).toHaveCount(0)
  await expect(panel(page).locator('[data-insights-unchecked]')).toHaveText('まだサーバーで確かめられていません。気になることがあるかどうかは、つながってから分かります')
  await expect(panel(page).locator('[data-insights-character] svg.watch-character')).toHaveAttribute('data-state', 'stale')
  await expect(panel(page).getByRole('button', { name: '見張っているもの' })).toBeVisible()
  expectNoPageErrors(state)
})

// とまり design D15 (piece U6): stage 2's 「ACB に聞く」 — the character opening a new consultation each time — became とまり.
// Where とまり is shown the character is 「とまりに話しかける」: its press puts the caret in とまり's box above the cards and
// opens nothing; the consultations' state is said to live in 「頼んだこと」 / 「AIへの相談」, never in 気づき. Without とまり
// the character is no button at all, and 「頼んだこと」 (which is not there) is not named.
test(`the character talks to とまり (never a new consultation); consultations are pointed to, not shown`, async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { inbox: '1', insights: '1', tomari: '1' })
  await inboxButton(page).click()
  const press = panel(page).getByRole('button', { name: 'とまりに話しかける' })
  await expect(press).toHaveAttribute('data-insights-character', 'noticed')
  await press.click()
  await expect(panel(page).getByRole('textbox', { name: 'とまりに話しかける' })).toBeFocused()
  await expect(page.getByRole('dialog', { name: 'とまりの入力の帯' })).toHaveCount(0)
  await panel(page).getByRole('button', { name: '見張っているもの' }).click()
  await expect(page.locator('[data-insights-consultations]')).toHaveText('AI への相談の様子は、ここには出しません。とまりに頼んだものは「頼んだこと」に、ほかの相談は「AIへの相談」の一覧に出ます')
  expectNoPageErrors(state)

  const without = await openPreview(page, 'skill-layout', { inbox: '1', insights: '1' })
  await inboxButton(page).click()
  await expect(panel(page).locator('[data-insights-character]')).toBeVisible()
  await expect(panel(page).getByRole('button', { name: 'とまりに話しかける' })).toHaveCount(0)
  await panel(page).getByRole('button', { name: '見張っているもの' }).click()
  await expect(page.locator('[data-insights-consultations]')).toHaveText('AI への相談の様子は、ここには出しません。「AIへの相談」の一覧に出ます')
  expectNoPageErrors(without)
})
