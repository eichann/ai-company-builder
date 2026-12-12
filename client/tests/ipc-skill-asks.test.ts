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
import { verifySkillShareFiles, SKILL_ASK_LINKED, SKILL_ASK_NOT_A_PLACE, SKILL_PLACE_LINKED, SKILL_PLACE_MISMATCH } from '../shared/skill-asks.ts'
import { approvalPayloadCanonical, skillSharePayload } from '../../shared/core/approvals.ts'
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

/**
 * The files the server hands the approver for this approval, and the hash the card showed — the server's own
 * construction (`tamper` changes one thing after the hash was made).
 */
function served(approvalId: string, files: Record<string, string>, tamper?: (d: Record<string, unknown>) => void, state: 'pending' | 'approved' = 'pending') {
  const list = Object.entries(files).map(([p, text]) => ({ path: p, sha256: sha(text), base64: Buffer.from(text).toString('base64') }))
  const version = shelfVersionOf(list, sha)
  const payload = skillSharePayload({ place: '営業部', name: 'visit', version, files: list.map(f => ({ ...f, size: Buffer.from(f.base64, 'base64').length })) })
  const hash = `sha256:${sha(approvalPayloadCanonical(payload))}`
  const data: Record<string, unknown> = { approvalId, hash, state, place: '営業部', name: 'visit', version, files: list }
  tamper?.(data)
  return { data, hash }
}

test('verifySkillShareFiles computes the approval hash again from the bytes and the place: only the card\'s hash passes', () => {
  const two = { 'SKILL.md': 's', 'scripts/a.py': 'p' }
  const ok = served('approval-abc123', two)
  const shown = { approvalId: 'approval-abc123', hash: ok.hash }
  const b64 = (t: string) => new Uint8Array(Buffer.from(t, 'base64'))
  assert.equal(verifySkillShareFiles(ok.data, shown, sha, b64).ok, true)
  // Other bytes with their own sha256 and version made consistent — the answer cannot vouch for itself.
  const swapped = served('approval-abc123', { 'SKILL.md': 's', 'scripts/a.py': 'evil' })
  const bad: Array<[string, unknown]> = [
    ['other bytes, consistently hashed', swapped.data],
    ['another place', served('approval-abc123', two, d => { d.place = '経理部' }).data],
    ['the company instead of the place', served('approval-abc123', two, d => { d.place = null }).data],
    ['another name', served('approval-abc123', two, d => { d.name = 'other' }).data],
    ['another approval', served('approval-abc123', two, d => { d.approvalId = 'approval-other1' }).data],
    ['another version', served('approval-abc123', two, d => { d.version = 'f'.repeat(64) }).data],
    ['a claimed sha256 that is not the bytes\'', served('approval-abc123', two, d => { (d.files as Array<{ base64: string }>)[1].base64 = Buffer.from('changed').toString('base64') }).data],
    ['a climbing path', served('approval-abc123', two, d => { (d.files as Array<{ path: string }>)[1].path = '../x.py' }).data],
    ['no SKILL.md', served('approval-abc123', two, d => { d.files = (d.files as Array<{ path: string }>).filter(f => f.path !== 'SKILL.md') }).data],
    ['no state', served('approval-abc123', two, d => { delete d.state }).data],
  ]
  for (const [what, data] of bad) assert.equal(verifySkillShareFiles(data, shown, sha, b64).ok, false, what)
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

/** The server's side of 「承認して置く」 for one approval: the files, the approve and the placed routes, counted. */
function serve(id: string, approvalId: string, files: Record<string, string>, opts: { tamper?: (d: Record<string, unknown>) => void; state?: 'pending' | 'approved' } = {}) {
  const s = served(approvalId, files, opts.tamper, opts.state)
  const sent = { approved: [] as Array<Record<string, unknown>>, placed: [] as Array<Record<string, unknown>>, plainApprove: 0 }
  h.server.on('GET', `/api/companies/${id}/skill-asks/${approvalId}/files`, { json: { success: true, data: s.data } })
  h.server.on('POST', `/api/companies/${id}/skill-asks/${approvalId}/approve`, req => { sent.approved.push(JSON.parse(req.body!)); return { json: { success: true, data: { approval: { state: 'approved' } } } } })
  h.server.on('GET', `/api/companies/${id}/skill-asks/${approvalId}/may-place`, { json: { success: true, data: { mayPlace: true } } })
  h.server.on('POST', `/api/companies/${id}/skill-asks/${approvalId}/placed`, req => { sent.placed.push(JSON.parse(req.body!)); return { json: { success: true, data: { already: false } } } })
  h.server.on('POST', `/api/companies/${id}/approvals/${approvalId}/approve`, () => { sent.plainApprove++; return { status: 409, json: { success: false, error: 'x', code: 'SKILL_ASK_NEEDS_APP' } } })
  return { hash: s.hash, sent }
}

test('「承認して置く」 places exactly the approved files, keeps what stood there in .backups, tells the server it is placed', async () => {
  const root = await company('place-ok')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'the requester\'s old copy', '営業部/.claude/skills/visit/stale.md': 'gone after' })
  setLocalPrivateSkill(root, '営業部/.claude/skills/visit/', true)
  const files = { 'SKILL.md': '---\nname: visit\n---\n本文\n', 'scripts/a.py': 'print(1)\n' }
  const { hash, sent } = serve('place-ok', 'approval-ok0001', files)
  assert.deepEqual(await h.invoke('skillAsk:place', root, 'approval-ok0001', hash, '中身を確かめました'), { success: true })
  assert.deepEqual(sent.approved, [{ hash, reason: '中身を確かめました' }])
  assert.equal(sent.plainApprove, 0)
  // Placed is the server's to keep (never placed again from this request).
  assert.deepEqual(sent.placed, [{ hash }])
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
  // Swapped bytes whose sha256 and version the answer made consistent: only the recomputed hash tells.
  const shown = served('approval-bad001', files).hash
  const swapped = serve('place-bad', 'approval-bad001', { 'SKILL.md': 'swapped', 'a.md': 'a' })
  assert.deepEqual(await h.invoke('skillAsk:place', root, 'approval-bad001', shown, 'ok'), { success: false, error: SKILL_PLACE_MISMATCH, approved: false })
  // Another place than the card showed: the same.
  const elsewhere = serve('place-bad', 'approval-bad002', files, { tamper: d => { d.place = '経理部' } })
  writeFiles(root, { '経理部/README.md': 'r' })
  assert.equal((await h.invoke<{ error: string }>('skillAsk:place', root, 'approval-bad002', elsewhere.hash, 'ok')).error, SKILL_PLACE_MISMATCH)
  for (const sent of [swapped.sent, elsewhere.sent]) assert.deepEqual([sent.approved.length, sent.placed.length], [0, 0])
  assert.equal(fs.readFileSync(path.join(root, '営業部/.claude/skills/visit/SKILL.md'), 'utf-8'), 'mine')
  assert.equal(fs.existsSync(path.join(root, '経理部/.claude')), false)
  assert.equal(fs.existsSync(path.join(root, '.backups')), false)
})

