// What this computer can do is one answer (electron/os-abilities.ts), and every door that needs it asks before it starts anything.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { osAbilities } from '../electron/os-abilities'
import { createCodexConnection, getCodexStatus } from '../electron/agents/codex'
import { generateCodexText } from '../electron/agents/codex-text'
import { writeCodexHandoff } from '../electron/handoff/codex'
import { CODEX_WINDOWS_UNSUPPORTED } from '../shared/agent'
import { CLAUDE_NEVER_GIVEN_TOOLS, CLAUDE_READ_ONLY_TOOLS, CLAUDE_TOOLS_OF_SH, createClaudeConnection } from '../electron/agents/claude'
import { createFileSystemTools, NO_COMMANDS_HERE } from '../electron/chat-tools'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

async function on<T>(platform: string, work: () => Promise<T>): Promise<T> {
  const own = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...own, value: platform })
  try { return await work() } finally { Object.defineProperty(process, 'platform', own) }
}

test('what each system can do today', () => {
  assert.deepEqual(osAbilities('darwin'), { enclosesCommands: true, runsCodex: true, commandsRunInShAlone: true, recognizesSpeech: true, keepsWindowBehind: true, drawsDocuments: true, editsByCommand: true })
  assert.deepEqual(osAbilities('linux'), { enclosesCommands: true, runsCodex: true, commandsRunInShAlone: true, recognizesSpeech: false, keepsWindowBehind: false, drawsDocuments: false, editsByCommand: false })
  assert.deepEqual(osAbilities('win32'), { enclosesCommands: false, runsCodex: false, commandsRunInShAlone: false, recognizesSpeech: false, keepsWindowBehind: false, drawsDocuments: false, editsByCommand: false })
})

test('where Codex cannot run, every way to it says so and starts nothing', async () => {
  let started = 0
  const start = (): never => { started++; throw new Error('started') }
  const connection = createCodexConnection({ getShellEnv: () => ({}) } as unknown as Parameters<typeof createCodexConnection>[0], start, async () => { started++; return null as never })
  await on('win32', async () => {
    assert.equal(connection.authenticationError(), CODEX_WINDOWS_UNSUPPORTED)
    assert.equal((await getCodexStatus({}, undefined, async () => { started++; return null as never })).unsupported, true)
    const model = connection.createChatModel({ modelId: 'm' }) as unknown as { doStream(o: object): Promise<unknown> }
    const said = (why: Error) => why.message === CODEX_WINDOWS_UNSUPPORTED
    await assert.rejects(model.doStream({ prompt: [] }), said)
    await assert.rejects(generateCodexText({ signal: new AbortController().signal } as Parameters<typeof generateCodexText>[0], start), said)
    await assert.rejects(writeCodexHandoff({ input: {}, signal: new AbortController().signal } as unknown as Parameters<typeof writeCodexHandoff>[0], start), said)
  })
  assert.equal(started, 0)
  assert.equal(await on('darwin', async () => connection.authenticationError()), undefined)
})

test('where a command may run in another shell, Claude Code has only the tools the guards read, a newer CLI\'s unknown one refused too', async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the factory's options are inspected loosely
  let options: any
  const factory = ((_model: string, given: unknown) => { options = given; return {} }) as unknown as Parameters<typeof createClaudeConnection>[1]
  const connection = createClaudeConnection({ getPermissionMode: () => 'bypassPermissions', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', getShellEnv: () => ({}) }, factory)
  const answer = async (tool_name: string, tool_input: object = {}) => (await options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: tool_name, cwd: '/co' })).hookSpecificOutput
  const refused = async (tool_name: string, tool_input: object = {}) => (await answer(tool_name, tool_input))?.permissionDecision === 'deny'
  const words = async () => Promise.all([...CLAUDE_NEVER_GIVEN_TOOLS, 'PowerShell'].map(async name => (await answer(name, { command: 'ls' }))?.permissionDecisionReason))

  await on('win32', async () => { connection.createChatModel({ workingDirectory: '/co', standingInstructions: 'x' }) })
  assert.match(options.systemPrompt.append, /^x\n\n.*Git for Windows/s, 'without Bash the member is told why, and what to do')
  assert.deepEqual(options.tools, CLAUDE_TOOLS_OF_SH)
  for (const name of ['PowerShell', 'Monitor']) assert.ok(!CLAUDE_TOOLS_OF_SH.includes(name), name)
  for (const name of ['PowerShell', 'Monitor', 'ToolOfTomorrow']) assert.equal(await refused(name), true, name)
  const saidOnWindows = await words()
  assert.equal(await refused('Bash', { command: 'ls' }), false)
  assert.equal(await refused('SubagentHandback', { message: 'x' }), false, 'a sub-agent\'s report arrives')
  assert.equal(await refused('mcp__acb_records__list', {}), false, 'an app\'s or a member\'s own server is not a built-in tool')
  await on('win32', async () => { connection.createChatModel({ workingDirectory: '/co', standingInstructions: 'x', ownTools: 'read' }) })
  assert.deepEqual(options.tools.slice(0, CLAUDE_READ_ONLY_TOOLS.length), CLAUDE_READ_ONLY_TOOLS)
  assert.ok(!options.tools.includes('Bash') && !options.tools.includes('Write'), 'a narrower turn stays narrower')
  assert.equal(options.systemPrompt.append, 'x', 'a turn that is not given Bash is not told that Git is missing')
  await on('win32', async () => { connection.createChatModel({ workingDirectory: '/co', standingInstructions: 'x', ownTools: 'files' }) })
  assert.ok(!options.tools.includes('Bash') && options.tools.includes('Write'))
  assert.equal(options.systemPrompt.append, 'x', '…nor one that only writes files')

  await on('darwin', async () => { connection.createChatModel({ workingDirectory: '/co', standingInstructions: 'x' }) })
  assert.equal(options.systemPrompt.append, 'x')
  assert.equal('tools' in options, false, 'a Mac as before')
  assert.equal(await refused('ToolOfTomorrow'), false)
  assert.deepEqual(saidOnWindows, await words(), 'a tool no turn is given is refused in the same words on both')
})

test('…and an API key\'s consultation runs no command, says so, and still reads and writes files', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-abilities-')))
  try {
    let asked = 0
    const tools = createFileSystemTools(dir, async () => { asked++; return { approved: true } })
    const call = { toolCallId: 'c', messages: [] }
    assert.match(tools.executeCommand.description!, process.platform === 'win32' ? /Not available/ : /^Execute a shell command/)
    assert.match(await on('win32', async () => createFileSystemTools(dir).executeCommand.description!), /^Not available on this PC/)
    const run = async () => tools.executeCommand.execute!({ command: 'echo hi > made.txt' }, call)
    await assert.rejects(on('win32', run), (why: Error) => why.message === NO_COMMANDS_HERE)
    assert.deepEqual([asked, fs.readdirSync(dir)], [0, []], 'nobody is asked for what cannot run')
    if (process.platform !== 'win32') { await run(); assert.deepEqual(fs.readdirSync(dir), ['made.txt']) }
    await on('win32', async () => tools.writeFile.execute!({ path: 'a.md', content: 'x' }, call))
    assert.equal(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'), 'x')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
