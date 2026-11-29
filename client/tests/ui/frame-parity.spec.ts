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

test('the new frame has no bottom panel: the title bar’s 受け箱 lays the inbox over the middle; opening a tab or choosing a destination puts it away', async ({ page }) => {
  const state = await openPreview(page, 'skill-layout', { frame: 'destinations', tasks: '1', inbox: '1' })
  await place(page, /^ファイル$/).click()
  await page.getByRole('button', { name: /^受け箱/ }).first().click()
  const inbox = page.getByRole('region', { name: '受け箱' })
  await expect(inbox).toBeVisible()
  await expect(page.getByRole('separator', { name: /下のパネル/ })).toHaveCount(0)
  // The list column stays beside it; the inbox covers the middle only.
  await expect(page.getByRole('button', { name: 'README.md' })).toBeVisible()
  await page.screenshot({ path: 'test-results/frame-destinations-inbox.png' })
  await page.getByRole('button', { name: '受け箱を閉じる (⌘J)' }).click()
  await expect(inbox).toHaveCount(0)

  // Opening the file already shown puts the inbox away too (the middle shows what was asked for).
  await page.getByRole('button', { name: 'README.md' }).dblclick()
  await expect(tab(page, `${ROOT}/README.md`)).toBeVisible()
  await page.getByRole('button', { name: /^受け箱/ }).first().click()
  await expect(inbox).toBeVisible()
  await page.getByRole('button', { name: 'README.md' }).click()
  await expect(inbox).toHaveCount(0)

  await page.getByRole('button', { name: /^受け箱/ }).first().click()
  await expect(inbox).toBeVisible()
  await place(page, /^やること/).click()
  await expect(inbox).toHaveCount(0)
  await page.screenshot({ path: 'test-results/frame-destinations.png' })
  expectNoPageErrors(state)
})
