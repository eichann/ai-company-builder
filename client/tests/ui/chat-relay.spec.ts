// 「伝える」 in the target consultation's tab (chat-and-agents.md "Passing words to another consultation";
// src/features/chat/hooks/useRelayDelivery.ts, components/RelayedMessage.tsx). Guards:
// - words another consultation passed go as this consultation's next turn: never while its AI works, main told first
//   (`beginRelay`) and told how it went; sent as the app's message (appSent, the relay's id and mark, no own-words mark);
// - drawn apart from the person's bubble: 「とまりが伝えました（あなたの頼み）」 and the words without the AI's frame;
// - the same relay is never sent twice; a send refused as busy (409) goes back to waiting, its message out of the
//   conversation, then goes as the next turn; main's refusal to begin sends nothing;
// - an automatic consultation, or one no tab shows without the person's press, is refused (「伝えられませんでした」).
import { test, expect, type Page } from '@playwright/test'
import { openPreview } from './helpers'

interface Relays { begun: string[]; requeued: string[]; settled: Array<[string, string]>; refuseBegin: boolean }
interface Control {
  requests: Array<{ path: string; body: Record<string, unknown> | null }>
  open(): boolean
  text(id: string, delta: string): void
  send(chunk: unknown): void
  finish(): void
  relayOffer(offer: unknown): void
  relays: Relays
  busyNext: boolean
  sessionId(): string | null
}
const chat = async <T>(page: Page, fn: (control: Control) => T) =>
  (await page.evaluateHandle(() => (window as unknown as { __acbChat: Control }).__acbChat)).evaluate(fn)
const handle = (page: Page) => page.evaluateHandle(() => (window as unknown as { __acbChat: Control }).__acbChat)
const relay = async (page: Page, value: unknown) => (await handle(page)).evaluate((c, o) => c.relayOffer(o), value)
const input = (page: Page) => page.locator('.cm-content[role="textbox"]').locator('visible=true')
async function send(page: Page, text: string) {
  await input(page).click()
  await page.keyboard.insertText(text)
  await page.keyboard.press('Meta+Enter')
}
const turnStarted = (page: Page) => expect.poll(() => chat(page, c => c.open())).toBe(true)
const chatBodies = (page: Page) => chat(page, c => c.requests.filter(r => r.path === '/api/chat').map(r => r.body as {
  ownWordsMarks?: string[]; messages: Array<{ id: string; role: string; metadata?: { appSent?: boolean; relay?: unknown }; parts: Array<{ type: string; text?: string }> }>
}))
const FRAME = '【とまりからの伝言：ご本人がとまりに頼んだことです】\n'
const offer = (sessionId: string, id: string, words = '金額は税込で', reopen = false) => ({
  relayId: id, companyId: 'preview-company', sessionId, mark: { id, from: 'tomari' }, messageId: `relay-tomari-${id}`, text: FRAME + words, reopen,
})
async function firstTurn(page: Page): Promise<string> {
  await openPreview(page, 'chat-header', { list: 'open', turn: 'manual' })
  await expect(input(page)).toBeVisible()
  await send(page, '見積もりを作って')
  await turnStarted(page)
  return (await chat(page, c => c.sessionId()))!
}
async function finishTurn(page: Page, words: string) {
  await (await handle(page)).evaluate((c, w) => { c.text('t', w); c.send({ type: 'text-end', id: 't' }); c.finish() }, words)
}

