// Narrow columns in both frames (staging check of v0.2.0, 2026-11-29): the destination frame's 受け箱 / 連絡 list
// column, the やること card in a narrow middle and the list's ［表で見る］. Each check is a thing the member saw broken —
// a control cut off at its column's edge, a title or a row's text one character per line, a sideways scrollbar in the
// middle, a button label broken over two lines — at the window widths where it happened.
// Main screen: tests/skill-layout-ui.html?frame=classic|destinations.
import { test, expect, type Locator, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const FRAMES = ['classic', 'destinations'] as const
const WIDTHS = [1000, 1200, 1400, 1700] as const
const place = (page: Page, name: RegExp) => page.getByRole('button', { name }).first()

/** The pressable parts of `inner` that stick out of `outer` (each named by its text), measured in the page. */
async function sticksOut(outer: Locator, inner = 'button, select, a') {
  return outer.evaluate((box, selector) => {
    const o = box.getBoundingClientRect()
    return [...box.querySelectorAll<HTMLElement>(selector)]
      .filter(el => el.getBoundingClientRect().width > 0)
      .filter(el => { const r = el.getBoundingClientRect(); return r.left < o.left - 1 || r.right > o.right + 1 })
      .map(el => (el.textContent ?? el.getAttribute('aria-label') ?? '').trim())
  }, inner)
}

/** Lines the words of an element take: the distinct line tops of its text (an icon beside them does not count). */
const lines = (el: Locator) => el.evaluate(node => {
  const tops: number[] = []
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const range = document.createRange()
    range.selectNodeContents(text)
    for (const r of range.getClientRects()) if (r.width > 0 && !tops.some(t => Math.abs(t - r.top) < 4)) tops.push(r.top)
  }
  return tops.length
})

/** Every inbox row: its controls inside the row and the column, and its words given room (not one character a line). */
async function expectRowsFit(column: Locator) {
  const rows = column.locator('[data-inbox-row]')
  await expect(rows.first()).toBeVisible()
  for (const row of await rows.all()) {
    expect.soft(await sticksOut(row), 'a control of an inbox row is cut off').toEqual([])
    const words = row.locator('[data-work-row]')
    expect.soft((await words.boundingBox())!.width, 'an inbox row’s words are squeezed').toBeGreaterThanOrEqual(150)
  }
  // The kind chips' own line may scroll (checked below); everything else stays inside the column.
  expect.soft(await sticksOut(column, ':is(button, select, a):not([data-inbox-kinds] *)'), 'a control of the inbox is cut off at its column').toEqual([])
}

test.describe('destination frame: the 受け箱 / 連絡 list column', () => {
  for (const width of WIDTHS) {
    test(`${width} px: wide enough by default, rows and kind chips inside the column`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const state = await openPreview(page, 'skill-layout', { frame: 'destinations', inbox: '1' })
      await place(page, /^受け箱/).click()
      const column = page.locator('[data-inbox-place="inbox"]')
      await expect(column).toBeVisible()
      await expectRowsFit(column)
      // The kind chips stay on their one line: each inside it, or the line scrolls on its own (never the column).
      const kinds = column.locator('[data-inbox-kinds]')
      const kindsScroll = await kinds.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === 'auto')
      if (!kindsScroll) expect.soft(await sticksOut(kinds), 'a kind chip is cut off').toEqual([])
      // From 1200 px the window has room for the inbox's own width beside a middle of its minimum.
      const columnWidth = (await column.boundingBox())!.width
      if (width >= 1200) expect.soft(columnWidth).toBeGreaterThanOrEqual(380)
      await page.screenshot({ path: `test-results/narrow-inbox-${width}.png` })

      await place(page, /^連絡$/).click()
      const contact = page.locator('[data-inbox-place="contact"]')
      await expect(contact).toBeVisible()
      if (width >= 1200) expect.soft((await contact.boundingBox())!.width).toBeGreaterThanOrEqual(380)
      // Another place keeps the list size the member had (260 px at first).
      await place(page, /^ファイル$/).click()
      const separator = page.getByRole('separator', { name: '一覧と中身の境目' })
      await expect(separator).toHaveAttribute('aria-valuenow', width === 1000 ? /^\d+$/ : '260')
      expectNoPageErrors(state)
    })
  }
})

