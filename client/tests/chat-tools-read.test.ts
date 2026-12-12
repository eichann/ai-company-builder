// The API-key chat's readFile / readSkillFile (electron/chat-tools.ts) read
// only the first 50 KB of a file: a huge file in the company folder was read
// whole into the app's memory before being cut (a file over 2 GiB failed
// outright), and anything that is not a regular file is refused instead of read.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createFileSystemTools, createSkillTools } from '../electron/chat-tools'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const dir = makeTempDir('acb-chat-tools-')
after(() => fs.rmSync(dir, { recursive: true, force: true }))

type Exec = (input: { path: string }, options: { toolCallId: string; messages: [] }) => Promise<string>
const run = (t: { execute?: unknown }, p: string) => (t.execute as Exec)({ path: p }, { toolCallId: 't1', messages: [] })

test('a file larger than the app could hold is answered with its first 50 KB, at once', async () => {
  const big = path.join(dir, 'video.mov')
  fs.writeFileSync(big, 'あ'.repeat(30_000)) // 90 KB of text first
  fs.truncateSync(big, 3 * 1024 ** 3) // then 3 GiB (sparse: costs no disk)
  const tools = createFileSystemTools(dir)
  const started = Date.now()
  const text = await run(tools.readFile, 'video.mov')
  assert.ok(Date.now() - started < 2000, 'not read whole')
  assert.ok(text.endsWith('\n... (truncated)'))
  assert.ok(Buffer.byteLength(text) <= 50_000 + 20)
  assert.ok(text.startsWith('あああ'))
  // The skill tool reads the same way.
  assert.ok((await run(createSkillTools(dir).readSkillFile, 'video.mov')).endsWith('\n... (truncated)'))
})

test('a small file comes back whole, without a truncation mark', async () => {
  fs.writeFileSync(path.join(dir, 'memo.md'), '# メモ\n本文')
  assert.equal(await run(createFileSystemTools(dir).readFile, 'memo.md'), '# メモ\n本文')
})

test('something that is not a regular file is refused instead of read (a pipe would never end)', { skip: process.platform === 'win32' }, async () => {
  const fifo = path.join(dir, 'pipe')
  execFileSync('mkfifo', [fifo])
  await assert.rejects(run(createFileSystemTools(dir).readFile, 'pipe'), /Not a file/)
  fs.mkdirSync(path.join(dir, 'folder'))
  await assert.rejects(run(createFileSystemTools(dir).readFile, 'folder'), /Not a file/)
})

// Codex audit #6 (2026-12-13): the path was kept inside the working folder by name only, and the file was opened
// following links — a link in the company folder to another company's copy, a former member's, or ~ was read for the AI.
// Where a path is opened (links resolved, an ancestor's too) must stay inside this turn's company folder.
test('the file tools open nothing whose real location is outside the company folder, a link on the way or at the end', { skip: process.platform === 'win32' }, async () => {
  const base = makeTempDir('acb-chat-tools-links-')
  try {
    const company = path.join(base, 'acme')
    const other = path.join(base, 'other-company')
    fs.mkdirSync(path.join(company, '営業部/資料'), { recursive: true })
    fs.mkdirSync(path.join(company, '経理部'), { recursive: true })
    fs.mkdirSync(other, { recursive: true })
    fs.writeFileSync(path.join(other, 'secret.md'), 'よその会社の本文')
    fs.writeFileSync(path.join(company, '経理部/memo.md'), '同じ会社')
    fs.writeFileSync(path.join(company, '営業部/資料/a.md'), 'a')
    fs.symlinkSync(path.join(other, 'secret.md'), path.join(company, '営業部/link.md'))
    fs.symlinkSync(other, path.join(company, '営業部/folder-link'))
    fs.symlinkSync(path.join(company, '経理部/memo.md'), path.join(company, '営業部/same-company.md'))
    const working = path.join(company, '営業部')
    const tools = createFileSystemTools(working, undefined, undefined, undefined, undefined, undefined, { companyRoot: company })
    // A link at the end, and a link standing as an ancestor folder.
    await assert.rejects(run(tools.readFile, 'link.md'), /リンク/)
    await assert.rejects(run(tools.readFile, 'folder-link/secret.md'), /リンク/)
    await assert.rejects(run(tools.listDirectory, 'folder-link'), /リンク/)
    const write = (tools.writeFile.execute as (i: { path: string; content: string }, o: { toolCallId: string; messages: [] }) => Promise<string>)
    await assert.rejects(write({ path: 'folder-link/new.md', content: 'x' }, { toolCallId: 't', messages: [] }), /リンク/)
    assert.deepEqual(fs.readdirSync(other), ['secret.md'])
    // A link to another place of the same company folder, and plain files, still read.
    assert.equal(await run(tools.readFile, 'same-company.md'), '同じ会社')
    assert.equal(await run(tools.readFile, '資料/a.md'), 'a')
    // The working folder itself a link out of the company folder opens nothing there either.
    fs.symlinkSync(other, path.join(company, '外'))
    const linkedWorking = createFileSystemTools(path.join(company, '外'), undefined, undefined, undefined, undefined, undefined, { companyRoot: company })
    await assert.rejects(run(linkedWorking.readFile, 'secret.md'), /リンク/)
    // Without the company folder named, the working folder is the bound (a caller that names none).
    await assert.rejects(run(createFileSystemTools(working).readFile, 'link.md'), /リンク/)
    // The places the app lets this member open (allowed-roots.ts) are asked too.
    const refusedByApp = createFileSystemTools(working, undefined, undefined, undefined, undefined, undefined, { companyRoot: company, allowed: { validate: () => { throw new Error('Access denied: path is outside allowed directories') } } })
    await assert.rejects(run(refusedByApp.readFile, '資料/a.md'), /outside allowed/)
    // The Skill tool: a link in the Skill's folder, or the Skill's folder itself a link out of the company folder.
    const skill = path.join(company, '.claude/skills/visit')
    fs.mkdirSync(skill, { recursive: true })
    fs.writeFileSync(path.join(skill, 'SKILL.md'), 's')
    fs.symlinkSync(path.join(other, 'secret.md'), path.join(skill, 'ref.md'))
    const skillTools = createSkillTools(skill, undefined, undefined, { companyRoot: company })
    assert.equal(await run(skillTools.readSkillFile, 'SKILL.md'), 's')
    await assert.rejects(run(skillTools.readSkillFile, 'ref.md'), /リンク/)
    fs.symlinkSync(other, path.join(company, '.claude/skills/linked'))
    await assert.rejects(run(createSkillTools(path.join(company, '.claude/skills/linked'), undefined, undefined, { companyRoot: company }).readSkillFile, 'secret.md'), /リンク/)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})
