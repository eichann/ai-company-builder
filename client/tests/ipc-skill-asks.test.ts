// 「管理する人に頼む」 through the real main.ts (approvals.md "Skills asked to be shared"): what the Skill screen is told,
// what goes up when asking, and 「承認して置く」 — exactly the files the hash fixed, checked before anything is sent or
// written, a Skill already at the place kept in .backups, the local private mark taken off. The server's side:
// server/tests/integration/skill-asks.test.ts.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { loadMain, writeFiles, SERVER_URL, type MainHarness } from './ipc-harness/main-harness.ts'
import { shelfVersionOf } from '../shared/skill-shelf.ts'
import { verifySkillShareFiles, SKILL_ASK_NOT_A_PLACE, SKILL_PLACE_MISMATCH } from '../shared/skill-asks.ts'
import { readLocalPrivateSkills, setLocalPrivateSkill } from '../electron/sync/local-ignores.ts'
import { SHELF_NOT_HERE_MESSAGE } from '../shared/skill-shelf.ts'

let h: MainHarness
before(async () => {
  h = await loadMain()
  await h.startApp()
  h.server.on('POST', '/api/auth/sign-in/email', { json: { user: { id: 'u1' } }, headers: { 'Set-Cookie': 'better-auth.session_token=t.s; Path=/' } })
  h.server.on('GET', '/api/me', { json: { success: true, data: { id: 'u1', email: 'me@example.com', name: 'me' } } })
  await h.invoke('auth:signIn', 'me@example.com', 'right', SERVER_URL)
  await h.invoke('auth:getSession')
})
after(() => h.shutdown())

const sha = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
const HASH = `sha256:${'a'.repeat(64)}`

/** A company folder with the shared folder: a checkout with its private-folder cache (what tells main its company). */
async function company(id: string, skillEditing: { everywhere: boolean; folders: string[] } = { everywhere: false, folders: [] }) {
  const root = h.companyDir(id)
  await h.invoke('fs:registerAllowedRoot', root)
  writeFiles(root, {
    '.git/acb-private-scopes.json': JSON.stringify({ companyId: id, version: '1', fetchedAt: '', scopes: [] }),
    '.git/info/exclude': '',
    '営業部/README.md': 'r',
  })
  h.server.on('GET', `/api/companies/${id}/me/capabilities`, { json: { success: true, data: { role: 'member', managedDepartmentFolders: [], skillEditing } } })
  return root
}

/** The files the server hands the approver for this approval (`tamper` changes one thing after the hash). */
function served(approvalId: string, files: Record<string, string>, tamper?: (d: Record<string, unknown>) => void) {
  const list = Object.entries(files).map(([p, text]) => ({ path: p, sha256: sha(text), base64: Buffer.from(text).toString('base64') }))
  const data: Record<string, unknown> = { approvalId, hash: HASH, place: '営業部', name: 'visit', version: shelfVersionOf(list, sha), files: list }
  tamper?.(data)
  return data
}

test('verifySkillShareFiles takes only the files of the hash shown, each its sha256, the listing its version', () => {
  const ok = served('approval-abc123', { 'SKILL.md': 's', 'scripts/a.py': 'p' })
  const shown = { approvalId: 'approval-abc123', hash: HASH }
  const b64 = (t: string) => new Uint8Array(Buffer.from(t, 'base64'))
  assert.equal(verifySkillShareFiles(ok, shown, sha, b64).ok, true)
  const bad: Array<[string, (d: Record<string, unknown>) => void]> = [
    ['another hash', d => { d.hash = `sha256:${'b'.repeat(64)}` }],
    ['another approval', d => { d.approvalId = 'approval-other1' }],
    ['another version', d => { d.version = 'f'.repeat(64) }],
    ['a file\'s bytes', d => { (d.files as Array<{ base64: string }>)[1].base64 = Buffer.from('changed').toString('base64') }],
    ['a climbing path', d => { (d.files as Array<{ path: string }>)[1].path = '../x.py' }],
    ['no SKILL.md', d => { d.files = (d.files as Array<{ path: string }>).filter(f => f.path !== 'SKILL.md') }],
  ]
  for (const [what, tamper] of bad) assert.equal(verifySkillShareFiles(served('approval-abc123', { 'SKILL.md': 's', 'scripts/a.py': 'p' }, tamper), shown, sha, b64).ok, false, what)
})