test('「もう一度置く」 (approved, not placed) places again without approving twice', async () => {
  const root = await company('place-again')
  const { hash, sent } = serve('place-again', 'approval-ag0001', { 'SKILL.md': 'again' }, { state: 'approved' })
  assert.deepEqual(await h.invoke('skillAsk:place', root, 'approval-ag0001', hash, 'ok'), { success: true })
  assert.equal(sent.approved.length, 0)
  assert.deepEqual(sent.placed, [{ hash }])
  assert.equal(fs.readFileSync(path.join(root, '営業部/.claude/skills/visit/SKILL.md'), 'utf-8'), 'again')
})

test('「承認して置く」 refused by the server (placed, or a newer one approved) writes nothing', async () => {
  const root = await company('place-done')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'newer, placed' })
  h.server.on('GET', '/api/companies/place-done/skill-asks/approval-dn0001/files', { status: 409, json: { success: false, error: 'この Skill には、あとから頼まれた別の中身が承認されています。この中身は置きません。', code: 'SKILL_ASK_SUPERSEDED' } })
  const r = await h.invoke<{ success: boolean; code: string }>('skillAsk:place', root, 'approval-dn0001', `sha256:${'a'.repeat(64)}`, 'ok')
  assert.deepEqual([r.success, r.code], [false, 'SKILL_ASK_SUPERSEDED'])
  assert.equal(fs.readFileSync(path.join(root, '営業部/.claude/skills/visit/SKILL.md'), 'utf-8'), 'newer, placed')
  assert.equal(fs.existsSync(path.join(root, '.backups')), false)
})

