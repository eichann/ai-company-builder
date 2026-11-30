// Consultations main starts behind the shown one (main's features/chat/hidden-starts.ts; とまり's hand-offs, T7) in the
// real ChatPanel (tests/chat-header-ui.tsx, __acbChat.startHidden): the background tab claims with its own conversation
// id, only an answered claim sends — as the app's words —, the shown tab stays, two at once each get their tab, a refused
// claim leaves nothing behind, and the tab's status (today's rule) and its closing are told back. The queue's rules are
// pinned in tests/tomari-handoff.test.ts.
import { test, expect, type Page } from '@playwright/test'
import { openPreview } from './helpers'

type ChatBody = { appSessionId?: string; messages: Array<{ role: string; parts: Array<{ text?: string }>; metadata?: { appSent?: boolean } }> }
type Control = {
  requests: Array<{ path: string; body: Record<string, unknown> | null }>
  finish(): void
  startHidden(startId: string, title?: string, companyId?: string): void
  hidden: { claims: Array<[string, string]>; statuses: Array<[string, string]> }
  aiTurns: { deleted: string[] }
}
const chat = async <T>(page: Page, fn: (control: Control) => T) =>
  (await page.evaluateHandle(() => (window as unknown as { __acbChat: Control }).__acbChat)).evaluate(fn)
const chatBodies = (page: Page) => chat(page, c => c.requests.filter(r => r.path === '/api/chat').map(r => r.body as unknown as ChatBody))

test('a start from main claims in a tab behind the shown one and sends only the app\'s words', async ({ page }) => {
  await openPreview(page, 'chat-header', { list: 'open', turn: 'manual' })
  const composer = page.locator('.cm-content[role="textbox"]').locator('visible=true')
  await expect(composer).toBeVisible()
  await chat(page, c => c.startHidden('start-1'))

  await expect.poll(() => chatBodies(page).then(b => b.length), { timeout: 15_000 }).toBe(1)
  const [[startId, conversationId]] = await chat(page, c => c.hidden.claims)
  expect(startId).toBe('start-1')
  const [sent] = await chatBodies(page)
  expect(sent.appSessionId).toBe(conversationId)
  const first = sent.messages.filter(m => m.role === 'user').at(-1)!
  expect(first.parts.map(p => p.text ?? '').join('')).toContain('渡された仕事 start-1')
  expect(first.metadata?.appSent).toBe(true)
  // Listed with its title; the member's own tab stays in front.
  await expect(page.getByRole('complementary', { name: 'AIへの相談' }).getByText('会議の準備')).toBeVisible()
  await expect(page.getByText('渡された仕事 start-1').locator('visible=true')).toHaveCount(0)

  // Its status as today's rule derives it: working, then a reply nobody has looked at.
  await expect.poll(() => chat(page, c => c.hidden.statuses.map(s => s[1])), { timeout: 10_000 }).toContain('working')
  await chat(page, c => c.finish())
  await expect.poll(() => chat(page, c => c.hidden.statuses.at(-1)?.[1]), { timeout: 10_000 }).toBe('unseen')

  // Closing its tab says so.
  const list = page.getByRole('complementary', { name: 'AIへの相談' })
  await list.getByText('会議の準備').hover()
  await list.getByRole('button', { name: /相談を閉じる/ }).first().click()
  await expect.poll(() => chat(page, c => c.hidden.statuses.at(-1)), { timeout: 10_000 }).toEqual(['start-1', 'closed'])
})

test('two starts at once each get their own tab; a refused claim leaves no tab and no stored copy', async ({ page }) => {
  await openPreview(page, 'chat-header', { list: 'open', turn: 'manual' })
  await expect(page.locator('.cm-content[role="textbox"]').locator('visible=true')).toBeVisible()
  await chat(page, c => { c.startHidden('start-a', '資料A'); c.startHidden('start-b', '資料B') })
  await expect.poll(() => chat(page, c => c.hidden.claims.map(x => x[0]).sort()), { timeout: 15_000 }).toEqual(['start-a', 'start-b'])
  const claims = await chat(page, c => c.hidden.claims)
  expect(new Set(claims.map(x => x[1])).size).toBe(2)

  await chat(page, c => c.startHidden('refused-1', '断られる'))
  await expect.poll(() => chat(page, c => c.hidden.claims.some(x => x[0] === 'refused-1')), { timeout: 15_000 }).toBe(true)
  const refused = (await chat(page, c => c.hidden.claims)).find(x => x[0] === 'refused-1')![1]
  await expect.poll(() => chat(page, c => c.aiTurns.deleted), { timeout: 10_000 }).toContain(refused)
  await expect(page.getByRole('complementary', { name: 'AIへの相談' }).getByText('断られる')).toHaveCount(0)
  // Another company's start is not this pane's.
  await chat(page, c => c.startHidden('start-other', 'よその会社', 'other-company'))
  await page.waitForTimeout(500)
  expect((await chat(page, c => c.hidden.claims)).some(x => x[0] === 'start-other')).toBe(false)
})
