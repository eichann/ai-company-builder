// Parts of the screen loaded when first drawn (client/src/shared/ui/lazyPart.tsx), and the browser cards among them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createElement, type ComponentType } from 'react'
import { renderToPipeableStream } from 'react-dom/server'
import { lazyPart } from '../src/shared/ui/lazyPart'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')

/** What stands on the screen before the part came, and once it settled. */
async function drawn(load: () => Promise<ComponentType<{ who: string }>>, settle: () => void) {
  const out = new PassThrough()
  let html = ''
  out.on('data', d => { html += String(d) })
  const failed: unknown[] = []
  const ended = new Promise(resolve => out.on('end', resolve))
  let first = ''
  await new Promise<void>(resolve => {
    const { pipe } = renderToPipeableStream(createElement('main', null, 'まわり', createElement(lazyPart(load), { who: '森下 葵' })), {
      onShellReady() { pipe(out); setImmediate(() => { first = html; settle(); resolve() }) }, onError: e => { failed.push(e) },
    })
  })
  await ended
  return { first, html, failed }
}

test('nothing of a part is drawn until it is there whole; one that does not come says so, and the screen around it stands', async () => {
  let come!: (part: ComponentType<{ who: string }>) => void, fail!: (e: Error) => void
  const card = ({ who }: { who: string }) => createElement('button', null, `${who}さんへ送る`)
  const ok = await drawn(() => new Promise(resolve => { come = resolve }), () => come(card))
  assert.match(ok.first, /まわり/)
  assert.doesNotMatch(ok.first, /button|role="alert"/)
  assert.match(ok.html, /森下 葵さんへ送る/)
  const not = await drawn(() => new Promise((_, reject) => { fail = reject }), () => fail(new Error('gone')))
  assert.match(not.html, /role="alert"[^>]*>表示できませんでした。ACB を開き直してください。/)
  assert.doesNotMatch(not.html, /<button/)
  assert.deepEqual(not.failed, [])
})

test('［申請する］ and what it sends, to whom and in whose name come as one: no part of a browser card loads apart from the card', () => {
  const files = (dir: string): string[] => readdirSync(join(SRC, dir), { recursive: true, encoding: 'utf-8' }).filter(f => /\.tsx?$/.test(f) && !/\.test\./.test(f)).map(f => join(dir, f))
  const apart = [...files('features/browser-plans'), ...files('shared/ui/reminders')].filter(f => /\blazy(Part|Card)?\s*[<(]|\bimport\s*\(/.test(readFileSync(join(SRC, f), 'utf-8')))
  assert.deepEqual(apart, [join('features/browser-plans', 'components', 'LazyBrowserCards.tsx')])
})