test('「承認して置く」 never writes through a link: .backups, .claude or skills a link → refused, nothing approved or written', async () => {
  const outside = h.companyDir('place-link-outside')
  fs.mkdirSync(outside, { recursive: true })
  const cases: Array<[string, (root: string) => void]> = [
    ['.backups a link', root => fs.symlinkSync(outside, path.join(root, '.backups'))],
    ['the department\'s .claude a link', root => fs.symlinkSync(outside, path.join(root, '営業部/.claude'))],
    ['skills a link', root => { fs.mkdirSync(path.join(root, '営業部/.claude')); fs.symlinkSync(outside, path.join(root, '営業部/.claude/skills')) }],
    ['the Skill\'s folder a link', root => { fs.mkdirSync(path.join(root, '営業部/.claude/skills'), { recursive: true }); fs.symlinkSync(outside, path.join(root, '営業部/.claude/skills/visit')) }],
  ]
  let n = 0
  for (const [what, link] of cases) {
    const id = `place-link-${n++}`
    const root = await company(id)
    link(root)
    const { hash, sent } = serve(id, 'approval-ln0001', { 'SKILL.md': 'x' })
    const r = await h.invoke<{ success: boolean; error: string }>('skillAsk:place', root, 'approval-ln0001', hash, 'ok')
    assert.deepEqual([r.success, r.error], [false, SKILL_PLACE_LINKED], what)
    assert.deepEqual([sent.approved.length, sent.placed.length], [0, 0], what)
    assert.deepEqual(fs.readdirSync(outside), [], what)
  }
})

test('「承認して置く」 checks the place again after the approval went out: a link made meanwhile → nothing written', async () => {
  const root = await company('place-late-link')
  const outside = h.companyDir('place-late-link-outside')
  fs.mkdirSync(outside, { recursive: true })
  const { hash, sent } = serve('place-late-link', 'approval-lt0001', { 'SKILL.md': 'x' })
  // While the approval is on its way, the department's .claude becomes a link to elsewhere.
  h.server.on('POST', '/api/companies/place-late-link/skill-asks/approval-lt0001/approve', req => {
    sent.approved.push(JSON.parse(req.body!))
    fs.symlinkSync(outside, path.join(root, '営業部/.claude'))
    return { json: { success: true, data: { approval: { state: 'approved' } } } }
  })
  const r = await h.invoke('skillAsk:place', root, 'approval-lt0001', hash, 'ok')
  assert.deepEqual(r, { success: false, error: SKILL_PLACE_LINKED, approved: true })
  assert.equal(sent.approved.length, 1)
  assert.equal(sent.placed.length, 0)
  assert.deepEqual(fs.readdirSync(outside), [])
})

const SUPERSEDED = { success: false, error: 'この Skill には、あとから頼まれた別の中身が承認されています。この中身は置きません。', code: 'SKILL_ASK_SUPERSEDED' }

test('「承認して置く」 asks the server right before writing: a newer one approved meanwhile → nothing at the place changes', async () => {
  const root = await company('place-may')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'the newer, placed' })
  const { hash, sent } = serve('place-may', 'approval-my0001', { 'SKILL.md': 'older' })
  h.server.on('GET', '/api/companies/place-may/skill-asks/approval-my0001/may-place', { status: 409, json: SUPERSEDED })
  const r = await h.invoke<{ success: boolean; code: string; error: string }>('skillAsk:place', root, 'approval-my0001', hash, 'ok')
  assert.deepEqual([r.success, r.code, r.error], [false, 'SKILL_ASK_SUPERSEDED', SUPERSEDED.error])
  assert.equal(sent.placed.length, 0)
  assert.equal(fs.readFileSync(path.join(root, '営業部/.claude/skills/visit/SKILL.md'), 'utf-8'), 'the newer, placed')
  assert.deepEqual(fs.readdirSync(path.join(root, '.backups')).filter(n => !n.startsWith('.')), [])
})

test('「承認して置く」 refused as placed afterwards (a newer one approved at that moment): taken back, what stood there put back', async () => {
  const root = await company('place-late')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'what stood there' })
  setLocalPrivateSkill(root, '営業部/.claude/skills/visit/', true)
  const { hash } = serve('place-late', 'approval-lt0002', { 'SKILL.md': 'older content' })
  h.server.on('POST', '/api/companies/place-late/skill-asks/approval-lt0002/placed', { status: 409, json: SUPERSEDED })
  const r = await h.invoke<{ success: boolean; code: string }>('skillAsk:place', root, 'approval-lt0002', hash, 'ok')
  assert.deepEqual([r.success, r.code], [false, 'SKILL_ASK_SUPERSEDED'])
  assert.equal(fs.readFileSync(path.join(root, '営業部/.claude/skills/visit/SKILL.md'), 'utf-8'), 'what stood there')
  const taken = fs.readdirSync(path.join(root, '.backups')).filter(n => n.includes('skill_ask_superseded'))
  assert.equal(taken.length, 1)
  assert.equal(fs.readFileSync(path.join(root, '.backups', taken[0], '営業部/.claude/skills/visit/SKILL.md'), 'utf-8'), 'older content')
  // Still this PC's only: the next sync shares nothing.
  assert.deepEqual(readLocalPrivateSkills(root), ['営業部/.claude/skills/visit/'])
})

