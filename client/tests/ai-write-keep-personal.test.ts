// A `.personal` file is never synced (git-sync.ts `**/.personal/*`): its only copy is this PC's. So before the AI changes
// one (Claude Code's file tools and shell redirects through the PreToolUse hook, the API-key chat's writeFile), its
// current version is kept in the backup history (features/backups/ai-write-keeper.ts); when it cannot be kept, nothing
// is written. Files outside `.personal` are left to sync's history as before.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { claudeCode } from 'ai-sdk-provider-claude-code'
import { createClaudeConnection, type ClaudeConnectionConfig } from '../electron/agents/claude'
import { createFileSystemTools } from '../electron/chat-tools'
import { createAiWriteKeeper, MAX_KEEP_BYTES } from '../electron/features/backups/ai-write-keeper'
import { keepBeforePersonalWrite, notePersonalWrite, personalWriteTargets, type WriteGuard } from '../electron/write-guard'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const roots: string[] = []
after(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }) })
function company() {
  const root = fs.realpathSync(makeTempDir('acb-keep-personal-'))
  roots.push(root)
  fs.mkdirSync(path.join(root, '営業部', '.personal', '提案書'), { recursive: true })
  const proposal = path.join(root, '営業部', '.personal', '提案書', '架空商事_提案書.md')
  fs.writeFileSync(proposal, '# 架空商事さま 提案書\n本人が書いた段落\n')
  return { root, proposal }
}
const paths = { validate: (p: string) => p, add: () => {}, rootOf: () => null }
const kept = (root: string) => {
  const dir = path.join(root, '.backups')
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(d => d.endsWith('_before_ai_edit')) : []
}

function hookWith(guard: WriteGuard, approve?: () => Promise<boolean>) {
  const config: ClaudeConnectionConfig = {
    getPermissionMode: () => 'bypassPermissions',
    isClaudeCodeAuthenticated: () => true,
    getClaudeCodeCliPath: () => '/test/claude',
    getShellEnv: () => ({ PATH: '/test' }),
    ...(approve ? { requestToolApproval: async () => ({ approved: await approve() }) } : {}),
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the factory's options are inspected loosely
  let options: any
  const factory = ((_model: string, o: unknown) => { options = o; return {} as ReturnType<typeof claudeCode> }) as typeof claudeCode
  createClaudeConnection(config, factory).createChatModel({ appSessionId: 'c1', workingDirectory: guard.root, writeGuard: guard })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (input: any) => options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_use_id: 't', cwd: guard.root, ...input })
}
const guardOf = (root: string, keepBeforeWrite: (file: string) => Promise<boolean>): WriteGuard => ({ root, getAccess: () => undefined, keepBeforeWrite })

test('the AI\'s edit of a .personal file: its current version is kept in the backup history first, byte for byte', async () => {
  const { root, proposal } = company()
  const keeper = createAiWriteKeeper({ paths })
  const hook = hookWith(guardOf(root, file => keeper.keep(root, file)))
  const result = await hook({ tool_name: 'Edit', tool_input: { file_path: proposal, old_string: '本人が書いた段落', new_string: 'AI が直した段落' } })
  assert.notEqual(result?.hookSpecificOutput?.permissionDecision, 'deny')
  const [dir] = kept(root)
  assert.ok(dir, 'a backup was made')
  assert.equal(fs.readFileSync(path.join(root, '.backups', dir, '営業部', '.personal', '提案書', '架空商事_提案書.md'), 'utf8'), '# 架空商事さま 提案書\n本人が書いた段落\n')
})

test('when its current version cannot be kept, the AI\'s write is refused — the file tools, a shell redirect, and the API-key chat\'s writeFile', async () => {
  const { root, proposal } = company()
  const asked: string[] = []
  const guard = guardOf(root, async file => { asked.push(file); return false })
  const hook = hookWith(guard)
  for (const input of [
    { tool_name: 'Write', tool_input: { file_path: proposal, content: '全部書き換え' } },
    { tool_name: 'Edit', tool_input: { file_path: proposal, old_string: 'a', new_string: 'b' } },
    { tool_name: 'Bash', tool_input: { command: `echo x > '${proposal}'` } },
  ]) {
    const result = await hook(input)
    assert.equal(result.hookSpecificOutput.permissionDecision, 'deny', input.tool_name)
    assert.match(result.hookSpecificOutput.permissionDecisionReason, /残せなかった/)
  }
  const tools = createFileSystemTools(root, undefined, guard)
  type Exec = (input: { path: string; content: string }, options: { toolCallId: string; messages: [] }) => Promise<string>
  await assert.rejects((tools.writeFile.execute as unknown as Exec)({ path: proposal, content: '全部書き換え' }, { toolCallId: 't', messages: [] }), /残せなかった/)
  assert.equal(fs.readFileSync(proposal, 'utf8'), '# 架空商事さま 提案書\n本人が書いた段落\n')
  assert.equal(asked.length, 4)
})

