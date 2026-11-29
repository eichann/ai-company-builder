// The two frames of the main screen (renderer-structure.md "The frame"): the classic one and the destination
// frame (UX stage 5, plan 4) arrange the same parts, so the same checks run in both — the middle's tabs behave
// the same, opening something never changes the consultation on the right, and switching to the other frame and
// back shows this frame's layout as it was. Main screen: tests/skill-layout-ui.html?frame=classic|destinations.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const ROOT = '/Users/demo/会社'
const FRAMES = ['classic', 'destinations'] as const
type Frame = typeof FRAMES[number]
const CHAT_DIVIDER: Record<Frame, string> = { classic: '左の欄とチャットの境目', destinations: '中身とAIへの相談の境目' }
const LAYOUT_KEY: Record<Frame, string> = { classic: 'layout:demo', destinations: 'frameLayout:demo' }
const SWITCH_TO_OTHER: Record<Frame, string> = { classic: '新しい画面の形にする', destinations: '前の画面の形に戻す' }
const MANUAL_NOW = new Date('2026-11-20T10:30:00+09:00')
const other = (frame: Frame): Frame => (frame === 'classic' ? 'destinations' : 'classic')

// The left tab (classic) or the strip's destination (new): a button named by the destination either way.
const place = (page: Page, name: RegExp) => page.getByRole('button', { name }).first()
const tab = (page: Page, path: string) => page.getByRole('tablist', { name: '開いているもの' }).getByTitle(path, { exact: true })
const chatDivider = (page: Page, frame: Frame) => page.getByRole('separator', { name: CHAT_DIVIDER[frame] })
const left = async (page: Page, frame: Frame) => Math.round((await chatDivider(page, frame).boundingBox())!.x)
const stored = (page: Page, key: string) => page.evaluate(k => localStorage.getItem(k), key)
const switchFrame = async (page: Page, from: Frame) => {
  await page.getByRole('button', { name: 'あなたのメニュー' }).click()
  await page.getByRole('menuitem', { name: SWITCH_TO_OTHER[from] }).click()
}
const inFrame = (page: Page, frame: Frame) =>
  expect(page.locator('[data-destination-strip]')).toHaveCount(frame === 'destinations' ? 1 : 0)

