// 「次に確かめるもの」 (tests/next-to-confirm-ui.tsx): after 「どの案件の会議ですか？」 is answered, the card of what was prepared for
// the meeting and waits for the member's press is right there — from the row of やること, from 受け箱's, from the chooser, and on the
// meeting's card (where a notice leads). Guards: a double press on ［はい］ never sends; nothing prepared, sent already or
// about something else opens and says nothing; one ready later comes in without moving what is read; a member who went
// elsewhere, and a link that failed, open nothing; the card shows nothing before the question is answered.
// ［はい］ on a row stands only where nothing can be sent together (`others`: another 案件 is near too); else the row leads to the card.
// With one likely 案件 the meeting's card has both in one press, ［つないで、お礼を送る］: linked first, sent once, exactly what is
// shown; what did not go, or may not have, stays there. (`others`: another 案件 is near too, today's form.)
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const section = (page: Page) => page.getByRole('region', { name: '次に確かめるもの' })
/** The list beside the middle, with the question under the meeting's row. */
const row = (page: Page) => page.getByRole('complementary').first()
const log = (page: Page) => page.locator('#log')
const LINKED = 'link meeting-00cc31=deal-e00001'
const shoot = async (page: Page, name: string) => { if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/${name}.png` }) }
/** Long enough for an answer that must not come to have come. */
const settle = (page: Page) => page.waitForTimeout(400)

test('［はい］ on the row: the meeting opens with the prepared mail in view, its one card', async ({ page }) => {
  const state = await openPreview(page, 'next-to-confirm', { others: '1' })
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
  await openPreview(page, 'next-to-confirm', { others: '1' })
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  await expect(section(page).getByRole('button', { name: '捨てる' })).toBeInViewport({ ratio: 1 })
  const middle = page.getByTestId('middle')
  await middle.hover()
  await page.mouse.wheel(0, -2000)
  await settle(page)
  expect(await middle.evaluate(e => e.scrollTop)).toBe(0)
})

test('［はい］ under the meeting\'s row of 受け箱: the same', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { inbox: '1', others: '1' })
  await page.getByTestId('inbox-row').getByRole('button', { name: 'はい', exact: true }).dblclick()
  await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
  await settle(page)
  await expect(log(page)).not.toContainText('SEND')
})

test('chosen in ［ちがう／選ぶ］: the same card comes next', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { others: '1' })
  await row(page).getByRole('button', { name: 'ちがう／選ぶ' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /E社 研修導入/ }).click()
  await page.getByRole('button', { name: 'つなぐ', exact: true }).click()
  await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
  await expect(log(page)).toHaveText(LINKED)
})

test('the meeting\'s card (a notice\'s way in): nothing before the answer, the prepared mail right under it after', async ({ page }) => {
  const state = await openPreview(page, 'next-to-confirm', { open: '1', others: '1' })
  const field = page.getByTestId('middle').getByRole('group', { name: '『E社 研修導入』の会議ですか？' })
  await expect(field).toBeVisible()
  await settle(page)
  await expect(section(page)).toHaveCount(0)
  await field.getByRole('button', { name: 'はい' }).click()
  await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
  await expect(log(page)).toHaveText(LINKED)
  expectNoPageErrors(state)
})

test('on the meeting\'s card, found only a moment after the answer: still brought into view', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 420 })
  await openPreview(page, 'next-to-confirm', { open: '1', others: '1', slowcard: '1' })
  await page.getByTestId('middle').getByRole('button', { name: 'はい' }).click()
  await expect(section(page).getByRole('button', { name: '捨てる' })).toBeInViewport({ ratio: 1 })
})

test('a double press on ［はい］ never sends, wherever the prepared mail\'s button comes up', async ({ page }) => {
  for (const open of ['', '1']) {
    await openPreview(page, 'next-to-confirm', open ? { open, others: '1' } : { others: '1' })
    if (open) {
      await page.getByTestId('middle').getByRole('button', { name: 'はい' }).dblclick()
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
  await openPreview(page, 'next-to-confirm', { others: '1' })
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
    await openPreview(page, 'next-to-confirm', { prepared, open: '1', others: '1' })
    await page.getByTestId('middle').getByRole('button', { name: 'はい' }).click()
    await expect(log(page)).toHaveText(LINKED)
    await settle(page)
    await expect(section(page)).toHaveCount(0)
  }
})

test('sent on another PC meanwhile: あなた待ち is read again, so nothing opens', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { others: '1' })
  await expect(row(page)).toBeVisible()
  await page.evaluate(() => { (window as unknown as { __next: { sentElsewhere: () => void } }).__next.sentElsewhere() })
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  await expect(log(page)).toHaveText(LINKED)
  await settle(page)
  await expect(page.getByTestId('middle')).toBeEmpty()
})

test('ready while the member is on the card: it comes in below, and what they read does not move', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 300 })
  await openPreview(page, 'next-to-confirm', { prepared: 'no', open: '1', others: '1' })
  await page.getByTestId('middle').getByRole('button', { name: 'はい' }).click()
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
  await openPreview(page, 'next-to-confirm', { slow: '1', others: '1' })
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  await expect(log(page)).toHaveText(LINKED)
  await page.getByRole('button', { name: '別のものを開く' }).click()
  await page.waitForTimeout(900)
  await expect(page.getByTestId('middle')).toHaveText('別のもの')
  await openPreview(page, 'next-to-confirm', { link: 'fail', others: '1' })
  await row(page).getByRole('button', { name: 'はい', exact: true }).click()
  await expect(page.getByText('つなげませんでした。もう一度お試しください。')).toBeVisible()
  await settle(page)
  await expect(page.getByTestId('middle')).toBeEmpty()
})

const middle = (page: Page) => page.getByTestId('middle')
const both = (page: Page) => middle(page).getByRole('button', { name: 'つないで、お礼を送る' })
/** The one press, by the mouse itself, once the mail has been in sight long enough to count. */
const pressBoth = async (page: Page, clickCount = 1) => {
  await both(page).scrollIntoViewIfNeeded()
  await page.waitForTimeout(1200)
  await both(page).click({ clickCount })
}

test('one likely 案件 and a thanks ready: 案件, who sees it, whom it goes to and the whole mail are shown, and one press links, then sends', async ({ page }) => {
  const state = await openPreview(page, 'next-to-confirm', { open: '1' })
  await expect(both(page)).toBeVisible()
  await expect(middle(page).getByRole('group', { name: '『E社 研修導入』の会議ですか？' })).toContainText('営業部のみんなに見えます')
  await expect(middle(page)).toContainText('tamura@e-sha.example')
  await expect(middle(page)).toContainText('お見積りを、今週中にお送りします')
  await expect(middle(page).getByRole('button', { name: '違う案件' })).toBeVisible()
  await expect(middle(page).getByRole('button', { name: 'はい', exact: true })).toHaveCount(0)
  await expect(middle(page).locator('[data-mail-send]')).toHaveCount(1)
  await shoot(page, 'both')
  await expect(middle(page)).toContainText('送ったメールは取り消せません')
  await pressBoth(page, 2)
  await expect(middle(page)).toContainText('お礼を送りました。')
  await expect(middle(page)).toContainText('「E社 研修導入」につなぎました')
  await settle(page)
  await expect(log(page)).toHaveText(`${LINKED}\nSEND`)
  await expect(middle(page).locator('[data-mail-send]')).toHaveCount(0)
  await expect(section(page)).toHaveCount(0)
  await shoot(page, 'both-sent')
  expectNoPageErrors(state)
})

test('a file goes with the thanks: the press waits until its pages are there or cannot be shown', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1', file: '1' })
  await expect(middle(page)).toContainText('研修のご案内.pdf')
  await expect(both(page)).toHaveAttribute('disabled', '')
  await page.evaluate(() => (window as unknown as { givePages: () => void }).givePages())
  await expect(both(page)).not.toHaveAttribute('disabled')
  await pressBoth(page)
  await expect(middle(page)).toContainText('お礼を送りました。')
})

test('a press before the mail could be read does nothing but say so', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1' })
  await expect(both(page)).toBeVisible()
  const at = (await both(page).boundingBox())!
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
  await settle(page)
  await expect(log(page)).toBeEmpty()
})

test('linked but the mail did not go: said, and one more press sends it', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1', send: 'fail' })
  await pressBoth(page)
  await expect(middle(page)).toContainText('Google が混み合っていて、送れませんでした。')
  await expect(middle(page)).toContainText('「E社 研修導入」につなぎました')
  await shoot(page, 'both-failed')
  const again = section(page).locator('[data-mail-send]')
  await again.scrollIntoViewIfNeeded()
  await page.waitForTimeout(1200)
  await again.click()
  await expect(section(page)).toContainText('送りました')
  await expect(middle(page)).not.toContainText('送れませんでした')
  await expect(log(page)).toHaveText(`${LINKED}\nSEND\nSEND`)
})

test('nobody knows whether it arrived: said, never sent again by itself, and still there when the card is opened again', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1', send: 'unknown' })
  await pressBoth(page)
  await expect(section(page)).toContainText('届いたか')
  await expect(middle(page)).not.toContainText('お礼を送りました')
  await expect(section(page).locator('[data-mail-send]')).toHaveCount(0)
  await expect(log(page)).toHaveText(`${LINKED}\nSEND`)
  await openPreview(page, 'next-to-confirm', { open: '1', linked: '1', prepared: 'unknown' })
  await expect(section(page)).toContainText('届いたか')
  await shoot(page, 'both-unknown')
})

test('the answer lost on the way: the mail is read again: sent is said so; else neither sent nor unsent is claimed, and nothing goes by itself', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1', send: 'lost' })
  await pressBoth(page)
  await expect(middle(page)).toContainText('お礼を送りました。')
  await expect(middle(page).locator('[data-mail-send]')).toHaveCount(0)
  await openPreview(page, 'next-to-confirm', { open: '1', send: 'lostunsent' })
  await pressBoth(page)
  await expect(middle(page)).toContainText('お礼が送れたか確かめられませんでした')
  await expect(section(page).locator('[data-mail-send]')).toHaveCount(1)
  await settle(page)
  await expect(log(page)).toHaveText(`${LINKED}\nSEND`)
})

test('while it goes, no second button for the same mail stands under it', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1', send: 'slow' })
  await pressBoth(page)
  await expect(middle(page).locator('[data-mail-send]')).toHaveCount(1)
  await expect(middle(page).locator('[data-mail-send]')).toBeDisabled()
  await expect(middle(page).getByRole('button', { name: '違う案件' })).toBeDisabled()
  await expect(middle(page)).toContainText('お礼を送りました。')
})

test('not linked: nothing is sent; linked to this 案件 on another PC: it goes; linked to another 案件: it does not', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1', link: 'fail' })
  await pressBoth(page)
  await expect(middle(page)).toContainText('つなげませんでした。もう一度お試しください。お礼は送っていません。')
  await expect(log(page)).toHaveText(LINKED)
  await expect(both(page)).toBeEnabled()

  await openPreview(page, 'next-to-confirm', { open: '1', link: 'taken' })
  await pressBoth(page)
  await expect(middle(page)).toContainText('お礼を送りました。')
  await expect(log(page)).toHaveText(`${LINKED}\nSEND`)

  await openPreview(page, 'next-to-confirm', { open: '1', link: 'elsewhere' })
  await pressBoth(page)
  await expect(middle(page)).toContainText('先に別のところへつながれていました。お礼は送っていません。')
  await expect(middle(page).getByRole('button', { name: 'F社 新人研修' })).toBeVisible()
  await expect(log(page)).toHaveText(LINKED)
})

test('rewritten meanwhile: the new text is shown before any press; one pressed unseen is not sent', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1' })
  await expect(middle(page)).toContainText('今週中にお送りします')
  await page.evaluate(() => { (window as unknown as { __next: { rewrite: (told: boolean) => void } }).__next.rewrite(true) })
  await expect(middle(page)).toContainText('来週の月曜にお送りします')
  await openPreview(page, 'next-to-confirm', { open: '1' })
  await expect(both(page)).toBeVisible()
  await page.evaluate(() => { (window as unknown as { __next: { rewrite: (told: boolean) => void } }).__next.rewrite(false) })
  await pressBoth(page)
  await expect(middle(page)).toContainText('下書きが変わったので、送っていません。')
  await expect(section(page)).toContainText('来週の月曜にお送りします')
  await expect(log(page)).toHaveText(`${LINKED}\nSEND of another text`)
})

test('another 案件 near too, a place still to fill, or nothing prepared: today\'s question, no press for both', async ({ page }) => {
  const asked: Array<Record<string, string>> = [{ others: '1' }, { marks: '1' }, { prepared: 'no' }, { prepared: 'sent' }, { prepared: 'unknown' }]
  for (const params of asked) {
    await openPreview(page, 'next-to-confirm', { open: '1', ...params })
    await expect(middle(page).getByRole('button', { name: 'はい', exact: true })).toBeVisible()
    await settle(page)
    await expect(both(page)).toHaveCount(0)
  }
})

test('［つなぐだけ］ and ［違う案件］ send nothing: the mail comes next in its own card, to put right or send', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1' })
  await middle(page).getByRole('button', { name: 'つなぐだけ' }).click()
  await expect(section(page).getByRole('button', { name: '捨てる' })).toBeVisible()
  await expect(log(page)).toHaveText(LINKED)
  await openPreview(page, 'next-to-confirm', { open: '1' })
  await middle(page).getByRole('button', { name: '違う案件' }).click()
  await page.getByRole('dialog').getByRole('button', { name: /F社 新人研修/ }).click()
  await page.getByRole('button', { name: 'つなぐ', exact: true }).click()
  await expect(section(page)).toContainText('本日のお打ち合わせのお礼')
  await expect(log(page)).toHaveText('link meeting-00cc31=deal-e00002')
})

test('the 〇〇 stands large with ［違う案件］ beside it, and the other near one is named before the press', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1', near: '1' })
  await expect(both(page)).toBeVisible()
  await expect(middle(page).getByText('ほかに近い案件：F社 新人研修', { exact: true })).toBeVisible()
  const name = middle(page).getByRole('group', { name: '『E社 研修導入』の会議ですか？' }).getByText('E社 研修導入', { exact: true })
  const [at, other, note] = await Promise.all([name.boundingBox(), middle(page).getByRole('button', { name: '違う案件' }).boundingBox(), middle(page).getByText('営業部のみんなに見えます', { exact: false }).boundingBox()])
  expect(other!.x - (at!.x + at!.width)).toBeLessThan(24)
  expect(at!.height).toBeGreaterThan(note!.height)
  if (process.env.SCREENSHOTS) await page.screenshot({ path: `${process.env.SCREENSHOTS}/both-near.png` })
})

test('a colleague\'s thanks for the meeting went first: said in the app\'s own words, nothing sent, the mail below', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { open: '1', send: 'already' })
  await pressBoth(page)
  await expect(middle(page)).toContainText('この会議のお礼メールは鈴木さんが 12/22 15:30 に送りました。このお礼は送っていません。下のメールで確かめてください。')
  await expect(middle(page)).not.toContainText('アプリを新しくしてから')
  await expect(section(page).getByRole('button', { name: '捨てる' })).toBeVisible()
})

/** Buttons in the primary colour, on the whole screen. */
const blue = (page: Page) => page.locator('button.bg-primary').allInnerTexts()

test('the press for both stands right under the summary, a long one folded, and is the one blue button on the screen', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 760 })
  const state = await openPreview(page, 'next-to-confirm', { open: '1', review: '1', inbox: '1' })
  await expect(both(page)).toBeVisible()
  await expect(middle(page).getByRole('heading', { name: '用意したお礼' })).toBeInViewport()
  const [thanks, decisions, tasks] = await Promise.all([both(page).boundingBox(), middle(page).getByRole('heading', { name: '決めたことの案' }).boundingBox(), middle(page).getByRole('heading', { name: 'やることの案' }).boundingBox()])
  expect(thanks!.y).toBeLessThan(decisions!.y)
  expect(decisions!.y).toBeLessThan(tasks!.y)
  expect(await blue(page)).toEqual(['つないで、お礼を送る'])
  await shoot(page, 'first')
  await middle(page).getByRole('button', { name: '要約を全部見る' }).click()
  await expect(middle(page).getByRole('button', { name: '要約を全部見る' })).toHaveCount(0)
  // What the press did is read where it was made, and nothing there is lost.
  await pressBoth(page)
  await expect(middle(page).getByText('お礼を送りました。')).toBeInViewport()
  expect((await middle(page).getByText('お礼を送りました。').boundingBox())!.y).toBeLessThan((await middle(page).getByRole('heading', { name: '決めたことの案' }).boundingBox())!.y)
  await expect(log(page)).toHaveText(`${LINKED}\nSEND`)
  expectNoPageErrors(state)
})

test('nothing to send with it: the summary whole, the proposals first with ［全部足す］ blue, the question under them, also in a narrow window', async ({ page }) => {
  const others: Array<Record<string, string>> = [{ prepared: 'no' }, { others: '1' }, { marks: '1' }]
  for (const width of [1100, 760]) for (const params of others) {
    await page.setViewportSize({ width, height: 760 })
    await openPreview(page, 'next-to-confirm', { open: '1', review: '1', ...params })
    const yes = middle(page).getByRole('button', { name: 'はい', exact: true })
    await expect(yes).toBeVisible()
    await settle(page)
    await expect(middle(page).getByRole('button', { name: '要約を全部見る' })).toHaveCount(0)
    expect(await middle(page).locator('button.bg-primary').allInnerTexts()).toEqual(['全部足す', 'はい'])
    if (params.prepared) await shoot(page, `link-only-${width}`)
  }
})

test('a row whose meeting has a thanks to send together has no ［はい］: it leads to the card, and never sends', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { inbox: '1', review: '1' })
  const asked = page.getByTestId('inbox-row')
  await expect(asked).toContainText('お礼のメールも用意できています')
  await expect(asked.getByRole('button', { name: 'はい', exact: true })).toHaveCount(0)
  await expect(asked.getByRole('button', { name: 'ちがう／選ぶ' })).toBeVisible()
  await shoot(page, 'row-closed')
  await asked.getByRole('button', { name: 'お礼と一緒に確かめる' }).click()
  await expect(both(page)).toBeVisible()
  await expect(asked).toContainText('右のカードで、お礼と一緒に確かめて送れます。')
  await expect(asked.getByRole('button', { name: 'お礼と一緒に確かめる' })).toHaveCount(0)
  await settle(page)
  await expect(log(page)).toBeEmpty()
})

test('while it is not known yet whether a thanks goes with it: no ［はい］ to press too soon, on the row and on the card; none prepared: ［はい］ as before', async ({ page }) => {
  await openPreview(page, 'next-to-confirm', { inbox: '1', open: '1', slowmail: '1' })
  const asked = page.getByTestId('inbox-row')
  await expect(asked.getByRole('button', { name: 'ちがう／選ぶ' })).toBeVisible()
  await expect(middle(page).getByRole('button', { name: 'ちがう／選ぶ' })).toBeVisible()
  await settle(page)
  expect(await page.getByRole('button', { name: 'はい', exact: true }).count()).toBe(0)
  await page.evaluate(() => { (window as unknown as { __next: { mailRead: () => void } }).__next.mailRead() })
  await expect(both(page)).toBeVisible()
  await expect(asked).toContainText('右のカードで')
  await openPreview(page, 'next-to-confirm', { inbox: '1', prepared: 'no' })
  await expect(asked.getByRole('button', { name: 'はい', exact: true })).toBeVisible()
  await expect(asked).toContainText('営業部のみんなに見えます')
  // The thanks becomes ready while the row is on screen.
  await page.evaluate(() => { (window as unknown as { __next: { ready: () => void } }).__next.ready() })
  await expect(asked).toContainText('お礼のメールも用意できています')
  await expect(asked.getByRole('button', { name: 'はい', exact: true })).toHaveCount(0)
})

test('a thanks that becomes ready on the open card: up under the summary at once, never while the reader has gone down', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 420 })
  const ready = () => page.evaluate(() => { (window as unknown as { __next: { ready: () => void } }).__next.ready() })
  const decisions = middle(page).getByRole('heading', { name: '決めたことの案' })
  const above = async () => (await both(page).boundingBox())!.y < (await decisions.boundingBox())!.y
  await openPreview(page, 'next-to-confirm', { prepared: 'no', open: '1', review: '1' })
  await expect(middle(page).getByRole('button', { name: 'はい', exact: true })).toBeVisible()
  const reading = middle(page).getByText('日程の候補を出す')
  await middle(page).evaluate(e => { e.scrollTop = 260 })
  const before = (await reading.boundingBox())!.y
  await ready()
  await expect(both(page)).toBeAttached()
  await settle(page)
  expect((await reading.boundingBox())!.y).toBe(before)
  expect(await above()).toBe(false)
  // Back at the top, the next reading brings it up.
  await middle(page).evaluate(e => { e.scrollTop = 0 })
  await ready()
  await expect.poll(above).toBe(true)
  await expect(log(page)).toBeEmpty()
})