test('outside .personal (synced, so sync keeps its history) nothing is kept here; a new file has nothing to keep', async () => {
  const { root, proposal } = company()
  const asked: string[] = []
  const guard = guardOf(root, async file => { asked.push(file); return false })
  assert.deepEqual(personalWriteTargets(guard, 'Write', { file_path: path.join(root, '営業部', '提案書.md') }), [])
  assert.deepEqual(await keepBeforePersonalWrite(guard, 'Write', { file_path: path.join(root, '営業部', '提案書.md') }), { deny: false })
  assert.deepEqual(personalWriteTargets(guard, 'Bash', { command: `cat a >> '${proposal}'` }), [proposal])
  assert.equal(asked.length, 0)
  const keeper = createAiWriteKeeper({ paths })
  assert.equal(await keeper.keep(root, path.join(root, '営業部', '.personal', '提案書', '新しい.md')), true)
  assert.deepEqual(kept(root), [])
})

test('the backups do not swell: the AI\'s own drafts in a row are not each kept, but the member\'s version always is; a file too large is refused rather than copied', async () => {
  const { root, proposal } = company()
  const keeper = createAiWriteKeeper({ paths, log: { warn: () => {} } })
  for (let i = 0; i < 5; i++) {
    assert.equal(await keeper.keep(root, proposal), true)
    fs.writeFileSync(proposal, `AI の下書き ${i}\n`)
    keeper.written(proposal)
  }
  assert.equal(kept(root).length, 1)
  // The member edits it themselves (at once): their version is kept before the AI's next write.
  fs.writeFileSync(proposal, '本人が直した版（長さも違う）\n')
  assert.equal(await keeper.keep(root, proposal), true)
  assert.equal(kept(root).length, 2)
  const big = path.join(root, '営業部', '.personal', '提案書', '動画.mov')
  fs.writeFileSync(big, 'x')
  fs.truncateSync(big, MAX_KEEP_BYTES + 1)
  assert.equal(await keeper.keep(root, big), false)
  assert.equal(kept(root).length, 2)
})

test('a write through a folder link that leads into .personal is kept too (the file on disk)', async () => {
  const { root, proposal } = company()
  fs.symlinkSync(path.join(root, '営業部', '.personal', '提案書'), path.join(root, '営業部', '作業'))
  const guard = guardOf(root, async () => false)
  const viaLink = path.join(root, '営業部', '作業', '架空商事_提案書.md')
  assert.deepEqual(personalWriteTargets(guard, 'Edit', { file_path: viaLink }), [proposal])
  assert.equal((await keepBeforePersonalWrite(guard, 'Edit', { file_path: viaLink })).deny, true)
})

test('a file that exists but cannot be read is not written (no copy, no write)', async () => {
  const { root, proposal } = company()
  const keeper = createAiWriteKeeper({ paths, keep: async () => ({ success: true, skipped: 'missing' }) })
  assert.equal(await keeper.keep(root, proposal), false)
})

test('a failure to keep is false, never a silent write', async () => {
  const { root, proposal } = company()
  const keeper = createAiWriteKeeper({ paths, keep: async () => ({ success: false, error: 'disk full' }) })
  assert.equal(await keeper.keep(root, proposal), false)
})

test('a shell command naming a .personal file (rm, mv, sed -i…) keeps it first; the API-key chat\'s commands too', async () => {
  const { root, proposal } = company()
  const guard = guardOf(root, async () => false)
  const rel = path.relative(root, proposal)
  assert.deepEqual(personalWriteTargets(guard, 'Bash', { command: `rm "${rel}"` }, root), [proposal])
  assert.deepEqual(personalWriteTargets(guard, 'Bash', { command: `sed -i '' 's/a/b/' ${rel}` }, root), [proposal])
  const tools = createFileSystemTools(root, undefined, guard)
  type Exec = (input: { command: string }, options: { toolCallId: string; messages: [] }) => Promise<string>
  await assert.rejects((tools.executeCommand.execute as unknown as Exec)({ command: `echo x > '${rel}'` }, { toolCallId: 't', messages: [] }), /残せなかった/)
  assert.equal(fs.readFileSync(proposal, 'utf8'), '# 架空商事さま 提案書\n本人が書いた段落\n')
})

test('the member saves while the AI\'s command waits for their OK: what they saved is kept before it runs', async () => {
  const { root, proposal } = company()
  const keeper = createAiWriteKeeper({ paths })
  const hook = hookWith(guardOf(root, file => keeper.keep(root, file)), async () => {
    fs.writeFileSync(proposal, '待っている間に本人が直した版\n')
    return true
  })
  const result = await hook({ tool_name: 'Bash', tool_input: { command: `rm '${proposal}'` } })
  assert.equal(result.hookSpecificOutput.permissionDecision, 'allow')
  const copies = kept(root).map(d => fs.readFileSync(path.join(root, '.backups', d, '営業部', '.personal', '提案書', '架空商事_提案書.md'), 'utf8'))
  assert.ok(copies.includes('待っている間に本人が直した版\n'), JSON.stringify(copies))
})

test('a shell command\'s end does not mark the file as the AI\'s own (it may only read while the member saves)', async () => {
  const { root, proposal } = company()
  const marked: string[] = []
  const guard: WriteGuard = { ...guardOf(root, async () => true), wroteFile: f => { marked.push(f) } }
  notePersonalWrite(guard, 'Bash', { command: `cat '${proposal}'` })
  notePersonalWrite(guard, 'Edit', { file_path: proposal })
  assert.deepEqual(marked, [proposal])
})