for (const frame of FRAMES) {
  test.describe(`${frame} frame`, () => {
    test('tabs: a click opens the preview tab the next click replaces, a double click keeps it, closing and 片づける / 開き直す work', async ({ page }) => {
      const state = await openPreview(page, 'skill-layout', { frame })
      await inFrame(page, frame)
      await place(page, /^ファイル$/).click()
      await page.getByRole('button', { name: 'README.md' }).click()
      await expect(tab(page, `${ROOT}/README.md`)).toHaveClass(/italic/)
      await page.getByRole('button', { name: '総務', exact: true }).click()
      await page.getByRole('button', { name: '備品.md' }).click()
      // The preview tab was replaced: one tab, the new file, still a preview.
      await expect(tab(page, `${ROOT}/README.md`)).toHaveCount(0)
      await expect(tab(page, `${ROOT}/総務/備品.md`)).toHaveClass(/italic/)
      await tab(page, `${ROOT}/総務/備品.md`).dblclick()
      await expect(tab(page, `${ROOT}/総務/備品.md`)).not.toHaveClass(/italic/)
      await page.getByRole('button', { name: '全社', exact: true }).click()
      await page.getByRole('button', { name: 'README.md' }).dblclick()
      await expect(tab(page, `${ROOT}/README.md`)).not.toHaveClass(/italic/)

      await page.getByRole('button', { name: 'タブの操作' }).click()
      await page.getByRole('menuitem', { name: /タブを片づける/ }).click()
      await expect(tab(page, `${ROOT}/README.md`)).toHaveCount(0)
      await expect(tab(page, `${ROOT}/総務/備品.md`)).toHaveCount(0)
      await page.getByRole('button', { name: '片づけたタブを見る' }).click()
      await page.getByRole('dialog', { name: '片づけたタブ' }).getByRole('button', { name: '全部開き直す' }).click()
      await expect(tab(page, `${ROOT}/README.md`)).toBeVisible()
      await expect(tab(page, `${ROOT}/総務/備品.md`)).toBeVisible()
      expectNoPageErrors(state)
    })

    test('opening a task or a file never changes the consultation on the right', async ({ page }) => {
      // The manual's clock (tests/manual/shoot.spec.ts): its task is due today at 17:00, so after 17:00 it would be
      // 期限切れ, folded into 「まとめて直す…」 with no row to open (tasks-ui.md) — the test failed every evening.
      await page.clock.setFixedTime(MANUAL_NOW)
      const state = await openPreview(page, 'skill-layout', { frame, manual: '1', tasks: 'manual' })
      const conversation = page.getByText('営業部の訪問メモ_1123.md を読んで、A社の田村さんへのお礼メールの下書きを')
      await expect(conversation).toBeVisible()
      await expect(page.getByText('A社へのお礼メール', { exact: true })).toBeVisible()

      await place(page, /^やること/).click()
      await page.getByRole('region', { name: 'やることの一覧' }).getByText('お礼メールを確かめて送る').click()
      await expect(page.getByTestId('record-tab')).toBeVisible()
      await place(page, /^ファイル$/).click()
      await page.getByRole('button', { name: 'はじめに.md' }).dblclick()
      await expect(tab(page, '/Users/yamada/AI Company Builder/検証A社/はじめに.md')).toBeVisible()

      await expect(page.getByText('A社へのお礼メール', { exact: true })).toBeVisible()
      await expect(conversation).toBeVisible()
      expectNoPageErrors(state)
    })

    test('switching to the other frame and back shows this frame’s layout unchanged; the choice survives a restart', async ({ page }) => {
      const seed = {
        'layout:demo': JSON.stringify({ version: 2, trees: {
          screen: { type: 'split', id: 'screen', direction: 'row', children: [{ type: 'pane', id: 'side' }, { type: 'pane', id: 'chat' }], sizes: [null, 500] },
        } }),
        'frameLayout:demo': JSON.stringify({ version: 1, list: 240, chat: 360 }),
      }
      const state = await openPreview(page, 'skill-layout', { frame, seed: JSON.stringify(seed) })
      await inFrame(page, frame)
      const before = await left(page, frame)
      const savedBefore = await stored(page, LAYOUT_KEY[frame])

      await switchFrame(page, frame)
      const there = other(frame)
      await inFrame(page, there)
      // A change made there is saved under that frame's key only.
      const otherBefore = await stored(page, LAYOUT_KEY[there])
      await chatDivider(page, there).focus()
      await page.keyboard.press('Shift+ArrowLeft')
      await expect.poll(() => stored(page, LAYOUT_KEY[there])).not.toBe(otherBefore)
      expect(await stored(page, LAYOUT_KEY[frame])).toBe(savedBefore)

      await switchFrame(page, there)
      await inFrame(page, frame)
      expect(await left(page, frame)).toBe(before)
      expect(await stored(page, LAYOUT_KEY[frame])).toBe(savedBefore)

      // The choice is this PC's: an app restart opens the frame chosen last.
      await switchFrame(page, frame)
      await openPreview(page, 'skill-layout', { keep: '1' })
      await inFrame(page, there)
      expectNoPageErrors(state)
    })

    test('switching the frame keeps the consultation and the open tabs mounted (a reply being written is not cut)', async ({ page }) => {
      const state = await openPreview(page, 'skill-layout', { frame, manual: '1' })
      const message = page.getByText('営業部の訪問メモ_1123.md を読んで、A社の田村さんへのお礼メールの下書きを')
      await place(page, /^ファイル$/).click()
      await page.getByRole('button', { name: 'はじめに.md' }).dblclick()
      const doc = tab(page, '/Users/yamada/AI Company Builder/検証A社/はじめに.md')
      await expect(doc).toBeVisible()
      // Marks on the very elements: an unmount and mount again would draw new ones without them.
      await message.evaluate(el => { (el as HTMLElement).dataset.keptMark = 'chat' })
      await doc.evaluate(el => { (el as HTMLElement).dataset.keptMark = 'tab' })

      await switchFrame(page, frame)
      await inFrame(page, other(frame))
      await expect(page.locator('[data-kept-mark="chat"]')).toBeVisible()
      await expect(page.locator('[data-kept-mark="tab"]')).toBeVisible()
      await switchFrame(page, other(frame))
      await inFrame(page, frame)
      await expect(page.locator('[data-kept-mark="chat"]')).toBeVisible()
      await expect(page.locator('[data-kept-mark="tab"]')).toBeVisible()
      expectNoPageErrors(state)
    })
  })
}

// The inbox in both frames (UX stage 5 S2, notifications.md "Working through the inbox"): the same list, the same card and
// the same working through; only where the card shows differs — beside the list in the classic bottom panel, as the
// middle's one inbox tab in the destination frame (［閉じる］ and Esc close that tab).
const inboxButton = (page: Page) => page.locator('[data-inbox-button]')
const inboxCard = (page: Page) => page.locator('[data-work-card="inbox"]')
const inboxTab = (page: Page) => tab(page, 'acb-view:inbox')
/** The tab selected in the middle's tab bar (the title's element sits inside it). */
const selectedTab = (page: Page) => page.getByRole('tablist', { name: '開いているもの' }).getByRole('tab', { selected: true })
const openApproval = (page: Page, id: string) =>
  page.locator(`[data-inbox-row="record:${id}"]`).getByRole('button', { name: '承認する…' }).click()

for (const frame of FRAMES) {
  test(`${frame} frame: an inbox row opens its card; ［閉じる］ closes it; working through moves to the next card in the same place`, async ({ page }) => {
    const state = await openPreview(page, 'skill-layout', { frame, inbox: 'work' })
    await inboxButton(page).click()
    await openApproval(page, 'approval-0000aa')
    const card = inboxCard(page)
    await expect(card).toContainText('金額の変更')
    if (frame === 'classic') {
      // Beside the list inside the bottom panel; no tab opens.
      await expect(page.getByRole('region', { name: '受け箱' }).locator('[data-work-card="inbox"]')).toBeVisible()
      await expect(inboxTab(page)).toHaveCount(0)
    } else {
      // A tab in the middle, beside the list column.
      await expect(inboxTab(page)).toBeVisible()
      await expect(page.getByTestId('view-tab').locator('[data-work-card="inbox"]')).toBeVisible()
      await expect(page.getByRole('region', { name: '受け箱' }).locator('[data-work-card="inbox"]')).toHaveCount(0)
    }
    await card.getByRole('button', { name: '閉じる' }).click()
    await expect(card).toHaveCount(0)
    await expect(inboxTab(page)).toHaveCount(0)

    // Esc from the card: as a tab it closes it; beside the list it goes back to its row (unchanged).
    await openApproval(page, 'approval-0000aa')
    await card.focus()
    await page.keyboard.press('Escape')
    if (frame === 'classic') {
      await expect(card).toBeVisible()
      await expect(page.locator('[data-inbox-row="record:approval-0000aa"] [data-work-row]')).toBeFocused()
    } else {
      await expect(card).toHaveCount(0)
      await expect(inboxTab(page)).toHaveCount(0)
      await openApproval(page, 'approval-0000aa')
    }

    // Finished on its card: the next row's card takes its place, and the list says so.
    await expect(card.getByRole('group', { name: '一覧の何件目か' })).toContainText('1 / 3')
    await card.getByRole('button', { name: '承認する', exact: true }).click()
    await expect(card).toContainText('値引きの承認')
    await expect(page.locator('[data-work-notice]')).toHaveText('「金額の変更」を片づけました。次の件です')
    if (frame === 'destinations') await expect(inboxTab(page)).toHaveCount(1)
    await page.screenshot({ path: `test-results/frame-${frame}-inbox-card.png` })
    expectNoPageErrors(state)
  })
}

