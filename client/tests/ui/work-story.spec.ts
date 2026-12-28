// 「仕事の説明」 on one page (features/work-story): the picture leads to what was said, and what is not settled stands with it.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const picture = (page: Page) => page.getByRole('img', { name: 'の流れの図' }).last()
/** What the canvas shows, as one string. */
const look = (page: Page, n = 0) => page.locator('canvas').nth(n).evaluate((c: HTMLCanvasElement) => c.toDataURL())
const drawn = async (page: Page) => { await expect(page.getByText('図を描いています…')).toHaveCount(0); await expect(page.locator('canvas').last()).toBeVisible() }
/** Presses where the box with this number is, found by pointing over the picture. */
async function pressBox(page: Page, at: string) {
  const box = (await picture(page).boundingBox())!
  for (let y = 20; y < box.height; y += 20) for (let x = box.width * 0.4; x < box.width * 0.75; x += 60) {
    await page.mouse.move(box.x + x, box.y + y)
    if (await picture(page).evaluate(c => c.style.cursor) !== 'pointer') continue
    await page.mouse.click(box.x + x, box.y + y)
    // The explanation takes the focus on the next frame.
    const led = await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(document.activeElement?.getAttribute('data-story-step'))))))
    if (led === at) return
  }
  throw new Error(`no box ${at} in the picture`)
}

test('pressing a box of the picture leads to its explanation, with what is not settled there', async ({ page }) => {
  const errors = await openPreview(page, 'work-story', { at: 'done' })
  await drawn(page)
  await expect(page.getByRole('status')).toHaveText('8つの手順を、全部聞きました。分からないことが2つあります')
  await pressBox(page, 's4')
  const step = page.locator('[data-story-step="s4"]')
  await expect(step).toBeInViewport()
  await expect(step.locator('[data-story-open]')).toContainText('食い違い')
  const before = await look(page)
  await page.getByRole('button', { name: '2を図で見る' }).click()
  await expect.poll(() => look(page), { message: 'a number points at its box' }).not.toBe(before)
  expectNoPageErrors(errors)
})

test('before and now stand side by side and move as one, by wheel, by hand and by key', async ({ page }) => {
  await openPreview(page, 'work-story', { at: 'compared' })
  await drawn(page)
  const [left, right] = [await page.locator('canvas').nth(0).boundingBox(), await page.locator('canvas').nth(1).boundingBox()]
  expect(left!.x + left!.width).toBeLessThan(right!.x)
  expect(Math.abs(left!.y - right!.y)).toBeLessThan(2)
  let seen = [await look(page, 0), await look(page, 1)]
  const moved = async (how: string) => {
    await expect.poll(async () => (await look(page, 0)) !== seen[0] && (await look(page, 1)) !== seen[1], { message: how }).toBe(true)
    seen = [await look(page, 0), await look(page, 1)]
  }
  await page.mouse.move(left!.x + 100, left!.y + 100)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -120)
  await page.keyboard.up('Control')
  await moved('zoomed over the picture before')
  await page.mouse.move(right!.x + 200, right!.y + 150)
  await page.mouse.down()
  await page.mouse.move(right!.x + 160, right!.y + 110, { steps: 4 })
  await page.mouse.up()
  await moved('dragged in the picture now')
  await page.locator('canvas').first().focus()
  await page.keyboard.press('+')
  await moved('by key')
})

test('a proposal shows what changed first; the rest is one press away', async ({ page }) => {
  await openPreview(page, 'work-story', { at: 'compared' })
  await expect(page.getByRole('status')).toHaveText('前の説明から、4か所が変わりました')
  await expect(page.locator('ol > li')).toHaveCount(4)
  await page.getByRole('button', { name: '変わっていない' }).click()
  await expect(page.locator('[data-story-step="s5"]')).toBeVisible()
})

test('a proposal nobody agreed to is not told as if it were so already, and a reader that hears the page is told what was before', async ({ page }) => {
  await openPreview(page, 'work-story', { at: 'proposed' })
  await expect(page.getByRole('status')).toHaveText('今の仕事と、4か所が違います')
  await expect(page.locator('figcaption')).toHaveText(['今の仕事', '提案'])
  await expect(page.getByRole('heading')).toHaveCount(0)
  await expect(page.locator('[data-story-step="s2"]')).toContainText('今の仕事では：メールを見ながら')
  await expect(page.locator('[data-story-step="s2"]')).toContainText('増えた：メールが届いたら')
})

test('a group with another name is one line and one change, however many boxes it holds', async ({ page }) => {
  await openPreview(page, 'work-story', { at: 'renamed' })
  await expect(page.getByRole('status')).toHaveText('前の説明から、1か所が変わりました')
  await expect(page.locator('ol > li')).toHaveText(['会って決める3つの手順変わった前は「面接」'])
  await page.locator('[data-story-group="g"]').click()
  await expect(page.locator('[data-story-step]')).toHaveCount(3)
  await expect(page.locator('[data-story-step]').getByText('変わった')).toHaveCount(0)
})

test('a large work starts with its groups closed; one opens in the picture and in the list together', async ({ page }) => {
  const errors = await openPreview(page, 'work-story', { at: 'big' })
  await drawn(page)
  await expect(page.locator('[data-story-group]')).toHaveCount(30)
  await expect(page.locator('[data-story-step]')).toHaveCount(0)
  const closed = await look(page)
  await page.locator('[data-story-group="g2"]').click()
  await expect(page.locator('[data-story-step]')).toHaveCount(10)
  await expect.poll(() => look(page)).not.toBe(closed)
  await page.locator('[data-story-group="g2"]').click()
  await expect(page.locator('[data-story-step]')).toHaveCount(0)
  // The first closed group of the picture is the first one there is to press.
  const box = (await picture(page).boundingBox())!
  for (let y = 10; y < 200 && await page.locator('[data-story-step]').count() === 0; y += 12) await page.mouse.click(box.x + box.width * 0.2, box.y + y)
  await expect(page.locator('[data-story-group="g1"]')).toHaveAttribute('aria-expanded', 'true')
  expectNoPageErrors(errors)
})
