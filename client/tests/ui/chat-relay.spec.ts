// 「伝える」 in the target consultation's tab (chat-and-agents.md "Passing words to another consultation";
// src/features/chat/hooks/useRelayDelivery.ts, components/RelayedMessage.tsx). Guards:
// - words another consultation passed go as this consultation's next turn: never while its AI works, main told first
//   (`beginRelay`) and told how it went; sent as the app's message (appSent, the relay's id and mark, no own-words mark);
// - drawn apart from the person's bubble: 「とまりが伝えました（あなたの頼み）」 and the words without the AI's frame;
// - the same relay is never sent twice; a send refused as busy (409) goes back to waiting, its message out of the
//   conversation, then goes as the next turn; main's refusal to begin sends nothing;
// - an automatic consultation, or one no tab shows without the person's press, is refused (「伝えられませんでした」).
import { test, expect, type Locator, type Page } from '@playwright/test'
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
  busyNext: number
  holdBegin(): () => void
  releaseBegin: (() => void) | null
  refuseNext: boolean
  breakNext: boolean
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

test('relay: a send refused as busy goes back to waiting with its message removed, waits, then goes once', async ({ page }) => {
  const sessionId = await firstTurn(page)
  await finishTurn(page, '作りました。')
  await chat(page, c => { c.busyNext = 2 })
  await relay(page, offer(sessionId, 'r2'))
  await expect.poll(() => chat(page, c => c.relays.requeued)).toEqual(['r2'])
  // A server still busy is not asked again at once (no loop): the next try waits.
  await page.waitForTimeout(600)
  expect(await chat(page, c => c.relays.requeued)).toEqual(['r2'])
  expect(await chatBodies(page)).toHaveLength(2)
  await expect.poll(() => chat(page, c => c.relays.requeued), { timeout: 10_000 }).toEqual(['r2', 'r2'])
  // Sent again as the next turn, under main's 「送るところ」 again.
  await expect.poll(async () => (await chatBodies(page)).length, { timeout: 10_000 }).toBe(4)
  expect(await chat(page, c => c.relays.begun)).toEqual(['r2', 'r2', 'r2'])
  const ids = (await chatBodies(page))[3].messages.map(m => m.id)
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
  // Another company than the one on screen: not delivered either, never left waiting without an end.
  await relay(page, { ...offer(sessionId, 'r4b'), companyId: 'other-company' })
  await expect.poll(() => chat(page, c => c.relays.settled)).toEqual([['r4', 'failed'], ['r4b', 'failed']])

  // One of the person's automatic consultations (「AI の番」, remembered on this PC): refused like main refuses a run's.
  await page.evaluate(id => localStorage.setItem('aiTurnConsultations:preview-company:preview-user', JSON.stringify([[id, 'task-0000aa', 'm1']])), sessionId)
  await relay(page, offer(sessionId, 'r5'))
  await expect.poll(() => chat(page, c => c.relays.settled)).toEqual([['r4', 'failed'], ['r4b', 'failed'], ['r5', 'failed']])
  expect(await chat(page, c => c.relays.begun)).toEqual(['r3'])
  expect(await chatBodies(page)).toHaveLength(1)
})

test('relay: refused before its turn = 「伝えられませんでした」 with the message removed; broken after it began = unsure, kept', async ({ page }) => {
  const sessionId = await firstTurn(page)
  await finishTurn(page, '作りました。')
  await (await handle(page)).evaluate(c => { c.refuseNext = true })
  await relay(page, offer(sessionId, 'r6'))
  await expect.poll(() => chat(page, c => c.relays.settled)).toEqual([['r6', 'failed']])
  await expect(page.locator('[data-relayed-message]').locator('visible=true')).toHaveCount(0)
  expect(await chat(page, c => c.relays.requeued)).toEqual([])

  await (await handle(page)).evaluate(c => { c.breakNext = true })
  await relay(page, offer(sessionId, 'r7', '納期は12日で'))
  await expect.poll(() => chat(page, c => c.relays.settled)).toEqual([['r6', 'failed'], ['r7', 'unsure']])
  // It may have reached the AI: it stays in the conversation, so a later press finds it there instead of sending twice.
  await expect(page.locator('[data-relayed-message]', { hasText: '納期は12日で' }).locator('visible=true')).toHaveCount(1)
})

