// Security review 2026-12-13 item 4: history an older app wrote by company only (whoever was signed in) goes to the
// account that used it when the app can tell (the folder's identity), and is set aside untouched otherwise — never
// handed to the next person who signs in (features/chat-history/wire.ts, electron/account-scope.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { handOverUnowned, setAsideUnowned, UNOWNED_HISTORY_DIR } from '../electron/features/chat-history/wire'
import { legacyOwnerIsMe, ownerFolderName } from '../electron/account-scope'
import { registerChatHistoryIpc, NOT_YOUR_COMPANY_HISTORY } from '../electron/features/chat-history/ipc'
import type { IpcRegistrar } from '../electron/ipc/registrar'
import type { ChatHistoryStore } from '../electron/chat-history-store'
import type { HandoffService } from '../electron/handoff/service'

test('history without an owner: set aside per company as it is, or handed to an account that has none of that company', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-unowned-'))
  try {
    const write = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text) }
    write('chat-history/co-1.json', '{"sessions":[]}')
    write('chat-history/co-1.json.bak', '{"sessions":[]}')
    write('chat-history/co-1/archive/index.json', '{}')
    write('chat-handoffs/co-1/s1.json', '{"version":1}')
    write('chat-history/co-10.json', '{"sessions":[1]}')
    write('chat-history/accounts/u-x/co-1.json', '{"sessions":[]}')
    const aside = setAsideUnowned(dir, 'co-1', new Date('2026-12-13T01:02:03.004Z'))
    assert.equal(aside, path.join(dir, UNOWNED_HISTORY_DIR, '2026-12-13T01-02-03-004Z'))
    assert.deepEqual(fs.readdirSync(path.join(dir, 'chat-history')).sort(), ['accounts', 'co-10.json'], 'another company (even one whose id starts the same) stays')
    assert.deepEqual(fs.readdirSync(path.join(dir, 'chat-handoffs')), [])
    assert.ok(fs.existsSync(path.join(aside!, 'chat-history', 'co-1.json.bak')))
    assert.ok(fs.existsSync(path.join(aside!, 'chat-history', 'co-1', 'archive', 'index.json')))
    assert.ok(fs.existsSync(path.join(aside!, 'chat-handoffs', 'co-1', 's1.json')))
    assert.equal(setAsideUnowned(dir, 'co-1', new Date()), null, 'nothing left to set aside')

    assert.equal(handOverUnowned(dir, 'co-10', 'u-y'), true)
    assert.equal(fs.readFileSync(path.join(dir, 'chat-history', 'accounts', 'u-y', 'co-10.json'), 'utf8'), '{"sessions":[1]}')
    write('chat-history/co-2.json', 'older')
    write('chat-history/accounts/u-y/co-2.json', 'its own')
    assert.equal(handOverUnowned(dir, 'co-2', 'u-y'), false, 'an account\'s own is never replaced')
    assert.equal(fs.readFileSync(path.join(dir, 'chat-history', 'accounts', 'u-y', 'co-2.json'), 'utf8'), 'its own')
    assert.equal(handOverUnowned(dir, 'accounts', 'u-y'), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('an older app\'s files are this account\'s only when the folder\'s identity names it', () => {
  assert.equal(legacyOwnerIsMe('A@Example.com ', 'a@example.com'), true)
  assert.equal(legacyOwnerIsMe('b@example.com', 'a@example.com'), false)
  for (const [recorded, mine] of [['', 'a@example.com'], [null, 'a@example.com'], ['a@example.com', null], [undefined, undefined]]) {
    assert.equal(legacyOwnerIsMe(recorded, mine), false, 'not known: never handed over')
  }
})

test('an account\'s folder name tells accounts and servers apart without spelling either out', () => {
  const a = ownerFolderName('https://acb.example.jp/', 'user-1')
  assert.equal(a, ownerFolderName('https://acb.example.jp', 'user-1'))
  assert.notEqual(a, ownerFolderName('https://acb.example.jp', 'user-2'))
  assert.notEqual(a, ownerFolderName('https://other.example.jp', 'user-1'))
  assert.match(a, /^u-[0-9a-f]{32}$/)
})

// Codex review 2026-12-13 #4: a request of A's waiting for the account check when B signed in went on — the store
// method already bound to A's — and answered (or wrote) as if nothing had changed.
test('a history request is answered only under the sign-in it arrived in', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const registrar = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} } as unknown as IpcRegistrar
  let generation = 1
  let answer!: (mine: boolean) => void
  const saved: string[] = []
  const history = {
    summaries: () => [{ id: 'chat-a', title: 'Aの相談' }],
    save: (_: string, session: { id: string }) => { saved.push(session.id); return { status: 'saved', session: { revision: 1 } } },
  } as unknown as ChatHistoryStore
  registerChatHistoryIpc(registrar, {
    history, handoffs: {} as HandoffService, window: { send: () => {} },
    mayOpen: () => new Promise<boolean>(resolve => { answer = resolve }),
    generation: () => generation,
  })
  const read = handlers.get('chatHistory:getSummaries')!({}, 'co-1') as Promise<unknown>
  generation++
  answer(true)
  await assert.rejects(read, new RegExp(NOT_YOUR_COMPANY_HISTORY))
  const write = handlers.get('chatHistory:saveSession')!({}, 'co-1', { id: 'chat-late' }) as Promise<unknown>
  generation++
  answer(true)
  await assert.rejects(write, new RegExp(NOT_YOUR_COMPANY_HISTORY))
  assert.deepEqual(saved, [], 'nothing written for a sign-in that is over')
  const now = handlers.get('chatHistory:getSummaries')!({}, 'co-1') as Promise<unknown>
  answer(true)
  assert.deepEqual(await now, [{ id: 'chat-a', title: 'Aの相談' }])
})
