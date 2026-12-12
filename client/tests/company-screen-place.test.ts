// 全社 is a choice (records.md "全社 is a choice"): an older app's 全社 tab told the record tools so (`companyScreen`, sent as
// `defaultPlace: 'company'`). The department tab is gone (design memo 2026-12-11 §3): no department sent is no clue,
// never 「全社を選んだ」 — a request said without a department name must not land where the whole company sees it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'

async function companyScreenOf(body: Record<string, unknown>): Promise<unknown> {
  const { startChatServer } = await import('../electron/chat-server')
  let seen: unknown = 'not asked'
  const server = await startChatServer({
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    createRecordTools: async (request: { companyScreen?: boolean }) => {
      seen = request.companyScreen
      return { specs: [{ name: 'records_get' }], instructions: '', close: async () => {}, execute: async () => '', readTask: async () => null }
    },
  } as never)
  const abort = new AbortController()
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', signal: abort.signal,
      headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], companyId: 'co', companyRootPath: os.tmpdir(), ...body }),
    })
    await res.text().catch(() => '')
  } catch { /* the turn itself is not what is tested */ } finally {
    abort.abort()
    server.server.close()
  }
  return seen
}

test('this app never says 全社 for the member: not without a department, not with one, not in an unattended run', async () => {
  assert.equal(await companyScreenOf({ appSessionId: 'conv-company-001' }), false)
  assert.equal(await companyScreenOf({ appSessionId: 'conv-dept-00001', activeDepartment: { name: '営業部', folder: '営業部' } }), false)
  assert.equal(await companyScreenOf({ appSessionId: 'conv-turn-00001', aiTurnStep: 'minutes-reading' }), false)
})
