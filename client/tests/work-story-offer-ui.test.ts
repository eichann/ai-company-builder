/**
 * 「仕事の説明」の小さなボタンの画面側 (src/features/work-story/offer.tsx):
 * - the company switch off, or a place without the conversation's ordinary send, shows nothing;
 * - the card's one press sends exactly the fixed words once, as the member's message;
 * - both entrances stay small ghost buttons made of the shared button tokens — never a primary action.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { WORK_STORY_OFFER_START_MESSAGE } from '../shared/work-story-offer'

type Cleanup = () => void

function installDom(dom: JSDOM): Cleanup {
  const g = globalThis as Record<string, unknown>
  const before = Object.fromEntries(['window', 'document', 'HTMLElement', 'MouseEvent', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, g[key]]))
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, MouseEvent: dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
  })) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  return () => { for (const [key, value] of Object.entries(before)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }) }
}

async function harness() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
  const cleanup = installDom(dom)
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const act = React.act
  const mod = await import('../src/features/work-story/offer')
  const context = await import('../src/features/work-story/offer-context')
  const container = dom.window.document.getElementById('root')!
  const root = createRoot(container)
  return {
    dom, React, act, container, mod, context,
    async render(element: unknown) { await act(async () => { root.render(element as never) }) },
    async click(button: Element) { await act(async () => { button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })) }) },
    async close() { await act(async () => { root.unmount() }); cleanup() },
  }
}

const CARD = { id: 'wso-one', companyId: 'co', conversationId: 'conv-1', at: '2027-01-02T01:00:00.000Z' }

test('the card button is absent when the feature is off or the conversation cannot send; sent shows only once the send is taken', async () => {
  const h = await harness()
  try {
    const card = h.React.createElement(h.mod.WorkStoryOfferCard, { card: CARD })
    await h.render(h.React.createElement(h.context.WorkStoryOfferContext.Provider, { value: { enabled: false, say: async () => true } }, card))
    assert.equal(h.container.querySelector('button'), null)

    await h.render(h.React.createElement(h.context.WorkStoryOfferContext.Provider, { value: { enabled: true } }, card))
    assert.equal(h.container.querySelector('button'), null)

    const sent: string[] = []
    let taken: (ok: boolean) => void = () => {}
    await h.render(h.React.createElement(h.context.WorkStoryOfferContext.Provider, {
      value: { enabled: true, say: (text: string) => { sent.push(text); return new Promise<boolean>(resolve => { taken = resolve }) } },
    }, card))
    const button = h.container.querySelector('[data-work-story-offer] button')!
    assert.equal(button.textContent, 'この仕事を説明する')
    const classes = button.getAttribute('class') ?? ''
    assert.ok(classes.includes('h-control-sm') && classes.includes('text-small') && classes.includes('text-text-muted'), classes)
    assert.ok(!classes.includes('bg-primary'), 'never a primary action')
    assert.equal((button as HTMLElement).getAttribute('style'), null)

    await h.click(button)
    assert.deepEqual(sent, [WORK_STORY_OFFER_START_MESSAGE])
    assert.equal((button as HTMLButtonElement).disabled, true)
    assert.equal(button.textContent, '送っています…', 'not said before the consultation took it')
    await h.click(button)
    assert.deepEqual(sent, [WORK_STORY_OFFER_START_MESSAGE], 'a second press while sending sends nothing twice')
    await h.act(async () => { taken(true) })
    assert.equal((button as HTMLButtonElement).disabled, true)
    assert.equal(button.textContent, '相談に送りました')
  } finally {
    await h.close()
  }
})

test('a failed card send returns to the pressable button, so it can be pressed again', async () => {
  const h = await harness()
  try {
    const sent: string[] = []
    const answers: Array<(ok: boolean) => void> = []
    const card = h.React.createElement(h.mod.WorkStoryOfferCard, { card: CARD })
    await h.render(h.React.createElement(h.context.WorkStoryOfferContext.Provider, {
      value: { enabled: true, say: (text: string) => { sent.push(text); return new Promise<boolean>(resolve => answers.push(resolve)) } },
    }, card))
    const button = h.container.querySelector('[data-work-story-offer] button')!
    await h.click(button)
    assert.equal((button as HTMLButtonElement).disabled, true)
    await h.act(async () => { answers.shift()?.(false) })
    assert.equal((button as HTMLButtonElement).disabled, false)
    assert.equal(button.textContent, 'この仕事を説明する')
    await h.click(button)
    assert.deepEqual(sent, [WORK_STORY_OFFER_START_MESSAGE, WORK_STORY_OFFER_START_MESSAGE], 'the retry sends the same fixed words')
    await h.act(async () => { answers.shift()?.(true) })
    assert.equal(button.textContent, '相談に送りました')
  } finally {
    await h.close()
  }
})

test('the composer entrance is the small ghost shared button and only reports its press', async () => {
  const h = await harness()
  try {
    const presses: number[] = []
    await h.render(h.React.createElement(h.mod.WorkStoryComposerButton, { onPress: () => presses.push(1) }))
    const button = h.container.querySelector('button')!
    assert.equal(button.textContent, '仕事を説明する')
    const classes = button.getAttribute('class') ?? ''
    assert.ok(classes.includes('h-control-sm') && classes.includes('text-small') && classes.includes('text-text-muted'), classes)
    assert.ok(!classes.includes('bg-primary'), 'never a primary action')
    await h.click(button)
    assert.deepEqual(presses, [1])
  } finally {
    await h.close()
  }
})

