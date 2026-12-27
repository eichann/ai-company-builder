// What the main-process features' tagged loggers print (#1278, the app's half): a server refusal whose words and
// code carry a member's text, a plugin package that could not be kept for a reason that names a private folder, and a
// kept browser session that could not be removed are driven through each feature's own default log (SafeLog); the
// lines that reached stdout / stderr carry none of the planted text.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAbsencesApi } from '../electron/features/absences/ipc'
import { createPluginPackageStore } from '../electron/features/plugins/store'
import { removeLeftoverBrowserPartitions } from '../electron/features/browser/leftovers'
import { readOnly } from '../../shared/testing/read-only'

const TOKEN = 'better-auth.session_token=planted-session-token-7f3a'
const PROMPT = '来期の人員削減の対象者リストを作って'
const CONTENTS = '給与テーブル: 田中 1,200万円'
const PRIVATE_FOLDER = '人事_非公開_評価'
const PLANTED = [TOKEN, 'planted-session-token', PROMPT, CONTENTS, PRIVATE_FOLDER]

async function printed(run: () => Promise<unknown> | unknown): Promise<string> {
  const lines: string[] = []
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
  const saved = methods.map(m => console[m])
  for (const m of methods) console[m] = (...args: unknown[]) => { lines.push(args.map(a => (typeof a === 'string' ? a : String(a))).join(' ')) }
  try { await run() } finally { methods.forEach((m, i) => { console[m] = saved[i] }) }
  return lines.join('\n')
}

function assertNothingPlanted(text: string) {
  for (const p of PLANTED) assert.ok(!text.includes(p), `the log carries planted text "${p}":\n${text}`)
}

test('a server refusal logs the operation, status and a code-shaped code, never the server\'s words or the session', async () => {
  const answer = new Response(JSON.stringify({ code: 'planted-session-token-7f3a', error: `${PROMPT} ${CONTENTS}` }), { status: 403 })
  const api = createAbsencesApi({ baseUrl: () => 'https://acb.example', cookies: () => [TOKEN], fetch: (async () => answer) as typeof fetch })
  const unreachable = createAbsencesApi({ baseUrl: () => 'https://acb.example', cookies: () => [TOKEN], fetch: (async () => { throw new Error(`${TOKEN} ${PROMPT}`) }) as typeof fetch })
  const text = await printed(async () => {
    await api.get('c1')
    await unreachable.get('c1')
  })
  assert.match(text, /\[absences\] answered op=get status=403 code=\(not-a-code\)/)
  assert.match(text, /\[absences\] the server could not be reached op=get/)
  assertNothingPlanted(text)
})

test('a plugin package that could not be kept logs its package id, never the reason\'s text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-features-log-'))
  try {
    const store = createPluginPackageStore({
      dir: () => dir, userId: () => 'u1',
      fetchPackage: (async () => ({ ok: false, reason: `fatal: '/Users/m/会社/${PRIVATE_FOLDER}' ${CONTENTS} ${TOKEN}` })) as never,
    })
    const text = await printed(() => store.sync('c1', [{ id: 'cost-sheet', version: '1.0.0', fingerprint: 'f'.repeat(64), use: 'current' }]))
    assert.match(text, /\[plugins\] not kept plugin=cost-sheet:1\.0\.0$/m)
    assertNothingPlanted(text)
    assert.ok(!text.includes(dir), text)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a browser session that could not be removed logs the error\'s kind, never its path', { skip: process.getuid?.() === 0 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-features-log-'))
  const locked = path.join(dir, 'Partitions', `acb-browser-${PRIVATE_FOLDER}`)
  let writable = () => {}
  try {
    fs.mkdirSync(path.join(locked, 'inner'), { recursive: true })
    fs.writeFileSync(path.join(locked, 'inner', 'a'), CONTENTS)
    writable = readOnly(path.join(locked, 'inner'))
    const text = await printed(() => removeLeftoverBrowserPartitions(dir))
    assert.match(text, /\[browser\] a stored browser session could not be removed error=Error,code=E[A-Z]+/)
    assertNothingPlanted(text)
    assert.ok(!text.includes(dir), text)
  } finally {
    writable()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