test('skillAsk:ask refuses a Skill holding a file the approver could not read, and the Skill screen says why', async () => {
  const root = await company('ask-binary')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'visit' })
  fs.writeFileSync(path.join(root, '営業部/.claude/skills/visit/logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]))
  let posts = 0
  h.server.on('POST', '/api/companies/ask-binary/skill-asks', () => { posts++; return { status: 201, json: { success: true, data: {} } } })
  h.server.on('GET', '/api/companies/ask-binary/skill-asks', { json: { success: true, data: { asks: [] } } })
  const skill = path.join(root, '営業部/.claude/skills/visit')
  const refused = await h.invoke<{ success: boolean; error: string }>('skillAsk:ask', root, skill)
  assert.equal(refused.success, false)
  assert.match(refused.error, /logo\.png/)
  assert.equal(posts, 0)
  const state = await h.invoke<{ askRefusal: string | null }>('skillAsk:state', root, skill)
  assert.match(state.askRefusal ?? '', /logo\.png/)
  fs.rmSync(path.join(root, '営業部/.claude/skills/visit/logo.png'))
  assert.equal((await h.invoke<{ askRefusal: string | null }>('skillAsk:state', root, skill)).askRefusal, null)
})

// Codex audit #12 (2026-12-13): the place and name were taken from the path as named while the files were read where a
// link led — another department's Skill (or anything in the company folder) went up as this place's, to an approver who
// may not read it there. Every step from the company folder to the Skill's folder must be a real folder.
test('skillAsk never reads a Skill through a link: the Skill\'s folder, skills or .claude a link → refused, nothing sent', { skip: process.platform === 'win32' }, async () => {
  const cases: Array<[string, (root: string) => void]> = [
    ['the Skill\'s folder a link', root => { fs.mkdirSync(path.join(root, '営業部/.claude/skills'), { recursive: true }); fs.symlinkSync(path.join(root, '経理部/.claude/skills/visit'), path.join(root, '営業部/.claude/skills/visit')) }],
    ['skills a link', root => { fs.mkdirSync(path.join(root, '営業部/.claude'), { recursive: true }); fs.symlinkSync(path.join(root, '経理部/.claude/skills'), path.join(root, '営業部/.claude/skills')) }],
    ['the department\'s .claude a link', root => fs.symlinkSync(path.join(root, '経理部/.claude'), path.join(root, '営業部/.claude'))],
  ]
  let n = 0
  for (const [what, link] of cases) {
    const id = `ask-link-${n++}`
    const root = await company(id)
    writeFiles(root, { '経理部/.claude/skills/visit/SKILL.md': '経理部だけの手順' })
    link(root)
    let posts = 0
    h.server.on('POST', `/api/companies/${id}/skill-asks`, () => { posts++; return { status: 201, json: { success: true, data: {} } } })
    h.server.on('GET', `/api/companies/${id}/skill-asks`, { json: { success: true, data: { asks: [] } } })
    const skill = path.join(root, '営業部/.claude/skills/visit')
    assert.deepEqual(await h.invoke('skillAsk:ask', root, skill), { success: false, error: SKILL_ASK_LINKED }, what)
    assert.equal(posts, 0, what)
    assert.deepEqual(await h.invoke('skillAsk:state', root, skill), { success: false, error: SKILL_ASK_LINKED }, what)
  }
})