test('destination frame: 受け箱 and 連絡 are places of the strip (受け箱 with the title bar’s counts, 連絡 none); the classic frame keeps them off its tabs', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1' })
  const strip = page.locator('[data-destination-strip]')
  const names = await strip.locator('[data-destination-name]').allTextContents()
  expect(names[0]).toBe('受け箱')
  expect(names).toContain('連絡')
  // The same two counts as the title bar (新着 1, あなた待ち 1); 連絡 shows none.
  const inboxPlace = strip.locator('[data-destination="inbox"]')
  await expect(inboxPlace.locator('[data-inbox-news]')).toHaveText('1')
  await expect(inboxPlace.locator('[data-inbox-waiting]')).toHaveText('1')
  const contactPlace = strip.locator('[data-destination="contact"]')
  await expect(contactPlace.locator('[data-destination-mark], [data-inbox-news], [data-inbox-waiting]')).toHaveCount(0)

  // The title bar's ［受け箱］ chooses the place (no panel laid over the middle).
  await place(page, /^ファイル$/).click()
  await inboxButton(page).click()
  await expect(inboxPlace).toHaveAttribute('aria-current', 'page')
  await expect(inboxButton(page)).toHaveAttribute('aria-pressed', 'true')
  const list = page.locator('[data-inbox-place]')
  await expect(list).toHaveAttribute('data-inbox-place', 'inbox')
  await expect(list.locator('[data-inbox-row="record:approval-0000aa"]')).toBeVisible()
  await expect(list.locator('[data-inbox-kinds]')).toBeVisible()
  await expect(page.getByRole('separator', { name: /下のパネル/ })).toHaveCount(0)

  // 連絡: the same list narrowed to 連絡・メール (no kind chips; an approval or a plain notice is not there).
  await contactPlace.click()
  await expect(list).toHaveAttribute('data-inbox-place', 'contact')
  await expect(list.locator('[data-inbox-row="record:approval-0000aa"]')).toHaveCount(0)
  await expect(list.locator('[data-inbox-row="record:task-done0001"]')).toHaveCount(0)
  await expect(list.locator('[data-inbox-kinds]')).toHaveCount(0)
  await page.screenshot({ path: 'test-results/frame-destinations-contact.png' })

  // ⌘J chooses 受け箱 again.
  await page.keyboard.press('ControlOrMeta+j')
  await expect(list).toHaveAttribute('data-inbox-place', 'inbox')
  await page.screenshot({ path: 'test-results/frame-destinations-inbox.png' })

  // The classic frame: no 受け箱 / 連絡 among the left tabs (its inbox is the bottom panel).
  await switchFrame(page, 'destinations')
  await inFrame(page, 'classic')
  await expect(page.locator('[data-left-tab="files"]')).toBeVisible()
  await expect(page.locator('[data-left-tab="inbox"], [data-left-tab="contact"]')).toHaveCount(0)
  await expect(page.locator('[data-inbox-place]')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('classic frame: a press answered after its card was closed beside the list opens no next card (owner 2026-11-29)', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'classic', inbox: 'work', slow: '1' })
  await inboxButton(page).click()
  await openApproval(page, 'approval-0000aa')
  const card = inboxCard(page)
  await expect(card).toContainText('金額の変更')
  await card.getByRole('button', { name: '承認する', exact: true }).click()
  await card.getByRole('button', { name: '閉じる' }).click()
  await expect(card).toHaveCount(0)
  // The answer lands (the row leaves the list): the panel stays as the member left it, no card beside.
  await expect(page.locator('[data-inbox-row="record:approval-0000aa"]')).toHaveCount(0, { timeout: 5000 })
  await expect(page.locator('[data-inbox-row="record:approval-0000bb"]')).toBeVisible()
  await expect(card).toHaveCount(0)
  // Enter on a row still opens its card as before.
  await page.locator('[data-inbox-row="record:approval-0000bb"] [data-work-row]').focus()
  await page.keyboard.press('Enter')
  await expect(card).toContainText('値引きの承認')
  expectNoPageErrors(state)
})