test('relay: when the person sends while main writes 「送るところ」, the relay waits for their turn (never sent beside it)', async ({ page }) => {
  const sessionId = await firstTurn(page)
  await finishTurn(page, '作りました。')
  await (await handle(page)).evaluate(c => { c.releaseBegin = c.holdBegin() })
  await relay(page, offer(sessionId, 'r8'))
  await expect.poll(() => chat(page, c => c.relays.begun)).toEqual(['r8'])
  await send(page, '追加で表紙もお願い')
  await turnStarted(page)
  await (await handle(page)).evaluate(c => c.releaseBegin?.())
  await expect.poll(() => chat(page, c => c.relays.requeued)).toEqual(['r8'])
  const bodies = await chatBodies(page)
  expect(bodies).toHaveLength(2)
  expect(bodies[1].messages.some(m => m.id === 'relay-tomari-r8')).toBe(false)
  await finishTurn(page, '表紙も作りました。')
  await expect.poll(async () => (await chatBodies(page)).length).toBe(3)
  expect((await chatBodies(page))[2].messages.at(-1)?.id).toBe('relay-tomari-r8')
})

test('relay: records the person dropped on the input stay for their own next message, not the relay', async ({ page }) => {
  await openPreview(page, 'chat-header', { list: 'open', tabs: '1', turn: 'manual' })
  await expect(input(page)).toBeVisible()
  await send(page, '見積もりを作って')
  await turnStarted(page)
  const sessionId = (await chat(page, c => c.sessionId()))!
  await finishTurn(page, '作りました。')
  const source: Locator = page.locator('[data-middle-tabs]').getByRole('tab', { name: /見積書を作り直す/ })
  await source.hover()
  await page.mouse.down()
  const target = page.locator('[data-composer-drop]')
  await target.hover({ position: { x: 40, y: 20 } })
  await target.hover({ position: { x: 60, y: 24 } })
  await page.mouse.up()
  await expect(page.locator('[data-pending-records]')).toHaveText('やること『見積書を作り直す』を AI に渡します')
  await relay(page, offer(sessionId, 'r9'))
  await expect.poll(async () => (await chatBodies(page)).length).toBe(2)
  expect(((await chatBodies(page))[1] as { droppedRecordIds?: string[] }).droppedRecordIds).toBeUndefined()
  await expect(page.locator('[data-pending-records]')).toHaveText('やること『見積書を作り直す』を AI に渡します')
})

test('relay: words main pushed into the running turn read as 「とまりから（あなたの頼み）」, never the person\'s typing; unread, they go next once', async ({ page }) => {
  const sessionId = await firstTurn(page)
  // Main's chat turns put the relay's record into the running reply under its own id (owner decision 2026-12-17 A).
  await chat(page, c => c.send({ type: 'data-steer', id: 'steer-relay-tomari-r9', data: { id: 'relay-tomari-r9', text: '【とまりからの伝言：ご本人がとまりに頼んだことです】\n金額は税込で' } }))
  const steered = page.locator('[data-steered-relay]').locator('visible=true')
  await expect(steered).toContainText('とまりから（あなたの頼み）')
  await expect(steered).toContainText('金額は税込で')
  await expect(steered).not.toContainText('とまりからの伝言')
  await expect(page.getByLabel('作業中に追加した指示')).toHaveCount(0)

  // The AI did not read it before the turn ended: main offers it as the next turn, naming the part to take away.
  await relay(page, { ...offer(sessionId, 'r9'), unreadSteerPartId: 'steer-relay-tomari-r9' })
  await finishTurn(page, '作りました。')
  await expect.poll(async () => (await chatBodies(page)).length).toBe(2)
  await expect(page.locator('[data-steered-relay]').locator('visible=true')).toHaveCount(0)
  await expect(page.locator('[data-relayed-message]').locator('visible=true')).toHaveCount(1)
})
