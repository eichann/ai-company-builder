// 「画面に出す物」 (design 「左レールと記録のオンオフ」 2026-12-11 §4, §4-2; src/features/settings/components/RecordSwitchesSection.tsx)
// on tests/download-folders-ui.html: each kind with its switch, 会議 with 画面に出さずに読む said as it is, a kind the company
// does not use not offered, and an older server shown as such (everything stays shown).
import { test, expect, type Page } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

const settings = (page: Page) => page.getByRole('dialog', { name: '設定' })
const row = (page: Page, which: string) => settings(page).locator(`[data-record-switch="${which}"]`)
const sets = (page: Page) => page.evaluate(() => (window as unknown as { __recordSwitchSet?: string[] }).__recordSwitchSet ?? [])

test('a member who never chose: every kind on; a change is sent as the member chose it', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'records', records: 'default' })
  await expect(settings(page).getByRole('heading', { level: 2, name: '画面に出す物' })).toBeVisible()
  for (const w of ['tasks', 'messages', 'replyRequests', 'decisions', 'projects']) await expect(row(page, w).getByRole('switch')).toBeChecked()
  await expect(row(page, 'meetings').getByRole('radio', { name: '使う' })).toBeChecked()
  await row(page, 'tasks').getByRole('switch').click()
  await expect(row(page, 'tasks').getByRole('switch')).not.toBeChecked()
  expect(await sets(page)).toEqual(['tasks:off'])
  expectNoPageErrors(state)
})

test('会議: 画面に出さずに読む says the company reads them for its business; off says the calendar is still read', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'records', records: 'default' })
  const meetings = row(page, 'meetings')
  await expect(meetings.getByText('会社の業務のために、画面に出さずに読んでいます')).toHaveCount(0)
  await meetings.getByRole('radio', { name: '画面に出さずに読む' }).check()
  await expect(meetings.getByText('会社の業務のために、画面に出さずに読んでいます')).toBeVisible()
  await meetings.getByRole('radio', { name: '使わない' }).check()
  await expect(meetings.getByText('非公開の会議を守るため、カレンダーは読み続けます')).toBeVisible()
  await expect(meetings.getByText('会社の業務のために、画面に出さずに読んでいます')).toHaveCount(0)
  expect(await sets(page)).toEqual(['meetings:hidden', 'meetings:off'])
  expectNoPageErrors(state)
})

test('a kind the company does not use (「使う機能」) is not offered', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'records', records: 'default', featuresoff: 'meetings,projects' })
  await expect(row(page, 'tasks')).toBeVisible()
  await expect(row(page, 'meetings')).toHaveCount(0)
  await expect(row(page, 'projects')).toHaveCount(0)
  expectNoPageErrors(state)
})

test('an older server: no switches, said plainly', async ({ page }) => {
  const state = await openPreview(page, 'download-folders', { tab: 'records', records: 'old' })
  await expect(settings(page).getByText('まだ「画面に出す物」に対応していません')).toBeVisible()
  await expect(settings(page).getByRole('switch')).toHaveCount(0)
  expectNoPageErrors(state)
})