test('destination frame: a card closed with Esc opens again with Enter on its row; a press answered after its tab closed opens nothing (Codex review)', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: 'work', slow: '1' })
  await inboxButton(page).click()
  await openApproval(page, 'approval-0000aa')
  const card = inboxCard(page)
  await card.focus()
  await page.keyboard.press('Escape')
  await expect(card).toHaveCount(0)
  const row = page.locator('[data-inbox-row="record:approval-0000aa"] [data-work-row]')
  await expect(row).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(card).toContainText('金額の変更')
  await expect(inboxTab(page)).toBeVisible()

  // Approved, then the tab closed before the answer came: the next card does not open by itself.
  await card.getByRole('button', { name: '承認する', exact: true }).click()
  await card.getByRole('button', { name: '閉じる' }).click()
  await expect(inboxTab(page)).toHaveCount(0)
  await expect(page.locator('[data-inbox-row="record:approval-0000aa"]')).toHaveCount(0, { timeout: 5000 })
  await expect(inboxTab(page)).toHaveCount(0)
  await expect(card).toHaveCount(0)
  expectNoPageErrors(state)
})

test('destination frame: a press answered after the member selected another tab never selects the card’s tab again (Codex review of stage 5)', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: 'work', slow: '1' })
  const readme = tab(page, `${ROOT}/README.md`)
  await place(page, /^ファイル$/).click()
  await page.getByRole('button', { name: 'README.md' }).dblclick()
  await inboxButton(page).click()
  await openApproval(page, 'approval-0000aa')
  const card = inboxCard(page)
  await expect(card).toContainText('金額の変更')
  await card.getByRole('button', { name: '承認する', exact: true }).click()
  // The member looks at another tab while the answer is on its way.
  await readme.click()
  await expect(selectedTab(page).getByTitle(`${ROOT}/README.md`, { exact: true })).toHaveCount(1)
  await expect(page.locator('[data-inbox-row="record:approval-0000aa"]')).toHaveCount(0, { timeout: 5000 })
  // The answer moved nothing on screen: README stays selected, the card's tab stays where it was, not selected.
  await expect(page.locator('[data-work-notice]')).toHaveText('「金額の変更」を片づけました。次の件は一覧から開けます')
  await expect(selectedTab(page).getByTitle(`${ROOT}/README.md`, { exact: true })).toHaveCount(1)
  await expect(inboxTab(page)).toHaveCount(1)
  // Back on the card's tab: the finished card, not the next one opened behind the member's back.
  await inboxTab(page).click()
  await expect(card).toContainText('金額の変更')
  await expect(card).not.toContainText('値引きの承認')
  expectNoPageErrors(state)
})

test('destination frame: after a frame switch, ← never brings the inbox’s card tab back (Codex review of stage 5)', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: 'work' })
  const readme = tab(page, `${ROOT}/README.md`)
  await place(page, /^ファイル$/).click()
  await page.getByRole('button', { name: 'README.md' }).dblclick()
  await inboxButton(page).click()
  await openApproval(page, 'approval-0000aa')
  await expect(inboxTab(page)).toBeVisible()
  await readme.click()
  await switchFrame(page, 'destinations')
  await inFrame(page, 'classic')
  await expect(inboxTab(page)).toHaveCount(0)
  const back = page.getByRole('button', { name: '戻る' })
  for (let i = 0; i < 3 && await back.isEnabled(); i++) {
    await back.click()
    await expect(inboxTab(page)).toHaveCount(0)
  }
  // A card opened in classic's inbox is drawn once, beside its list in the bottom panel.
  await expect(page.getByRole('region', { name: '受け箱' })).toBeVisible()
  await openApproval(page, 'approval-0000aa')
  await expect(inboxCard(page)).toHaveCount(1)
  await expect(inboxTab(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('destination frame: the card’s tab closed by its ×, ［閉じる］ or Esc never comes back with ← or → (2nd Codex review of stage 5)', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: 'work' })
  await place(page, /^ファイル$/).click()
  await page.getByRole('button', { name: 'README.md' }).dblclick()
  await page.getByRole('button', { name: '総務', exact: true }).click()
  await page.getByRole('button', { name: '備品.md' }).dblclick()
  const back = page.getByRole('button', { name: '戻る' })
  const forward = page.getByRole('button', { name: '進む' })
  for (const how of ['×', '閉じる', 'Esc'] as const) {
    await inboxButton(page).click()
    await openApproval(page, 'approval-0000aa')
    await expect(selectedTab(page).getByTitle('acb-view:inbox', { exact: true })).toHaveCount(1)
    if (how === '×') await selectedTab(page).getByRole('button').last().click()
    else if (how === '閉じる') await inboxCard(page).getByRole('button', { name: '閉じる' }).click()
    else { await inboxCard(page).focus(); await page.keyboard.press('Escape') }
    await expect(inboxTab(page)).toHaveCount(0)
    // The tab shown instead is where ← → go from; neither way reaches the card's tab again.
    await expect(selectedTab(page).getByTitle(`${ROOT}/総務/備品.md`, { exact: true })).toHaveCount(1)
    for (let i = 0; i < 4 && await back.isEnabled(); i++) { await back.click(); await expect(inboxTab(page)).toHaveCount(0) }
    for (let i = 0; i < 4 && await forward.isEnabled(); i++) { await forward.click(); await expect(inboxTab(page)).toHaveCount(0) }
    await expect(selectedTab(page).getByTitle(`${ROOT}/総務/備品.md`, { exact: true })).toHaveCount(1)
  }
  expectNoPageErrors(state)
})

