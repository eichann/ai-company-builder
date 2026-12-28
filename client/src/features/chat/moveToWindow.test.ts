// 「別ウィンドウで開く」に持ち込むもの (hooks/useMoveToWindow.ts): the composer entrance of 「仕事の説明」 crosses only
// when the company has it on and the consultation is not one とまり handed on; the window's request never says why.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { moveConsultationToWindow } from './hooks/useMoveToWindow'
import type { ChatWindowOpenRequest } from '../../../shared/chat-windows'

async function requestFor(sessionId: string, options: { workStories?: boolean; handed?: (id: string) => boolean | undefined }) {
  const requests: ChatWindowOpenRequest[] = []
  await moveConsultationToWindow({
    company: { id: 'co', name: '会社', rootPath: '/company' },
    windows: new Map(), tabOf: () => undefined, detach: () => {}, reopen: () => {}, alert: () => {},
    workStories: options.workStories, handed: options.handed,
    reads: { getChatSession: async () => ({ title: '相談' }) } as never,
    views: {
      openChatWindow: async (_sessionId: string, request: ChatWindowOpenRequest) => { requests.push(request); return { ok: true as const, focused: false } },
      focusChatWindow: async () => ({ ok: true as const, focused: true }),
    } as never,
  }, sessionId)
  assert.equal(requests.length, 1)
  return requests[0]
}

test('a consultation window carries the composer entrance only with the feature on and outside a handed consultation', async () => {
  assert.equal((await requestFor('ordinary', { workStories: true, handed: () => false })).workStories, true)
  assert.equal((await requestFor('handed', { workStories: true, handed: id => id === 'handed' })).workStories, undefined)
  assert.equal((await requestFor('ordinary', { workStories: false, handed: () => false })).workStories, undefined)
  assert.equal((await requestFor('ordinary', { handed: () => false })).workStories, undefined)
  assert.equal((await requestFor('unknown', { workStories: true, handed: () => undefined })).workStories, undefined, 'not known yet is never treated as ordinary')
})
