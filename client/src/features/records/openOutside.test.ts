// 「〜で開く」 (records/api.ts openOutside). Guards: the service's desktop app is tried first and the browser is
// not opened as well when it took the link (owner FB 2026-12-02: the browser first, then the app); when no app takes
// it (main refuses, or the call fails) the web page still opens, so the button never does nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openOutside } from './api'

const LINK = { url: 'https://slack.com/archives/D0123ABCD/p1730800000123456', appUrl: 'slack://channel?team=T0DIV123&id=D0123ABCD' }

function links(app: 'takes' | 'refuses' | 'throws') {
  const opened: string[] = []
  return {
    opened,
    openExternal: async (url: string) => {
      opened.push(url)
      if (url.startsWith('https:')) return { success: true }
      if (app === 'throws') throw new Error('gone')
      return app === 'takes' ? { success: true } : { success: false, error: 'no app' }
    },
  }
}

test('the app link opens alone when an app takes it; otherwise the web page opens after it', async () => {
  const taken = links('takes')
  assert.deepEqual(await openOutside(LINK, taken), { success: true })
  assert.deepEqual(taken.opened, [LINK.appUrl])
  for (const app of ['refuses', 'throws'] as const) {
    const l = links(app)
    assert.deepEqual(await openOutside(LINK, l), { success: true }, app)
    assert.deepEqual(l.opened, [LINK.appUrl, LINK.url], app)
  }
  const web = links('takes')
  await openOutside({ url: LINK.url }, web)
  assert.deepEqual(web.opened, [LINK.url])
})