test('destination frame: switching the frame while the card’s tab is shown makes the tab shown instead the place ← goes back from (Codex review of this fix)', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: 'work' })
  const readme = tab(page, `${ROOT}/README.md`)
  const supplies = tab(page, `${ROOT}/総務/備品.md`)
  await place(page, /^ファイル$/).click()
  await page.getByRole('button', { name: 'README.md' }).dblclick()
  await page.getByRole('button', { name: '総務', exact: true }).click()
  await page.getByRole('button', { name: '備品.md' }).dblclick()
  await readme.click()
  await inboxButton(page).click()
  await openApproval(page, 'approval-0000aa')
  await expect(selectedTab(page).getByTitle('acb-view:inbox', { exact: true })).toHaveCount(1)
  await switchFrame(page, 'destinations')
  await inFrame(page, 'classic')
  // The card's tab goes, the last tab left is shown, and ← goes back to README (shown before the card), → returns.
  await expect(selectedTab(page).getByTitle(`${ROOT}/総務/備品.md`, { exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: '戻る' }).click()
  await expect(selectedTab(page).getByTitle(`${ROOT}/README.md`, { exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: '進む' }).click()
  await expect(selectedTab(page).getByTitle(`${ROOT}/総務/備品.md`, { exact: true })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '進む' })).toBeDisabled()
  await expect(supplies).toHaveCount(1)
  await expect(inboxTab(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('destination frame: the inbox’s card tab is not restored after a restart, and closes when the frame switches', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: 'work' })
  const readme = tab(page, `${ROOT}/README.md`)
  await place(page, /^ファイル$/).click()
  await page.getByRole('button', { name: 'README.md' }).dblclick()
  await inboxButton(page).click()
  await openApproval(page, 'approval-0000aa')
  await expect(inboxTab(page)).toBeVisible()
  await openPreview(page, 'skill-layout', { keep: '1', inbox: 'work' })
  await inFrame(page, 'destinations')
  // The tabs come back (README), the inbox's card tab does not.
  await expect(readme).toBeVisible()
  await expect(inboxTab(page)).toHaveCount(0)

  await page.locator('[data-destination="inbox"]').click()
  await openApproval(page, 'approval-0000aa')
  await expect(inboxTab(page)).toBeVisible()
  await switchFrame(page, 'destinations')
  await inFrame(page, 'classic')
  // The inbox stays on screen as the bottom panel, ファイル beside it: the middle's tabs are there, without the card's.
  await expect(page.getByRole('region', { name: '受け箱' })).toBeVisible()
  await expect(readme).toBeVisible()
  await expect(inboxTab(page)).toHaveCount(0)
  await expect(inboxCard(page)).toHaveCount(0)
  // And back: the bottom panel on screen becomes the 受け箱 place.
  await switchFrame(page, 'classic')
  await inFrame(page, 'destinations')
  await expect(page.locator('[data-destination="inbox"]')).toHaveAttribute('aria-current', 'page')
  expectNoPageErrors(state)
})

// The consultation's list (UX stage 5 S4, decisions 21・22 #5 and #12; destinationLayout.ts `consultationListPlacement`):
// in the destination frame it starts open beside the conversation in a window of 1600 px or more, is folded and opens
// over the conversation in a narrower one, and folds first when the middle would get too narrow; the conversation
// stays. Entering a placement applies its default; within one only the member opens or closes it.
const consultationList = (page: Page) => page.locator('[data-consultation-list]')
const listToggle = (page: Page) => page.getByRole('button', { name: 'AIへの相談の一覧を開閉' })
const MESSAGE = '営業部の訪問メモ_1123.md を読んで、A社の田村さんへのお礼メールの下書きを'
const boxOf = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox())!
/** The middle's width: between the list column's divider and the consultation's. */
const middleWidth = async (page: Page) => {
  const listEdge = await boxOf(page.getByRole('separator', { name: '一覧と中身の境目' }))
  return (await boxOf(chatDivider(page, 'destinations'))).x - (listEdge.x + listEdge.width)
}

test('destination frame: the consultation list starts open beside the conversation from 1600 px; under 1600 it is folded and opens over it', async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 900 })
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', manual: '1' })
  // A list destination (Skill covers the middle, so it would need only the side's minimum).
  await place(page, /^ファイル$/).click()
  const conversation = page.getByText(MESSAGE)
  await expect(consultationList(page)).toHaveAttribute('data-consultation-list', 'beside')
  await expect(conversation).toBeVisible()
  // Beside: the list ends where the conversation's column starts, and the middle keeps its 360 px.
  const list = await boxOf(consultationList(page))
  expect(list.x + list.width).toBeLessThanOrEqual((await boxOf(conversation)).x)
  expect(await middleWidth(page)).toBeGreaterThanOrEqual(360)
  await page.screenshot({ path: 'test-results/frame-destinations-list-beside.png' })

  // Narrower than 1600: the list folds, the conversation stays; opened by hand it goes over the conversation.
  await page.setViewportSize({ width: 1599, height: 900 })
  await expect(consultationList(page)).toHaveCount(0)
  await expect(conversation).toBeVisible()
  await listToggle(page).click()
  await expect(consultationList(page)).toHaveAttribute('data-consultation-list', 'over')
  // Within the narrow band the hand choice holds while the window changes.
  await page.setViewportSize({ width: 1400, height: 900 })
  await expect(consultationList(page)).toHaveAttribute('data-consultation-list', 'over')
  await page.screenshot({ path: 'test-results/frame-destinations-list-over.png' })

  // Back to 1600: beside and open again; a hand close gives its room back to the middle and holds within that band.
  await page.setViewportSize({ width: 1600, height: 900 })
  await expect(consultationList(page)).toHaveAttribute('data-consultation-list', 'beside')
  const besideMiddle = await middleWidth(page)
  await listToggle(page).click()
  await expect(consultationList(page)).toHaveCount(0)
  await expect.poll(() => middleWidth(page)).toBe(besideMiddle + 256)
  await page.setViewportSize({ width: 1750, height: 900 })
  await expect(consultationList(page)).toHaveCount(0)
  await expect(conversation).toBeVisible()
  expectNoPageErrors(state)
})