test('skillAsk:state: may this member share it here, their request, and whether they changed it since asking', async () => {
  const root = await company('ask-state')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'v1' })
  const skill = path.join(root, '営業部/.claude/skills/visit')
  const asks = [{ approvalId: 'approval-st0001', place: '営業部', name: 'visit', version: shelfVersionOf([{ path: 'SKILL.md', sha256: sha('v1') }], sha), state: 'pending', reason: null, at: '2026-12-12T00:00:00Z' }]
  h.server.on('GET', '/api/companies/ask-state/skill-asks', { json: { success: true, data: { asks } } })
  type State = { success: true; mayShare: boolean; place: string | null; ask: unknown; changedSince: boolean }
  const first = await h.invoke<State>('skillAsk:state', root, skill)
  assert.equal(first.mayShare, false)
  assert.equal(first.place, '営業部')
  assert.deepEqual(first.ask, asks[0])
  assert.equal(first.changedSince, false)
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'v2' })
  assert.equal((await h.invoke<State>('skillAsk:state', root, skill)).changedSince, true)
  // A Skill deeper than a department's top is not a place that takes it.
  writeFiles(root, { '営業部/チーム/.claude/skills/deep/SKILL.md': 'd' })
  assert.deepEqual(await h.invoke('skillAsk:state', root, path.join(root, '営業部/チーム/.claude/skills/deep')), { success: false, error: SKILL_ASK_NOT_A_PLACE })
})

test('skillAsk:ask sends the folder to the place\'s checker; output-like files stop it before anything goes', async () => {
  const root = await company('ask-send')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'visit', '営業部/.claude/skills/visit/scripts/a.py': 'p' })
  const posted: Array<Record<string, unknown>> = []
  h.server.on('POST', '/api/companies/ask-send/skill-asks', req => { posted.push(JSON.parse(req.body!)); return { status: 201, json: { success: true, data: {} } } })
  const skill = path.join(root, '営業部/.claude/skills/visit')
  assert.deepEqual(await h.invoke('skillAsk:ask', root, skill), { success: true })
  assert.equal(posted.length, 1)
  assert.equal(posted[0].place, '営業部')
  assert.equal(posted[0].name, 'visit')
  assert.deepEqual((posted[0].files as Array<{ path: string }>).map(f => f.path).sort(), ['SKILL.md', 'scripts/a.py'])
  writeFiles(root, { '営業部/.claude/skills/visit/output/report.csv': 'x' })
  const refused = await h.invoke<{ success: boolean; error: string }>('skillAsk:ask', root, skill)
  assert.equal(refused.success, false)
  assert.match(refused.error, /output\/report\.csv/)
  assert.equal(posted.length, 1)
})

test('skillAsk refuses a working folder (it asks on the Skill shelf)', async () => {
  const parent = h.companyDir('parent-none-ask')
  await h.invoke('fs:registerAllowedRoot', parent)
  h.server.on('GET', '/api/companies/none-ask', { json: { success: true, data: { id: 'none-ask', name: 'n', folderKind: 'none' } } })
  h.server.on('GET', '/api/companies/none-ask/departments', { json: { success: true, data: [] } })
  h.server.on('GET', '/api/companies/none-ask/me/skill-shelf', { json: { success: true, data: { items: [] } } })
  const folder = path.join(parent, 'none-ask')
  await h.invoke('companySetup:openWorkingFolder', folder, 'none-ask')
  writeFiles(folder, { '.claude/skills/x/SKILL.md': 'x' })
  assert.deepEqual(await h.invoke('skillAsk:ask', folder, path.join(folder, '.claude/skills/x')), { success: false, error: SHELF_NOT_HERE_MESSAGE })
})