// Codex round 1 on the fix above: the steps were checked around the read, but each file was opened by name — one
// swapped for a link (or a folder above it swapped and put back) between listing and reading sent another file's
// bytes; and a hard link has no link to see. Every file is opened bound to what was checked (verified-files.ts).
test('skillAsk:ask refuses a file swapped for a link while it is read, and a hard-linked file, sending nothing', { skip: process.platform === 'win32' }, async () => {
  const { verifiedFileHooks, HARD_LINK_MESSAGE } = await import('../electron/verified-files.ts')
  const root = await company('ask-race')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'visit', '経理部/秘密.md': '経理部だけの本文' })
  let posts = 0
  h.server.on('POST', '/api/companies/ask-race/skill-asks', () => { posts++; return { status: 201, json: { success: true, data: {} } } })
  const skill = path.join(root, '営業部/.claude/skills/visit')
  const file = path.join(skill, 'SKILL.md')
  verifiedFileHooks.beforeOpen = real => {
    if (real !== file) return // the folder's listing first: the swap is at the file's own open
    verifiedFileHooks.beforeOpen = undefined
    fs.rmSync(file)
    fs.symlinkSync(path.join(root, '経理部/秘密.md'), file)
  }
  try {
    const raced = await h.invoke<{ success: boolean }>('skillAsk:ask', root, skill)
    assert.equal(raced.success, false)
    assert.equal(posts, 0)
  } finally {
    verifiedFileHooks.beforeOpen = undefined
  }
  fs.rmSync(file)
  fs.writeFileSync(file, 'visit')
  fs.linkSync(path.join(root, '経理部/秘密.md'), path.join(skill, 'notes.md'))
  assert.deepEqual(await h.invoke('skillAsk:ask', root, skill), { success: false, error: HARD_LINK_MESSAGE })
  assert.equal(posts, 0)
  fs.rmSync(path.join(skill, 'notes.md'))
  assert.deepEqual(await h.invoke('skillAsk:ask', root, skill), { success: true })
})

// Codex round 2: the files listed and the bytes sent come from the same bound reads — a file gone or turned into a
// folder between the listing and its read fails the ask; what is sent is what was read through the opened file.
test('skillAsk:ask fails when a listed file vanishes or becomes a folder before it is read, and sends the bytes it read', { skip: process.platform === 'win32' }, async () => {
  const { verifiedFileHooks } = await import('../electron/verified-files.ts')
  const root = await company('ask-vanish')
  writeFiles(root, { '営業部/.claude/skills/visit/SKILL.md': 'visit', '営業部/.claude/skills/visit/notes.md': 'n' })
  const posted: Array<{ files: Array<{ path: string; base64: string }> }> = []
  h.server.on('POST', '/api/companies/ask-vanish/skill-asks', req => { posted.push(JSON.parse(req.body!)); return { status: 201, json: { success: true, data: {} } } })
  const skill = path.join(root, '営業部/.claude/skills/visit')
  const notes = path.join(skill, 'notes.md')
  const at = (swap: () => void) => { verifiedFileHooks.beforeOpen = real => { if (real !== notes) return; verifiedFileHooks.beforeOpen = undefined; swap() } }
  try {
    at(() => fs.rmSync(notes))
    assert.equal((await h.invoke<{ success: boolean }>('skillAsk:ask', root, skill)).success, false, 'vanished')
    fs.mkdirSync(notes)
    fs.writeFileSync(path.join(notes, 'x.md'), 'x')
    fs.rmSync(notes, { recursive: true })
    fs.writeFileSync(notes, 'n')
    at(() => { fs.rmSync(notes); fs.mkdirSync(notes) })
    assert.equal((await h.invoke<{ success: boolean }>('skillAsk:ask', root, skill)).success, false, 'became a folder')
    assert.equal(posted.length, 0)
    fs.rmSync(notes, { recursive: true })
    fs.writeFileSync(notes, 'n')
    // Changed in place before its read: the bytes sent are those read (the same file, its new bytes).
    at(() => fs.writeFileSync(notes, 'changed'))
    assert.deepEqual(await h.invoke('skillAsk:ask', root, skill), { success: true })
    const sent = posted[0].files.find(f => f.path === 'notes.md')
    assert.equal(Buffer.from(sent!.base64, 'base64').toString(), 'changed')
  } finally {
    verifiedFileHooks.beforeOpen = undefined
  }
})

test('the approval card and its list are asked with the kinds this app shows (a Skill asked to be shared)', async () => {
  let kinds: string | null = 'none'
  h.server.on('GET', '/api/companies/kinds-co/approvals/approval-kd0001', req => { kinds = req.headers.get('X-ACB-Approval-Kinds'); return { status: 404, json: { success: false, error: 'x' } } })
  await h.invoke('approvals:get', 'kinds-co', 'approval-kd0001')
  assert.equal(kinds, 'skill-share')
})