test('destination frame: when the middle would get too narrow, the consultation list folds before any pane gets smaller', async ({ page }) => {
  // List column 400 + consultation 700: the list fits beside (the middle keeping 360) only from 1804 px.
  await page.setViewportSize({ width: 1900, height: 900 })
  const seed = { 'frameLayout:demo': JSON.stringify({ version: 1, list: 400, chat: 700 }) }
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', manual: '1', seed: JSON.stringify(seed) })
  await place(page, /^ファイル$/).click()
  const divider = chatDivider(page, 'destinations')
  await expect(consultationList(page)).toHaveAttribute('data-consultation-list', 'beside')
  await expect(divider).toHaveAttribute('aria-valuenow', '700')

  await page.setViewportSize({ width: 1700, height: 900 })
  await expect(consultationList(page)).toHaveCount(0)
  // The conversation keeps the width the member chose: the list gave its room to the middle.
  await expect(divider).toHaveAttribute('aria-valuenow', '700')
  await expect(page.getByText(MESSAGE)).toBeVisible()
  expect(await middleWidth(page)).toBeGreaterThanOrEqual(360)

  // The member's own resize never brings the list back under the pointer (Codex review): the divider follows the keys.
  await divider.focus()
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowRight')
  await expect(divider).toHaveAttribute('aria-valuenow', '572')
  await expect(consultationList(page)).toHaveCount(0)
  // A change of the window decides again: now it fits beside.
  await page.setViewportSize({ width: 1720, height: 900 })
  await expect(consultationList(page)).toHaveAttribute('data-consultation-list', 'beside')
  await expect(divider).toHaveAttribute('aria-valuenow', '572')
  expectNoPageErrors(state)
})

test('classic frame: the consultation list stays closed at the start even in a wide window (unchanged)', async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 900 })
  const state = await openPreview(page, 'skill-layout', { frame: 'classic', manual: '1' })
  await expect(page.getByText(MESSAGE)).toBeVisible()
  await expect(consultationList(page)).toHaveCount(0)
  await listToggle(page).click()
  // The classic pane (416 px) is under 680 px: the list goes over the conversation, as before.
  await expect(consultationList(page)).toHaveAttribute('data-consultation-list', 'over')
  expectNoPageErrors(state)
})

// The consultation list, its links and the record cards in both frames (UX stage 5 S8): the same ChatSidebar, the same
// 「この件の相談」 and the same cards, only placed differently. The rules themselves are chat-panel.spec.ts' and
// tasks-layout.spec.ts'; these catch a frame that drops what it hands on (the viewed record, the window port, a card).
const sidebar = (page: Page) => page.getByRole('complementary', { name: 'AIへの相談' })
const conversationRow = (page: Page, id: string) => sidebar(page).locator(`[data-conversation-id="${id}"]`)
const layoutCalls = (page: Page, name: string) => page.evaluate(n => (window as unknown as { __acbLayout: { calls: Array<{ name: string; args: unknown[] }> } }).__acbLayout.calls.filter(c => c.name === n).map(c => c.args), name)
const ESTIMATE = '見積の書き方を教えてください。'