test('「承認して置く」 places exactly the approved files, keeps what stood there in .backups and shares the folder at the next sync', async () => {
  const root = await company('place-ok')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'the requester\'s old copy', '営業部/.claude/skills/visit/stale.md': 'gone after' })
  setLocalPrivateSkill(root, '営業部/.claude/skills/visit/', true)
  const files = { 'SKILL.md': '---\nname: visit\n---\n本文\n', 'scripts/a.py': 'print(1)\n' }
  h.server.on('GET', '/api/companies/place-ok/skill-asks/approval-ok0001/files', { json: { success: true, data: served('approval-ok0001', files) } })
  h.server.on('GET', '/api/companies/place-ok/approvals/approval-ok0001', { json: { success: true, data: { approval: { state: 'pending' } } } })
  const approved: Array<Record<string, unknown>> = []
  h.server.on('POST', '/api/companies/place-ok/approvals/approval-ok0001/approve', req => { approved.push(JSON.parse(req.body!)); return { json: { success: true, data: { approval: { state: 'approved' } } } } })
  assert.deepEqual(await h.invoke('skillAsk:place', root, 'approval-ok0001', HASH, '中身を確かめました'), { success: true })
  assert.deepEqual(approved, [{ hash: HASH, reason: '中身を確かめました' }])
  const placed = path.join(root, '営業部/.claude/skills/visit')
  assert.deepEqual(fs.readdirSync(placed).sort(), ['SKILL.md', 'scripts'])
  for (const [p, text] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(placed, p), 'utf-8'), text)
  // What stood there is kept, not deleted; and the line that kept it on this PC only is gone.
  const kept = fs.readdirSync(path.join(root, '.backups')).filter(n => n.includes('skill_ask_replaced'))
  assert.equal(kept.length, 1)
  assert.equal(fs.readFileSync(path.join(root, '.backups', kept[0], '営業部/.claude/skills/visit/stale.md'), 'utf-8'), 'gone after')
  assert.deepEqual(readLocalPrivateSkills(root), [])
  assert.deepEqual(fs.readdirSync(path.join(root, '.backups')).filter(n => n.startsWith('.skill-ask-')), [])
})

test('「承認して置く」 sends nothing and writes nothing when the files are not what the card showed', async () => {
  const root = await company('place-bad')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'mine' })
  const files = { 'SKILL.md': 'approved', 'a.md': 'a' }
  h.server.on('GET', '/api/companies/place-bad/skill-asks/approval-bad001/files', { json: { success: true, data: served('approval-bad001', files, d => { (d.files as Array<{ base64: string }>)[0].base64 = Buffer.from('swapped').toString('base64') }) } })
  let approves = 0
  h.server.on('POST', '/api/companies/place-bad/approvals/approval-bad001/approve', () => { approves++; return { json: { success: true, data: {} } } })
  assert.deepEqual(await h.invoke('skillAsk:place', root, 'approval-bad001', HASH, 'ok'), { success: false, error: SKILL_PLACE_MISMATCH, approved: false })
  assert.equal(approves, 0)
  assert.equal(fs.readFileSync(path.join(root, '営業部/.claude/skills/visit/SKILL.md'), 'utf-8'), 'mine')
  assert.equal(fs.existsSync(path.join(root, '.backups')), false)
  // Another hash than the one shown: the same.
  h.server.on('GET', '/api/companies/place-bad/skill-asks/approval-bad002/files', { json: { success: true, data: served('approval-bad002', files) } })
  assert.equal((await h.invoke<{ error: string }>('skillAsk:place', root, 'approval-bad002', `sha256:${'c'.repeat(64)}`, 'ok')).error, SKILL_PLACE_MISMATCH)
  assert.equal(approves, 0)
})

test('「承認して置く」 after a placement that failed places again without approving twice', async () => {
  const root = await company('place-again')
  const files = { 'SKILL.md': 'again' }
  h.server.on('GET', '/api/companies/place-again/skill-asks/approval-ag0001/files', { json: { success: true, data: served('approval-ag0001', files) } })
  h.server.on('GET', '/api/companies/place-again/approvals/approval-ag0001', { json: { success: true, data: { approval: { state: 'approved' } } } })
  let approves = 0
  h.server.on('POST', '/api/companies/place-again/approvals/approval-ag0001/approve', () => { approves++; return { status: 409, json: { success: false, error: 'x', code: 'NOT_PENDING' } } })
  assert.deepEqual(await h.invoke('skillAsk:place', root, 'approval-ag0001', HASH, 'ok'), { success: true })
  assert.equal(approves, 0)
  assert.equal(fs.readFileSync(path.join(root, '営業部/.claude/skills/visit/SKILL.md'), 'utf-8'), 'again')
})