test('classic frame: the inbox rows in the bottom panel are unchanged (one line of buttons beside the words)', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 })
  const state = await openPreview(page, 'skill-layout', { frame: 'classic', inbox: '1' })
  await page.locator('[data-inbox-button]').click()
  const row = page.locator('[data-inbox-row="record:approval-0000aa"]')
  await expect(row).toBeVisible()
  expect.soft(await sticksOut(row)).toEqual([])
  // Wide panel: the row's buttons sit beside its words, on the same line (the look the classic frame always had).
  const words = (await row.locator('[data-work-row]').boundingBox())!
  const button = (await row.getByRole('button', { name: '承認する…' }).boundingBox())!
  expect.soft(button.x).toBeGreaterThan(words.x + words.width - 1)
  expect.soft(button.y).toBeLessThan(words.y + words.height)
  expectNoPageErrors(state)
})

// Owner report 2026-12-10: in a row the AI stopped on, the buttons, 「あなただけ」 and the reason left its title one character.
test('the list\'s one-line row with buttons: the title is read whole, the buttons stay inside', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 900 })
  const state = await openPreview(page, 'tasks-list', { manual: '1', newInbox: '1' })
  const row = page.getByTestId('task-row').filter({ hasText: 'B社 お問い合わせへの返事の下書き' })
  await expect(row.getByRole('button', { name: 'もう一度' })).toBeVisible()
  expect(await sticksOut(row)).toEqual([])
  const title = await row.locator('[data-row-title]').evaluate(el => ({ shown: el.clientWidth, whole: el.scrollWidth }))
  expect(title.shown).toBeGreaterThanOrEqual(Math.min(title.whole, 160))
  await page.screenshot({ path: 'test-results/narrow-task-rows.png' })
  expectNoPageErrors(state)
})

for (const frame of FRAMES) {
  test.describe(`${frame} frame: the やること card in a narrow middle`, () => {
    for (const width of WIDTHS) {
      test(`${width} px: the title keeps its words, the buttons wrap inside the card, no sideways scroll`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 })
        const state = await openPreview(page, 'skill-layout', { frame, manual: '1', tasks: '1', links: '1', check: '1' })
        await place(page, /^やること/).click()
        const listPanel = page.getByRole('region', { name: 'やることの一覧' })
        // ［表で見る］ on one line.
        const table = listPanel.getByRole('button', { name: '表で見る' })
        expect.soft(await lines(table)).toBe(1)
        await listPanel.locator('[data-work-row="task-aaaaaa1"]').click()
        const card = page.getByTestId('task-card')
        const title = card.getByRole('heading', { name: 'A社 提案書を仕上げる' })
        await expect(title).toBeVisible()
        // 「A社 提案書を仕上げる」 is 11 characters: at most two lines, never one character a line.
        expect.soft(await lines(title)).toBeLessThanOrEqual(2)
        expect.soft(await sticksOut(card), 'a control of the card is cut off').toEqual([])
        const consult = card.getByRole('button', { name: 'この件を相談する・続きから' })
        expect.soft(await lines(consult)).toBe(1)
        // Nothing of the header lies over the title.
        const t = (await title.boundingBox())!
        for (const b of await card.locator('header button').all()) {
          const r = (await b.boundingBox())!
          const overlaps = r.x < t.x + t.width && r.x + r.width > t.x && r.y < t.y + t.height && r.y + r.height > t.y
          if (overlaps) expect.soft(await b.evaluate(el => !!el.closest('h1')), `「${await b.textContent()}」 lies over the title`).toBe(true)
        }
        const scroller = page.getByTestId('record-tab')
        expect.soft(await scroller.evaluate(el => el.scrollWidth - el.clientWidth), 'the middle scrolls sideways').toBeLessThanOrEqual(0)
        expect.soft((await scroller.boundingBox())!.width).toBeGreaterThanOrEqual(355)
        await page.screenshot({ path: `test-results/narrow-task-${frame}-${width}.png` })
        expectNoPageErrors(state)
      })
    }
  })
}
