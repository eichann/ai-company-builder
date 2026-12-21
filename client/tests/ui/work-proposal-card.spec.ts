// The 「任せる案」 card (tests/work-proposal-card-ui.tsx, client/shared/work-proposals.ts). Protects: the card offers only a place
// that starts a work and never promises the PC will; a work that needs this PC says so before anything can be pressed; a work the
// card already made and nothing starts says the truth and moves only by the member's own press.
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const cardOf = (page: Page) => page.getByRole('group', { name: '任せる案（AI から）' })
const acts = (page: Page) => page.getByRole('list', { name: '受け取った操作' }).getByRole('listitem')

test('the card says the one place that starts a work, and ［任せる］ sends that place', async ({ page }) => {
  const state = await openPreview(page, 'work-proposal-card', { case: 'can' })
  const card = cardOf(page)
  await expect(card.locator('[data-work-place]')).toHaveText('動く場所クラウド')
  await expect(card).not.toContainText('このPC')
  await card.getByRole('button', { name: '任せる', exact: true }).click()
  await expect(card.getByRole('status')).toContainText('任せました。始まるのを待っています。')
  await expect(acts(page)).toHaveText(['任せる cloud'])
  // The work is made: its real ［止める］, behind the confirm.
  await card.getByRole('button', { name: '止める' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '止める' }).click()
  await expect(card.getByRole('status')).toHaveText('止めました。この仕事は、もう動きません。')
  await expect(acts(page)).toHaveText(['任せる cloud', 'stop 1'])
  expectNoPageErrors(state)
})

test('a work that needs this PC says it cannot be handed over yet and what to do, and ［任せる］ cannot be pressed', async ({ page }) => {
  const state = await openPreview(page, 'work-proposal-card', { case: 'this-pc' })
  const card = cardOf(page)
  await expect(card.locator('[data-work-place]')).toContainText('まだ任せられません。そのPCのアプリの相談で、AI にそのまま頼んでください。')
  await expect(card.getByRole('button', { name: '任せる', exact: true })).toBeDisabled()
  await expect(acts(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('a work kept for the PC only says nothing starts it, and goes to the cloud only by ［クラウドで始める］', async ({ page }) => {
  const state = await openPreview(page, 'work-proposal-card', { case: 'kept' })
  const card = cardOf(page)
  await expect(card.getByRole('status')).toContainText('まだ始まっていません。「このPCのみ」の仕事は、まだ始められません。')
  await expect(card.getByRole('button', { name: '任せる', exact: true })).toHaveCount(0)
  await expect(acts(page)).toHaveCount(0)
  await card.getByRole('button', { name: 'クラウドで始める' }).click()
  await expect(card.getByRole('status')).toContainText('始まるのを待っています。')
  await expect(acts(page)).toHaveText(['toCloud 1'])
  expectNoPageErrors(state)
})

const NOTHING_MADE = '何も作っていません'

test('the answer lost after the server made the work: ［やめる］ finds it and gives its real ［止める］, never 「何も作っていません」', async ({ page }) => {
  const state = await openPreview(page, 'work-proposal-card', { case: 'lost-made' })
  const card = cardOf(page)
  await card.getByRole('button', { name: '任せる', exact: true }).click()
  await expect(card.getByRole('alert')).toContainText('任せられたか確かめられませんでした')
  await expect(card).not.toContainText('押すまで、何も始まりません')
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(card).toContainText('任せる方が届いていて、仕事ができていました。やめるなら［止める］を押してください。')
  await expect(card).not.toContainText(NOTHING_MADE)
  await card.getByRole('button', { name: '止める' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '止める' }).click()
  await expect(card.getByRole('status')).toHaveText('止めました。この仕事は、もう動きません。')
  await expect(acts(page)).toHaveText(['任せる cloud', 'やめたい card-1', 'stop 1'])
  expectNoPageErrors(state)
})

test('the answer lost and the server answering again: the made work shows by itself', async ({ page }) => {
  const state = await openPreview(page, 'work-proposal-card', { case: 'lost-seen' })
  const card = cardOf(page)
  await card.getByRole('button', { name: '任せる', exact: true }).click()
  await expect(card.getByRole('status')).toContainText('任せました。始まるのを待っています。')
  await expect(card.getByRole('button', { name: '止める' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'やめる' })).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the server not answering: ［やめる］ says it is not known and stays; once the server says none was made, it says so', async ({ page }) => {
  const dead = await openPreview(page, 'work-proposal-card', { case: 'lost-dead' })
  const card = cardOf(page)
  await card.getByRole('button', { name: '任せる', exact: true }).click()
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(card.getByRole('alert')).toContainText('仕事ができたか、まだ確かめられません')
  await expect(card).not.toContainText(NOTHING_MADE)
  await expect(card.getByRole('button', { name: 'やめる' })).toBeEnabled()
  expectNoPageErrors(dead)
  const none = await openPreview(page, 'work-proposal-card', { case: 'lost-none' })
  await card.getByRole('button', { name: '任せる', exact: true }).click()
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(card.getByRole('status')).toContainText(NOTHING_MADE)
  await expect(acts(page)).toHaveText(['任せる cloud', 'やめたい card-1'])
  expectNoPageErrors(none)
})

test('a card never pressed is declined without making anything', async ({ page }) => {
  const state = await openPreview(page, 'work-proposal-card', { case: 'can' })
  const card = cardOf(page)
  await expect(card.locator('[data-work-place]')).toHaveText('動く場所クラウド')
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(card.getByRole('status')).toContainText(NOTHING_MADE)
  await expect(acts(page)).toHaveCount(0)
  expectNoPageErrors(state)
})

test('the press still on its way and the card drawn again: it remembers it was pressed, so ［やめる］ asks the server', async ({ page }) => {
  const state = await openPreview(page, 'work-proposal-card', { case: 'lost-late' })
  const card = cardOf(page)
  await card.getByRole('button', { name: '任せる', exact: true }).click()
  await expect(card.getByRole('alert')).toContainText('任せられたか確かめられませんでした')
  await page.getByRole('button', { name: '開き直す' }).click()
  await expect(card.locator('[data-work-place]')).toHaveText('動く場所クラウド')
  await card.getByRole('button', { name: 'やめる' }).click()
  await expect(card).toContainText('仕事ができていました')
  await expect(card).not.toContainText(NOTHING_MADE)
  expectNoPageErrors(state)
})

test('a lookup answered late never undoes a stop on the card', async ({ page }) => {
  const state = await openPreview(page, 'work-proposal-card', { case: 'slow' })
  const card = cardOf(page)
  await card.getByRole('button', { name: 'やめる' }).click()
  await card.getByRole('button', { name: '止める' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '止める' }).click()
  await expect(card.getByRole('status')).toHaveText('止めました。この仕事は、もう動きません。')
  await page.getByRole('button', { name: '遅い答えを届ける' }).click()
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  await expect(card.getByRole('status')).toHaveText('止めました。この仕事は、もう動きません。')
  expectNoPageErrors(state)
})