for (const frame of FRAMES) {
  test.describe(`${frame} frame`, () => {
    test('the consultation list: a group folds, the search finds by topic, a pin moves the row, 別ウィンドウで開く moves it out', async ({ page }) => {
      const state = await openPreview(page, 'skill-layout', { frame, manual: '1', tasks: '1', links: '1' })
      await expect(page.getByText(MESSAGE)).toBeVisible()
      await listToggle(page).click()
      const list = sidebar(page)
      const done = list.getByRole('button', { name: /^終わったもの/ })
      await expect(conversationRow(page, 's_estimate')).toBeVisible()
      await done.click()
      await expect(done).toHaveAttribute('aria-expanded', 'false')
      await expect(conversationRow(page, 's_estimate')).toBeHidden()
      await done.click()

      // Found by the やること it is about, not by its own name.
      await list.getByRole('textbox', { name: '相談を検索' }).fill('提案書を仕上げる')
      await expect(list.locator('[data-conversation-id]')).toHaveCount(1)
      await expect(conversationRow(page, 'thanks-mail')).toBeVisible()
      await list.getByRole('button', { name: '検索をクリア' }).click()
      await expect(list.locator('[data-conversation-id]')).toHaveCount(2)

      await conversationRow(page, 's_estimate').getByRole('button', { name: 'ピン留め', exact: true }).click()
      await expect(list.getByRole('region', { name: 'ピン留め' }).locator('[data-conversation-id="s_estimate"]')).toBeVisible()
      expect(await layoutCalls(page, 'patchChatSession')).toEqual([['s_estimate', { pinned: true }]])

      await conversationRow(page, 's_estimate').getByRole('button', { name: '別ウィンドウで開く' }).click()
      await expect(conversationRow(page, 's_estimate')).toContainText('別ウィンドウで表示中')
      expect(await layoutCalls(page, 'openChatWindow')).toEqual([['s_estimate']])
      // The conversation on screen is not the one moved out.
      await expect(page.getByText(MESSAGE)).toBeVisible()
      expectNoPageErrors(state)
    })

    test('a record open in the middle: 「この件の相談」 and the link marks in the list, ［この件を相談する・続きから］ continues it', async ({ page }) => {
      const state = await openPreview(page, 'skill-layout', { frame, manual: '1', tasks: '1', links: '1' })
      await expect(page.getByText(MESSAGE)).toBeVisible()
      await listToggle(page).click()
      const list = sidebar(page)
      // Link marks: the main topic, and 「ほか 1 件」 for the 案件 linked as well.
      const thanks = conversationRow(page, 'thanks-mail')
      await expect(thanks.locator('[data-linked-record]')).toHaveAttribute('data-linked-record', 'task-aaaaaa1')
      await expect(thanks.locator('[data-more-links]')).toHaveText('ほか 1 件')
      await expect(list.getByRole('region', { name: 'この件の相談' })).toHaveCount(0)

      // Another consultation on screen, then the やること opened in the middle.
      await conversationRow(page, 's_estimate').getByRole('button', { name: /^見積の相談/ }).click()
      await expect(page.getByText(ESTIMATE)).toBeVisible()
      await place(page, /^やること/).click()
      await page.getByRole('region', { name: 'やることの一覧' }).locator('[data-work-row="task-aaaaaa1"]').click()
      const card = page.getByTestId('task-card')
      await expect(card.getByRole('heading', { name: 'A社 提案書を仕上げる' })).toBeVisible()
      if (!(await list.isVisible())) await listToggle(page).click()
      const about = list.getByRole('region', { name: 'この件の相談' })
      await expect(about.getByRole('heading')).toHaveText('この件の相談（1）')
      await expect(about.locator('[data-about-row="thanks-mail"]')).toBeVisible()
      await expect(thanks.locator('[data-badge="selected"]')).toHaveText('この件')
      const only = list.getByRole('switch', { name: 'いま見ているものの相談だけ' })
      await only.click()
      await expect(list.locator('[data-conversation-id]')).toHaveCount(1)
      await only.click()
      // Opening the record did not change the consultation; the card's button brings the linked one back.
      await expect(page.getByText(ESTIMATE)).toBeVisible()
      await card.getByRole('button', { name: 'この件を相談する・続きから' }).click()
      await expect(page.getByText(MESSAGE)).toBeVisible()
      await expect(card).toBeVisible()
      expectNoPageErrors(state)
    })

    test('「いま見ているものの相談だけ」 stays on when the list is folded and opened again and across a frame switch, while the same record is viewed (Codex review of stage 5)', async ({ page }) => {
      const state = await openPreview(page, 'skill-layout', { frame, manual: '1', tasks: '1', links: '1' })
      await expect(page.getByText(MESSAGE)).toBeVisible()
      await place(page, /^やること/).click()
      await page.getByRole('region', { name: 'やることの一覧' }).locator('[data-work-row="task-aaaaaa1"]').click()
      await expect(page.getByTestId('task-card').getByRole('heading', { name: 'A社 提案書を仕上げる' })).toBeVisible()
      const list = sidebar(page)
      if (!(await list.isVisible())) await listToggle(page).click()
      const only = list.getByRole('switch', { name: 'いま見ているものの相談だけ' })
      await only.click()
      await expect(only).toHaveAttribute('aria-checked', 'true')
      await expect(list.locator('[data-conversation-id]')).toHaveCount(1)
      // Folded and opened again.
      await list.getByRole('button', { name: 'AIへの相談の一覧を閉じる' }).click()
      await expect(list).toHaveCount(0)
      await listToggle(page).click()
      await expect(only).toHaveAttribute('aria-checked', 'true')
      await expect(list.locator('[data-conversation-id]')).toHaveCount(1)
      // The other frame, the same record still open in the middle.
      await switchFrame(page, frame)
      await inFrame(page, other(frame))
      if (!(await list.isVisible())) await listToggle(page).click()
      await expect(only).toHaveAttribute('aria-checked', 'true')
      await expect(list.locator('[data-conversation-id]')).toHaveCount(1)
      expectNoPageErrors(state)
    })

    for (const [width, height] of [[1280, 800], [900, 800], [900, 420]]) {
      test(`a row’s 「…」 menu is drawn whole inside the window, never cut by the list’s edge (${width}×${height})`, async ({ page }) => {
        await page.setViewportSize({ width, height })
        const state = await openPreview(page, 'skill-layout', { frame, manual: '1', tasks: '1', links: '1' })
        await expect(page.getByText(MESSAGE)).toBeVisible()
        await place(page, /^やること/).click()
        await page.getByRole('region', { name: 'やることの一覧' }).locator('[data-work-row="task-aaaaaa1"]').click()
        const list = sidebar(page)
        if (!(await list.isVisible())) await listToggle(page).click()
        await conversationRow(page, 's_estimate').getByRole('button', { name: 'つながりの操作' }).click()
        const menu = list.getByRole('menu')
        // The whole menu inside the window (a low one scrolls inside it).
        const box = await menu.evaluate(el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right } })
        expect(box.top).toBeGreaterThanOrEqual(0)
        expect(box.left).toBeGreaterThanOrEqual(0)
        expect(box.bottom).toBeLessThanOrEqual(height)
        expect(box.right).toBeLessThanOrEqual(width)
        const item = menu.getByRole('menuitem', { name: /いま見ているものにもつなぐ/ })
        await item.scrollIntoViewIfNeeded()
        await expect(item).toBeVisible()
        // Every corner of the item is on screen and is the item itself (nothing clips it or lies over it).
        const corners = await item.evaluate(el => {
          const r = el.getBoundingClientRect()
          const at = (x: number, y: number) => x >= 0 && y >= 0 && x <= window.innerWidth && y <= window.innerHeight && el.contains(document.elementFromPoint(x, y))
          return [at(r.left + 2, r.top + 2), at(r.right - 2, r.top + 2), at(r.left + 2, r.bottom - 2), at(r.right - 2, r.bottom - 2)]
        })
        expect(corners).toEqual([true, true, true, true])
        await expect(item).toContainText('いま見ているものにもつなぐ')
        await page.keyboard.press('Escape')
        await expect(list.getByRole('menu')).toHaveCount(0)
        expectNoPageErrors(state)
      })
    }

    test('a row’s 「…」 menu closes once its row is scrolled out of the list, never left floating or cut (2nd Codex review of stage 5)', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      const state = await openPreview(page, 'skill-layout', { frame, manual: '1', tasks: '1', links: '1' })
      await expect(page.getByText(MESSAGE)).toBeVisible()
      const list = sidebar(page)
      if (!(await list.isVisible())) await listToggle(page).click()
      const more = conversationRow(page, 's_estimate').getByRole('button', { name: 'つながりの操作' })
      await more.click()
      await expect(list.getByRole('menu')).toBeVisible()
      // The list scrolled so far the row's button is above its top edge (room made under the rows, as a long list has).
      const scrolled = await more.evaluate(el => {
        let box: HTMLElement | null = el.parentElement
        while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement
        if (!box) return false
        const pad = document.createElement('div')
        pad.style.height = '3000px'
        box.appendChild(pad)
        box.scrollTop = el.getBoundingClientRect().bottom - box.getBoundingClientRect().top + 40
        return el.getBoundingClientRect().bottom < box.getBoundingClientRect().top
      })
      expect(scrolled).toBe(true)
      await expect(list.getByRole('menu')).toHaveCount(0)
      expectNoPageErrors(state)
    })

    test('working through やること: a row shows its card with 「n / N」, ↓ shows the next, ☑ goes on to the next, 取り消す comes back', async ({ page }) => {
      const state = await openPreview(page, 'skill-layout', { frame, tasks: '1', work: '1', check: '1' })
      await place(page, /^やること/).click()
      const list = page.getByRole('region', { name: 'やることの一覧' })
      const tabs = page.getByRole('tablist', { name: '開いているもの' })
      await list.locator('[data-work-row="task-aaaaaa1"]').click()
      const bar = page.getByRole('group', { name: '一覧の何件目か' })
      await expect(bar).toContainText('1 / 3')
      await page.keyboard.press('ArrowDown')
      await expect(tabs.getByRole('tab', { name: /やること 2/ })).toHaveAttribute('aria-selected', 'true')
      await expect(bar).toContainText('2 / 3')
      await list.getByRole('button', { name: '「やること 2」を完了にする' }).click()
      await expect(tabs.getByRole('tab', { name: /やること 3/ })).toHaveAttribute('aria-selected', 'true')
      const notice = list.locator('[data-work-notice]')
      await expect(notice).toContainText('「やること 2」を片づけました。次の件です')
      await notice.getByRole('button', { name: '取り消す' }).click()
      await expect(tabs.getByRole('tab', { name: /やること 2/ })).toHaveAttribute('aria-selected', 'true')
      expect(await layoutCalls(page, 'undoTaskAction')).toEqual([['demo', 'task-row001', 2, 2]])
      expectNoPageErrors(state)
    })

    test('a record card: a 案件’s card shows its やること beside it and ↓ moves; a record found in 探す opens in the middle', async ({ page }) => {
      const PROJECT = 'acb-record:project-aaaaaa1'
      const state = await openPreview(page, 'skill-layout', { frame, tasks: '1', work: '1', seed: JSON.stringify({
        'editor:demo': JSON.stringify({ openFiles: [PROJECT], activeFilePath: PROJECT, leftTab: 'files', records: {
          'project-aaaaaa1': { title: '新人研修の見直し', type: 'project' },
        } }),
      }) })
      await page.getByTestId('record-card').locator('[data-work-row="task-row001"]').click()
      const side = page.getByRole('region', { name: '選んだやること' })
      await expect(side.getByTestId('task-card')).toContainText('やること 2')
      await expect(side.getByRole('group', { name: '一覧の何件目か' })).toContainText('2 / 3')
      await page.keyboard.press('ArrowDown')
      await expect(side.getByTestId('task-card')).toContainText('やること 3')

      await place(page, /^探す$/).click()
      await page.getByRole('textbox').filter({ visible: true }).first().fill('提案')
      await page.locator('[data-find-panel]').getByRole('button', { name: /A社 提案書を仕上げる/ }).click()
      await expect(page.getByTestId('task-card').getByRole('heading', { name: 'A社 提案書を仕上げる' })).toBeVisible()
      // The 案件's tab stays among the open tabs.
      await expect(page.getByRole('tablist', { name: '開いているもの' }).getByRole('tab', { name: /新人研修の見直し/ })).toBeVisible()
      expectNoPageErrors(state)
    })
  })
}