test('relay: words passed here wait for the running turn, then go as the next turn, drawn as 「とまりが伝えました」', async ({ page }) => {
  const sessionId = await firstTurn(page)
  await relay(page, offer(sessionId, 'r1'))
  await page.waitForTimeout(400)
  // Never into the running turn: main is not even asked yet.
  expect(await chat(page, c => c.relays.begun)).toEqual([])
  expect(await chatBodies(page)).toHaveLength(1)
  await chat(page, c => { c.text('a', '作りました。'); c.send({ type: 'text-end', id: 'a' }); c.finish() })

  await expect.poll(async () => (await chatBodies(page)).length).toBe(2)
  expect(await chat(page, c => c.relays.begun)).toEqual(['r1'])
  const relayed = (await chatBodies(page))[1]
  const last = relayed.messages.at(-1)!
  expect(last.id).toBe('relay-tomari-r1')
  expect(last.metadata?.appSent).toBe(true)
  expect(last.metadata?.relay).toEqual({ id: 'r1', from: 'tomari' })
  expect(last.parts.find(p => p.type === 'text')?.text).toBe(FRAME + '金額は税込で')
  // The app's message: no own-words mark, so the target's AI gets no power of the person's request.
  expect(relayed.ownWordsMarks).toBeUndefined()

  const bubble = page.locator('[data-relayed-message]').locator('visible=true')
  await expect(bubble).toContainText('とまりが伝えました（あなたの頼み）')
  await expect(bubble).toContainText('金額は税込で')
  await expect(bubble).not.toContainText('とまりからの伝言')
  await expect(page.locator('[data-user-bubble]', { hasText: '金額は税込で' })).toHaveCount(0)

  await turnStarted(page)
  await finishTurn(page, '税込にしました。')
  await expect.poll(() => chat(page, c => c.relays.settled)).toEqual([['r1', 'delivered']])
  // The same relay again (a second offer of it): never sent twice.
  await relay(page, offer(sessionId, 'r1'))
  await page.waitForTimeout(400)
  expect(await chatBodies(page)).toHaveLength(2)
})

test('relay: a send refused as busy goes back to waiting with its message removed, then goes once', async ({ page }) => {
  const sessionId = await firstTurn(page)
  await finishTurn(page, '作りました。')
  await chat(page, c => { c.busyNext = true })
  await relay(page, offer(sessionId, 'r2'))
  await expect.poll(() => chat(page, c => c.relays.requeued)).toEqual(['r2'])
  // Sent again as the next turn, under main's 「送るところ」 again.
  await expect.poll(async () => (await chatBodies(page)).length).toBe(3)
  expect(await chat(page, c => c.relays.begun)).toEqual(['r2', 'r2'])
  const ids = (await chatBodies(page))[2].messages.map(m => m.id)
  expect(ids.filter(id => id === 'relay-tomari-r2')).toHaveLength(1)
  await turnStarted(page)
  await finishTurn(page, '承知しました。')
  await expect.poll(() => chat(page, c => c.relays.settled)).toEqual([['r2', 'delivered']])
  await expect(page.locator('[data-relayed-message]').locator('visible=true')).toHaveCount(1)
})

test('relay: nothing is sent when main refuses to begin, to an automatic consultation, or to one no tab shows without a press', async ({ page }) => {
  const sessionId = await firstTurn(page)
  await finishTurn(page, '作りました。')
  await chat(page, c => { c.relays.refuseBegin = true })
  await relay(page, offer(sessionId, 'r3'))
  await expect.poll(() => chat(page, c => c.relays.begun)).toEqual(['r3'])
  await page.waitForTimeout(300)
  expect(await chatBodies(page)).toHaveLength(1)
  await chat(page, c => { c.relays.refuseBegin = false })

  // A consultation no tab or window shows, and the person did not press: not opened, 「伝えられませんでした」.
  await relay(page, offer('closed-consultation', 'r4'))
  await expect.poll(() => chat(page, c => c.relays.settled)).toEqual([['r4', 'failed']])

  // One of the person's automatic consultations (「AI の番」, remembered on this PC): refused like main refuses a run's.
  await page.evaluate(id => localStorage.setItem('aiTurnConsultations:preview-company:preview-user', JSON.stringify([[id, 'task-0000aa', 'm1']])), sessionId)
  await relay(page, offer(sessionId, 'r5'))
  await expect.poll(() => chat(page, c => c.relays.settled)).toEqual([['r4', 'failed'], ['r5', 'failed']])
  expect(await chat(page, c => c.relays.begun)).toEqual(['r3'])
  expect(await chatBodies(page)).toHaveLength(1)
})
