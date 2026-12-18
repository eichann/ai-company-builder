// Records the AI names in a reply (tests/record-mentions-ui.tsx, client/shared/record-mentions.ts; owner decision
// 2026-12-17). Protects: a readable record shows the server's title (never the AI's words in the brackets) as a link that
// opens it in the record viewer (`record.open`), by mouse and keyboard; another company's, an owner-only, a members-only
// and a made-up record all read 「見られない記録」 with no title and open nothing; a past reply works the same; every mention
// on the screen is asked in one request.
import { test, expect } from '@playwright/test'
import { expectNoPageErrors, openPreview } from './helpers'

test('a record the member reads opens from its current title; one they cannot read is 「見られない記録」', async ({ page }) => {
  const state = await openPreview(page, 'record-mentions')
  const latest = page.getByRole('region', { name: 'いまの返事' })
  const past = page.getByRole('region', { name: '前の返事' })
  const log = page.getByRole('list', { name: '記録' }).getByRole('listitem')

  const link = latest.getByRole('button', { name: '見積書を直す（サーバーの件名）' })
  await expect(link).toBeVisible()
  await expect(page.getByText('AIが付けた偽の件名')).toHaveCount(0)
  for (const words of ['社外秘の案件名', '個人のメモ', '人事の件', 'ない記録']) await expect(page.getByText(words, { exact: true })).toHaveCount(0)
  await expect(latest.locator('[data-record-mention="unseen"]')).toHaveText(['見られない記録', '見られない記録', '見られない記録', '見られない記録'])
  await expect(latest.getByRole('link', { name: '説明' })).toHaveAttribute('href', 'https://example.com/guide')

  // The past reply: the server's titles too.
  await expect(past.getByRole('button', { name: '株式会社サンプル' })).toBeVisible()
  await expect(page.getByText('古い件名')).toHaveCount(0)

  // One request for every mention on the screen (the made-up id is never asked).
  const asked = log.filter({ hasText: 'asked' })
  await expect(asked).toHaveCount(1)
  await expect(asked).toHaveText('asked deal-0000bb,task-0000aa,task-otherco1,task-ownonly1,task-members1')

  await link.click()
  const opened = log.filter({ hasText: 'open' })
  await expect(opened).toHaveText(['open task-0000aa'])
  await past.getByRole('button', { name: '株式会社サンプル' }).focus()
  await page.keyboard.press('Enter')
  await expect(opened).toHaveText(['open task-0000aa', 'open deal-0000bb'])
  await latest.locator('[data-record-mention="unseen"]').first().click()
  await expect(opened).toHaveCount(2)
  await expect(asked).toHaveCount(1)
  expectNoPageErrors(state)
})

test('a rich reply\'s frame, which cannot ask the server, shows a record as 「記録」, never the AI\'s words', async ({ page }) => {
  const state = await openPreview(page, 'record-mentions')
  const html = await page.evaluate(() => (window as unknown as { __acbRichHtml: () => string }).__acbRichHtml())
  expect(html).not.toContain('古い件名')
  expect(html).not.toContain('偽の件名')
  expect(html).not.toContain('acb-record:')
  expect(html.match(/>記録</g)?.length).toBe(2)
  expectNoPageErrors(state)
})
