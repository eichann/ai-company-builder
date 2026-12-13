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

// Codex round 1 on the fix above: a check followed by an open left a window — the file, or a folder above it, swapped
// for a link right between them was followed; and a hard link to an outside file has no link to resolve at all.
// The open is bound to what was checked (electron/verified-files.ts); `beforeOpen` swaps in that window.
test('the file tools refuse a file or folder swapped for a link between the check and the open, and hard links', { skip: process.platform === 'win32' }, async () => {
  const { verifiedFileHooks } = await import('../electron/verified-files')
  const base = makeTempDir('acb-chat-tools-race-')
  try {
    const company = path.join(base, 'acme')
    const other = path.join(base, 'other')
    fs.mkdirSync(path.join(company, '資料'), { recursive: true })
    fs.mkdirSync(other, { recursive: true })
    fs.writeFileSync(path.join(other, 'a.md'), 'よその本文')
    fs.writeFileSync(path.join(company, '資料/a.md'), 'a')
    const tools = createFileSystemTools(company, undefined, undefined, undefined, undefined, undefined, { companyRoot: company })
    const write = (p: string, content: string) => (tools.writeFile.execute as (i: { path: string; content: string }, o: { toolCallId: string; messages: [] }) => Promise<string>)({ path: p, content }, { toolCallId: 't', messages: [] })
    const once = (swap: () => void) => { verifiedFileHooks.beforeOpen = () => { verifiedFileHooks.beforeOpen = undefined; swap() } }
    const restore = () => {
      fs.rmSync(path.join(company, '資料'), { recursive: true, force: true })
      if (fs.existsSync(path.join(company, '資料-old'))) fs.renameSync(path.join(company, '資料-old'), path.join(company, '資料'))
      fs.mkdirSync(path.join(company, '資料'), { recursive: true })
      fs.writeFileSync(path.join(company, '資料/a.md'), 'a')
    }
    const swapFile = () => { fs.rmSync(path.join(company, '資料/a.md')); fs.symlinkSync(path.join(other, 'a.md'), path.join(company, '資料/a.md')) }
    const swapFolder = () => { fs.renameSync(path.join(company, '資料'), path.join(company, '資料-old')); fs.symlinkSync(other, path.join(company, '資料')) }
    for (const [what, swap] of [['the file', swapFile], ['a folder above it', swapFolder]] as const) {
      once(swap)
      await assert.rejects(run(tools.readFile, '資料/a.md'), what)
      restore()
    }
    once(swapFolder)
    await assert.rejects(run(tools.listDirectory, '資料'), 'listDirectory')
    restore()
    once(swapFolder)
    await assert.rejects(write('資料/a.md', '上書き'), 'writeFile')
    assert.equal(fs.readFileSync(path.join(other, 'a.md'), 'utf-8'), 'よその本文')
    assert.deepEqual(fs.readdirSync(other), ['a.md'])
    restore()
    // Not swapped: read and written as before.
    assert.equal(await run(tools.readFile, '資料/a.md'), 'a')
    assert.equal(await write('資料/a.md', 'b'), 'File written: 資料/a.md')
    assert.equal(fs.readFileSync(path.join(company, '資料/a.md'), 'utf-8'), 'b')
    // A hard link to an outside file: neither read nor written (the outside file keeps its bytes).
    fs.linkSync(path.join(other, 'a.md'), path.join(company, 'hard.md'))
    await assert.rejects(run(tools.readFile, 'hard.md'), /ハードリンク/)
    await assert.rejects(write('hard.md', '上書き'), /ハードリンク/)
    assert.equal(fs.readFileSync(path.join(other, 'a.md'), 'utf-8'), 'よその本文')
  } finally {
    verifiedFileHooks.beforeOpen = undefined
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('writing through a link to another place of the same company folder still writes that file', { skip: process.platform === 'win32' }, async () => {
  const company = makeTempDir('acb-chat-tools-inlink-')
  try {
    fs.mkdirSync(path.join(company, '経理部'))
    fs.writeFileSync(path.join(company, '経理部/memo.md'), 'old')
    fs.symlinkSync(path.join(company, '経理部/memo.md'), path.join(company, 'memo-link.md'))
    const tools = createFileSystemTools(company, undefined, undefined, undefined, undefined, undefined, { companyRoot: company })
    await (tools.writeFile.execute as (i: { path: string; content: string }, o: { toolCallId: string; messages: [] }) => Promise<string>)({ path: 'memo-link.md', content: 'new' }, { toolCallId: 't', messages: [] })
    assert.equal(fs.readFileSync(path.join(company, '経理部/memo.md'), 'utf-8'), 'new')
    assert.ok(fs.lstatSync(path.join(company, 'memo-link.md')).isSymbolicLink())
  } finally {
    fs.rmSync(company, { recursive: true, force: true })
  }
})

// Codex round 2: a write replaces the file by a new one renamed over it — the file's permissions (Git keeps the
// executable bit) must stay what they were, whatever the umask.
test('writeFile keeps an existing file\'s permissions (the executable bit), and a new file gets the usual ones', { skip: process.platform === 'win32' }, async () => {
  const company = makeTempDir('acb-chat-tools-mode-')
  try {
    fs.writeFileSync(path.join(company, 'run.sh'), 'echo a')
    fs.chmodSync(path.join(company, 'run.sh'), 0o775)
    const tools = createFileSystemTools(company, undefined, undefined, undefined, undefined, undefined, { companyRoot: company })
    const write = (p: string) => (tools.writeFile.execute as (i: { path: string; content: string }, o: { toolCallId: string; messages: [] }) => Promise<string>)({ path: p, content: 'echo b' }, { toolCallId: 't', messages: [] })
    await write('run.sh')
    assert.equal(fs.statSync(path.join(company, 'run.sh')).mode & 0o777, 0o775)
    assert.equal(fs.readFileSync(path.join(company, 'run.sh'), 'utf-8'), 'echo b')
    await write('new.md')
    assert.equal(fs.statSync(path.join(company, 'new.md')).mode & 0o777, 0o666 & ~process.umask())
  } finally {
    fs.rmSync(company, { recursive: true, force: true })
  }
})
