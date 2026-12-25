/**
 * The 「ブラウザ操作を使う準備」 card asks for the same work never twice (browserPcOpen.ts), and a call that opened no site
 * never reads as one that did — both also after the consultation is stored and opened again.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UIMessage } from 'ai'
import { openBrowserPcCardOf } from './browserPcOpen'
import { planParts, toolRowOf, type RunItem } from './toolRows'
import { sessionMessageToUIMessage, uiMessageToSessionMessage } from './chatSessionMessages'
import { appCardPart } from '../../../shared/app-card'
import { BROWSER_NOT_READY_AI_WORDS as AI } from '../../../shared/browser-not-ready'
import { BROWSER_PC_CARD, BROWSER_PC_CARD_WORDS } from '../../../shared/browser-pc-card'

type Part = UIMessage['parts'][number]
const text = (t: string) => ({ type: 'text', text: t }) as Part
let n = 0
const call = (output: unknown, tool = 'browser_browse', state = 'output-available') =>
  ({ type: 'dynamic-tool', toolCallId: `t${n++}`, toolName: `mcp__acb_browser__${tool}`, state, input: { site: 'shop.example.test' }, output }) as Part
const card = (id = 'a') => appCardPart(BROWSER_PC_CARD, { id, companyId: 'c', conversationId: 'v', why: 'register', at: '2026-12-25T00:00:00.000Z' }) as unknown as Part
const steer = (t: string) => ({ type: 'data-steer', id: `s${n++}`, data: { id: `s${n}`, text: t } }) as Part
const reply = (...parts: Part[]): UIMessage => ({ id: `r${n++}`, role: 'assistant', parts })
const person = (t: string): UIMessage => ({ id: `u${n++}`, role: 'user', parts: [text(t)] })
const reopened = (messages: UIMessage[]) => messages.map(m => sessionMessageToUIMessage(JSON.parse(JSON.stringify(uiMessageToSessionMessage(m, new Date(0))))))
/** Which card may be pressed: while the consultation is open, and once it was stored and opened again. */
const open = (...messages: UIMessage[]) => [openBrowserPcCardOf(messages), openBrowserPcCardOf(reopened(messages))]

void test('the card of the reply at the end is pressed; once anything was said after it, no more', () => {
  const stopped = reply(text('見てみます'), card(), call(AI.register), text('カードを見てください'))
  assert.deepEqual(open(person('見て'), stopped), ['a', 'a'])
  assert.deepEqual(open(person('見て'), stopped, person(BROWSER_PC_CARD_WORDS.resume)), [undefined, undefined])
  assert.deepEqual(open(person('見て'), stopped, person('やっぱりいいです'), reply(text('わかりました'))), [undefined, undefined])
})

void test('two cards in one consultation: only the last one', () => {
  assert.deepEqual(open(reply(card('a'), call(AI.agent)), person('続き'), reply(card('b'), call(AI.register))), ['b', 'b'])
})

void test('said while the reply was still being written: after the stop it went on, before it it did not', () => {
  assert.deepEqual(open(reply(card(), call(AI.register), steer(BROWSER_PC_CARD_WORDS.resume), text('続けます'))), [undefined, undefined])
  assert.deepEqual(open(reply(text('はい'), steer('サイトも見て'), card(), call(AI.register))), ['a', 'a'])
  // Stopped a second time in the same reply (the card keeps its first place): it is asked for again.
  assert.deepEqual(open(reply(card(), call(AI.register), steer('登録した'), call(AI.waiting))), ['a', 'a'])
})

void test('the card is there a moment before its call\'s answer: it is not called past; a call that runs again after that is', () => {
  const running = () => call(undefined, 'browser_browse', 'input-available')
  assert.equal(openBrowserPcCardOf([reply(running(), card())]), 'a')
  assert.equal(openBrowserPcCardOf([reply(card(), call(AI.register), steer('登録した'), running())]), undefined)
})

void test('a browser call that ran after the stop: the work went on in the same reply', () => {
  assert.deepEqual(open(reply(card(), call(AI.register), call('一覧です'))), [undefined, undefined])
  assert.deepEqual(open(reply(card(), call(AI.register), call('送りました', 'browser_work'))), [undefined, undefined])
})

void test('a call that opened nothing says so, live, reopened and stored twice; Codex\'s answer too', () => {
  const label = 'サイトは開いていません（準備がまだです）'
  const mcp = { content: [{ type: 'text', text: AI.register }], structuredContent: null }
  for (const output of [AI.register, mcp]) {
    const m = reply(card(), call(output))
    const once = reopened([m])
    for (const messages of [[m], once, reopened(once)]) assert.deepEqual(messages[0].parts.map(toolRowOf).filter(Boolean).map(r => r!.line.label), [label])
  }
  const says = (output: string, tool?: string) => toolRowOf(call(output, tool))!.line.label
  for (const tool of ['browser_work', 'browser_write', 'browser_inspect', 'browser_request', 'browser_skill_draft']) assert.equal(says(AI.waiting, tool), label, tool)
  assert.equal(says(AI.cannot), 'サイトは開いていません（この PC では使えません）')
  assert.equal(says(AI.agent), 'サイトは開いていません（この相談の AI ではできません）')
  assert.equal(says('一覧です'), 'サイトを見ました')
  // Another tool whose answer happens to hold the words keeps its own line.
  assert.equal(toolRowOf({ ...call(AI.register), toolName: 'Read' } as Part)!.line.label, 'ファイルを読みました')
})

void test('a site was opened and a later call of the same tool stopped: reopened, the row never says no site was opened', () => {
  const m = reply(call('一覧です'), card(), call(AI.again))
  assert.deepEqual(open(m), ['a', undefined], 'one label a tool is stored: not sure, so not pressable')
  assert.deepEqual(reopened([m])[0].parts.map(toolRowOf).filter(Boolean).map(r => r!.line.label), ['サイトを見ました', 'サイトを見ました'])
})

void test('stopped and done calls of one tool never share a row', () => {
  const run = planParts([call(AI.register), call(AI.register), call('一覧です')])[0] as RunItem
  assert.deepEqual(run.items.map(i => [i.kind, i.row.line.label]), [['same', 'サイトは開いていません（準備がまだです）'], ['tool', 'サイトを見ました']])
})
