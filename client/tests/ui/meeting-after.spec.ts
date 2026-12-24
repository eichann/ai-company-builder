// What a business plugin prepares after a meeting did not begin (tests/meetings-ui.tsx `?after=`; MeetingAfter.tsx): the
// meeting's card says so with one ［もう一度］. Guards: nothing is said while all is well; a press that failed is said and
// can be pressed again; begun, the notice is gone and it says only what was asked of the AI.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const finish = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { __acbMeetings: { finish: (id: string) => void } }).__acbMeetings.finish('meeting-teirei01'))

async function openRead(page: import('@playwright/test').Page, query: Record<string, string>) {
  const state = await openPreview(page, 'meetings', query)
  const line = page.locator('[data-inbox-row="record:meeting-teirei01"]')
  await expect(line).toBeVisible()
  await finish(page)
  await line.getByRole('button', { name: '見る', exact: true }).click()
  const card = page.getByTestId('record-card')
  await expect(card.getByRole('region', { name: 'やることの案' })).toBeVisible()
  return { state, card }
}

test('the preparation did not begin: said on the card, a failed press said too, and one that worked takes it away', async ({ page }) => {
  const { state, card } = await openRead(page, { after: 'fail' })
  const alert = card.locator('[data-after-not-started]')
  await expect(alert).toContainText('AI の準備が、まだ始まっていません')
  if (process.env.SCREENSHOTS) { await alert.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SCREENSHOTS}/after.png` }) }
  await alert.getByRole('button', { name: 'もう一度' }).click()
  await expect(alert).toContainText('サーバーに接続できません。')
  await alert.getByRole('button', { name: 'もう一度' }).click()
  await expect(alert).toHaveCount(0)
  await expect(card).toContainText('次の準備を AI に頼みました。')
  await expect(page.locator('#log')).toContainText('start meeting-teirei01\nstart meeting-teirei01')
  expectNoPageErrors(state)
})

test('nothing failed: nothing is said', async ({ page }) => {
  const { card } = await openRead(page, {})
  await page.waitForTimeout(300)
  await expect(card.locator('[data-after-not-started]')).toHaveCount(0)
  await expect(card).not.toContainText('AI の準備')
})
