// Security review 2026-12-13 item 4: history an older app wrote by company only (whoever was signed in) is nobody's —
// set aside once, untouched, never handed to the next person who signs in (features/chat-history/wire.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setAsideUnowned, UNOWNED_HISTORY_DIR } from '../electron/features/chat-history/wire'
import { ownerFolderName } from '../electron/account-scope'

test('history without an owner is moved aside as it is; each account\'s folder is left alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-unowned-'))
  try {
    const write = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text) }
    write('chat-history/co-1.json', '{"sessions":[]}')
    write('chat-history/co-1/archive/index.json', '{}')
    write('chat-handoffs/co-1/s1.json', '{"version":1}')
    write('chat-history/accounts/u-x/co-1.json', '{"sessions":[]}')
    const aside = setAsideUnowned(dir, new Date('2026-12-13T01:02:03.004Z'))
    assert.equal(aside, path.join(dir, UNOWNED_HISTORY_DIR, '2026-12-13T01-02-03-004Z'))
    assert.deepEqual(fs.readdirSync(path.join(dir, 'chat-history')), ['accounts'])
    assert.deepEqual(fs.readdirSync(path.join(dir, 'chat-handoffs')), [])
    assert.equal(fs.readFileSync(path.join(aside!, 'chat-history', 'co-1.json'), 'utf8'), '{"sessions":[]}')
    assert.ok(fs.existsSync(path.join(aside!, 'chat-history', 'co-1', 'archive', 'index.json')))
    assert.ok(fs.existsSync(path.join(aside!, 'chat-handoffs', 'co-1', 's1.json')))
    assert.ok(fs.existsSync(path.join(dir, 'chat-history', 'accounts', 'u-x', 'co-1.json')))
    assert.equal(setAsideUnowned(dir, new Date()), null, 'once: nothing left to set aside')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('an account\'s folder name tells accounts and servers apart without spelling either out', () => {
  const a = ownerFolderName('https://acb.example.jp/', 'user-1')
  assert.equal(a, ownerFolderName('https://acb.example.jp', 'user-1'))
  assert.notEqual(a, ownerFolderName('https://acb.example.jp', 'user-2'))
  assert.notEqual(a, ownerFolderName('https://other.example.jp', 'user-1'))
  assert.match(a, /^u-[0-9a-f]{32}$/)
})
