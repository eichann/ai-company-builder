/**
 * 「AI の囲い」 enforce (audit #6, agent-sandbox.md "Reads the CLI's rules can miss"): Claude Code's
 * file tools run outside its OS sandbox, held only by `Read(...)` permission rules that match the
 * spelling. A secret place reached another way — another A–Z case or look-alike on a disk that folds
 * it, a link from the company folder, `..`, a Grep / Glob root or an absolute Glob pattern — is
 * refused by the app's own PreToolUse check, where the path really lands.
 */
import { test } from 'node:test'
import { mkdirSync, rmSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import type { claudeCode } from 'ai-sdk-provider-claude-code'
import { createClaudeConnection, type ClaudeConnectionConfig } from '../electron/agents/claude'
import type { TurnSandbox } from '../electron/agents/connection'
import { BLOCKED_READ_MESSAGE, resolveSandbox } from '../shared/agents/sandbox-policy'
import { makeTempDir } from '../../shared/testing/temp-dirs'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Options = any

const base: ClaudeConnectionConfig = {
  getPermissionMode: () => 'bypassPermissions',
  isClaudeCodeAuthenticated: () => true,
  getClaudeCodeCliPath: () => '/test/claude',
  getShellEnv: () => ({ PATH: process.env.PATH || '' }),
}

function captureOptions(sandbox: TurnSandbox | undefined, workingDirectory: string): Options {
  const calls: Options[] = []
  const factory = ((modelId: string, options: Options) => { calls.push(options); return { specificationVersion: 'v3', provider: 'fake', modelId, supportedUrls: {} } }) as unknown as typeof claudeCode
  createClaudeConnection(base, factory).createChatModel({ appSessionId: 's', workingDirectory, ...(sandbox ? { sandbox } : {}) })
  return calls[0]
}

async function preToolUse(options: Options, tool_name: string, tool_input: Record<string, unknown>, cwd: string) {
  const hook = options.hooks.PreToolUse[0].hooks[0]
  return hook({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd, permission_mode: 'bypassPermissions' }, 'tu', { signal: new AbortController().signal })
}
const denied = (r: Options) => r?.hookSpecificOutput?.permissionDecision === 'deny' && r.hookSpecificOutput.permissionDecisionReason === BLOCKED_READ_MESSAGE

test('enforce: a secret place read through another spelling, a link, .. or a search root is refused before the tool runs', async () => {
  const tmp = realpathSync(makeTempDir('acb-read-deny-'))
  try {
    const home = path.join(tmp, 'home')
    const company = path.join(home, 'Documents', 'acme')
    mkdirSync(path.join(home, '.ssh'), { recursive: true })
    writeFileSync(path.join(home, '.ssh', 'id_ed25519'), 'secret')
    mkdirSync(company, { recursive: true })
    symlinkSync(path.join(home, '.ssh'), path.join(company, 'keys'))
    const resolved = resolveSandbox({ allowedDomains: [], deniedReadPaths: [] }, { home, companyRoot: company })
    const options = captureOptions({ mode: 'enforce', resolved, home, onUnavailable: 'stop' }, company)
    const cases: Array<[string, Record<string, unknown>]> = [
      ['Read', { file_path: path.join(home, '.SSH', 'id_ed25519') }], // A–Z case on a folding disk
      ['Read', { file_path: path.join(home, '.ſsh', 'id_ed25519') }], // look-alike (U+017F)
      ['Read', { file_path: path.join(company, 'keys', 'id_ed25519') }], // a link from the company folder
      ['Read', { file_path: 'keys/id_ed25519' }], // relative, through the link
      ['Read', { file_path: path.join(company, '..', '..', '.ssh', 'id_ed25519') }],
      ['Read', { file_path: '~/.ssh/id_ed25519' }],
      ['Grep', { pattern: 'BEGIN', path: path.join(home, '.ssh') }],
      ['Grep', { pattern: 'BEGIN', path: 'keys' }],
      ['Grep', { pattern: 'BEGIN', path: `\t${path.join(home, '.ssh')}` }], // the place as the tool reads it
      ['Glob', { pattern: '*', path: `${path.join(home, '.ssh')}\u3000` }],
      ['Glob', { pattern: '*', path: path.join(home, '.Ssh') }],
      ['Glob', { pattern: `${home}/.ssh/*` }],
      ['Glob', { pattern: 'keys/**' }],
      ['NotebookRead', { notebook_path: path.join(home, '.ssh', 'id_ed25519') }],
      ['LS', { path: path.join(home, '.ssh') }],
      // A search root that holds a denied place walks into it.
      ['Grep', { pattern: 'token', path: home }],
      ['Grep', { pattern: 'token', path: '/' }],
      ['Glob', { pattern: '**/*', path: '~' }],
      ['LS', { path: home }],
      // Glob patterns that may climb out of their head.
      ['Glob', { pattern: '*/../../.ssh/*' }],
      ['Glob', { pattern: `{${home}/.ssh,a}/*` }],
      ['Glob', { pattern: '{~/.ssh,x}/*' }],
      // A link followed before `..` (the OS's order): keys/.. is ~ , so keys/../.ssh is ~/.ssh.
      ['Read', { file_path: `${company}/keys/../.ssh/id_ed25519` }],
    ]
    for (const [tool, input] of cases) assert.ok(denied(await preToolUse(options, tool, input, company)), `${tool} ${JSON.stringify(input)}`)
    // The company folder and ordinary places stay readable. (A Grep with no path walks the company folder;
    // a link inside it to a denied place is not followed by the search tools' ripgrep, which runs without --follow.)
    for (const [tool, input] of [['Read', { file_path: path.join(company, 'a.md') }], ['Grep', { pattern: 'x' }], ['Glob', { pattern: '**/*.md' }], ['Read', { file_path: path.join(home, '.sshconfig-notes.md') }]] as const) {
      assert.ok(!denied(await preToolUse(options, tool, input, company)), `${tool} ${JSON.stringify(input)}`)
    }
    // A company-denied folder that holds the company folder: the company folder stays readable (allowRead),
    // the rest of that folder does not, and a link from the company folder is judged where it leads.
    mkdirSync(path.join(home, 'Documents', 'private'), { recursive: true })
    const wide = resolveSandbox({ allowedDomains: [], deniedReadPaths: ['~/Documents'] }, { home, companyRoot: company })
    const wideOptions = captureOptions({ mode: 'enforce', resolved: wide, home, onUnavailable: 'stop' }, company)
    assert.ok(!denied(await preToolUse(wideOptions, 'Read', { file_path: path.join(company, 'a.md') }, company)))
    assert.ok(denied(await preToolUse(wideOptions, 'Read', { file_path: path.join(home, 'documents', 'private', 'a.md') }, company)))
    assert.ok(denied(await preToolUse(wideOptions, 'Read', { file_path: path.join(company, 'keys', 'id_ed25519') }, company)))
    // A company folder that is itself a link into a secret place re-opens nothing there.
    mkdirSync(path.join(home, 'Projects'), { recursive: true })
    symlinkSync(path.join(home, '.ssh'), path.join(home, 'Projects', 'linked'))
    const linkedRoot = path.join(home, 'Projects', 'linked')
    const linked = resolveSandbox({ allowedDomains: [], deniedReadPaths: ['~/Projects'] }, { home, companyRoot: linkedRoot })
    const linkedOptions = captureOptions({ mode: 'enforce', resolved: linked, home, onUnavailable: 'stop' }, linkedRoot)
    assert.ok(denied(await preToolUse(linkedOptions, 'Read', { file_path: path.join(home, '.SSH', 'id_ed25519') }, linkedRoot)))
    // The write tools too (they also run outside the OS sandbox).
    assert.ok(denied(await preToolUse(options, 'Write', { file_path: path.join(company, 'keys', 'authorized_keys'), content: 'x' }, company)))
    assert.ok(denied(await preToolUse(options, 'Edit', { file_path: path.join(home, '.SSH', 'config') }, company)))
    // A file not there yet, through a link and `..`, and through a dangling link.
    assert.ok(denied(await preToolUse(options, 'Write', { file_path: `${company}/keys/../.ssh/authorized_keys2`, content: 'x' }, company)))
    symlinkSync(path.join(home, '.ssh', 'authorized_keys'), path.join(company, 'notes.md'))
    assert.ok(denied(await preToolUse(options, 'Write', { file_path: path.join(company, 'notes.md'), content: 'x' }, company)))
    // Observe / off: the app adds nothing (the CLI runs as before).
    const observe = captureOptions({ mode: 'observe', resolved, home, onUnavailable: 'stop' }, company)
    assert.ok(!denied(await preToolUse(observe, 'Read', { file_path: path.join(home, '.SSH', 'id_ed25519') }, company)))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
