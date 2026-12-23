// 「次に確かめるもの」 (tests/next-to-confirm-ui.tsx): after 「どの案件の会議ですか？」 is answered, the card of what was prepared for
// the meeting and waits for the member's press is right there — from the row of やること, from 受け箱's, from the chooser, and on the
// meeting's card (where a notice leads). Guards: a double press on ［はい］ never sends; nothing prepared, sent already or
// about something else opens and says nothing; one ready later comes in without moving what is read; a member who went
// elsewhere, and a link that failed, open nothing; the card shows nothing before the question is answered.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const section = (page: Page) => page.getByRole('region', { name: '次に確かめるもの' })
const row = (page: Page) => page.getByTestId('task-row').filter({ hasText: 'E社 打ち合わせ' })
const log = (page: Page) => page.locator('#log')
const LINKED = 'link meeting-00cc31=deal-e00001'
const shoot = async (page: Page, name: string) => { if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}.png` }) }
/** Long enough for an answer that must not come to have come. */
const settle = (page: Page) => page.waitForTimeout(400)

test('［はい］ on the row: the meeting opens with the prepared mail in view, its one card', async ({ page }) => {
  const state = await openPreview(page, 'next-to-confirm')
  await expect(page.getByTestId('middle')).toBeEmpty()
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
  await expect(section(page).getByRole('heading', { name: '次に確かめるもの' })).toBeInViewport()
  await expect(page.getByText('E社 田村様')).toHaveCount(1)
  await expect(log(page)).toHaveText(LINKED)
  await shoot(page, 'row')
  expectNoPageErrors(state)
})

test('on a small window the whole card is brought into view, not only its first line; the member\'s own scrolling is left alone after', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 420 })
  await openPreview(page, 'next-to-confirm')
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  await expect(section(page).getByRole('button', { name: '捨てる' })).toBeInViewport({ ratio: 1 })
  const middle = page.getByTestId('middle')
  await middle.hover()
  await page.mouse.wheel(0, -2000)
  await settle(page)
  expect(await middle.evaluate(e => e.scrollTop)).toBe(0)
})

test('［はい］ on the meeting\'s row of 受け箱 and the title bar: the same', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { inbox: '1' })
  await page.getByTestId('inbox-row').getByRole('button', { name: 'はい', exact: true }).dblclick()
  await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
  await settle(page)
  await expect(log(page)).not.toContainText('SEND')
})

test('chosen in ［ちがう／選ぶ］: the same card comes next', async ({ page }) => {
  await openPreview(page, 'next-to-confirm')
  await row(page).getByRole('button', { name: 'ちがう／選ぶ' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /E社 研修導入/ }).click()
  await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
  await expect(log(page)).toHaveText(LINKED)
})

test('the meeting\'s card (a notice\'s way in): nothing before the answer, the prepared mail right under it after', async ({ page }) => {
  const state = await openPreview(page, 'next-to-confirm', { open: '1' })
  const field = page.getByTestId('middle').getByRole('group', { name: '『E社 研修導入』の会議ですか？' })
  await expect(field).toBeVisible()
  await settle(page)
  await expect(section(page)).toHaveCount(0)
  await field.getByRole('button', { name: 'はい' }).click()
  await page.getByRole('button', { name: 'つなぐ', exact: true }).click()
  await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
  await expect(log(page)).toHaveText(LINKED)
  expectNoPageErrors(state)
})

test('on the meeting\'s card, found only a moment after the answer: still brought into view', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 300 })
  await openPreview(page, 'next-to-confirm', { open: '1', slowcard: '1' })
  await page.getByTestId('middle').getByRole('button', { name: 'はい' }).click()
  await page.getByRole('button', { name: 'つなぐ', exact: true }).click()
  await expect(section(page).getByRole('button', { name: '捨てる' })).toBeInViewport({ ratio: 1 })
})

test('a double press on ［はい］ or ［つなぐ］ never sends, wherever the prepared mail\'s button comes up', async ({ page }) => {
  for (const open of ['', '1']) {
    await openPreview(page, 'next-to-confirm', open ? { open } : {})
    if (open) {
      await page.getByTestId('middle').getByRole('button', { name: 'はい' }).click()
      await page.getByRole('button', { name: 'つなぐ', exact: true }).dblclick()
    } else await row(page).getByRole('button', { name: 'はい', exact: true }).dblclick()
    await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
    // The worst place: the second press of the pair lands on the send button itself, and every other button of the card.
    for (const button of await section(page).getByRole('button').all()) {
      const words = await button.innerText()
      if (!/送/.test(words)) continue
      const at = (await button.boundingBox())!
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
      await page.mouse.down({ clickCount: 2 })
      await page.mouse.up({ clickCount: 2 })
    }
    await settle(page)
    await expect(log(page)).toHaveText(LINKED)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
})

test('a press that follows ［はい］ at once does not send; the same button sends once the mail has been on screen', async ({ page }) => {
  await openPreview(page, 'next-to-confirm')
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  const send = section(page).locator('[data-mail-send]')
  // The mouse itself: Playwright's `click` would wait until the button counts.
  await expect(send).toBeVisible()
  const at = (await send.boundingBox())!
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
  await settle(page)
  await expect(log(page)).toHaveText(LINKED)
  await page.waitForTimeout(1200)
  await send.click()
  await expect(log(page)).toHaveText(`${LINKED}\nSEND`)
  await expect(section(page)).toContainText('送りました')
})

test('nothing prepared, sent already, or about something else: nothing opens and nothing is said to be on its way', async ({ page }) => {
  for (const prepared of ['no', 'sent', 'unlinked']) {
    await openPreview(page, 'next-to-confirm', { prepared })
    await row(page).getByRole('button', { name: 'はい', exact: true }).click()
    await expect(log(page)).toHaveText(LINKED)
    await settle(page)
    await expect(page.getByTestId('middle')).toBeEmpty()
    // The same on the meeting's card.
    await openPreview(page, 'next-to-confirm', { prepared, open: '1' })
    await page.getByTestId('middle').getByRole('button', { name: 'はい' }).click()
    await page.getByRole('button', { name: 'つなぐ', exact: true }).click()
    await expect(log(page)).toHaveText(LINKED)
    await settle(page)
    await expect(section(page)).toHaveCount(0)
  }
})

test('sent on another PC meanwhile: あなた待ち is read again, so nothing opens', async ({ page }) => {
  await openPreview(page, 'next-to-confirm')
  await expect(row(page)).toBeVisible()
  await page.evaluate(() => { (window as unknown as { __next: { sentElsewhere: () => void } }).__next.sentElsewhere() })
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  await expect(log(page)).toHaveText(LINKED)
  await settle(page)
  await expect(page.getByTestId('middle')).toBeEmpty()
})

test('ready while the member is on the card: it comes in below, and what they read does not move', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 300 })
  await openPreview(page, 'next-to-confirm', { prepared: 'no', open: '1' })
  await page.getByTestId('middle').getByRole('button', { name: 'はい' }).click()
  await page.getByRole('button', { name: 'つなぐ', exact: true }).click()
  await expect(log(page)).toHaveText(LINKED)
  await settle(page)
  const middle = page.getByTestId('middle')
  const summary = middle.getByText('研修は2月から3回に分けて行う方向で合意。')
  await middle.evaluate(e => { e.scrollTop = 40 })
  const before = { top: await middle.evaluate(e => e.scrollTop), y: (await summary.boundingBox())!.y }
  await page.evaluate(() => { (window as unknown as { __next: { ready: () => void } }).__next.ready() })
  await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
  await settle(page)
  expect({ top: await middle.evaluate(e => e.scrollTop), y: (await summary.boundingBox())!.y }).toEqual(before)
})

test('a member who opened something else meanwhile, and a link that failed: nothing takes the middle', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { slow: '1' })
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  await expect(log(page)).toHaveText(LINKED)
  await page.getByRole('button', { name: '別のものを開く' }).click()
  await page.waitForTimeout(900)
  await expect(page.getByTestId('middle')).toHaveText('別のもの')
  await openPreview(page, 'next-to-confirm', { link: 'fail' })
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  await expect(page.getByText('つなげませんでした。もう一度お試しください。')).toBeVisible()
  await settle(page)
  await expect(page.getByTestId('middle')).toBeEmpty()
})
