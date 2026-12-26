// Trial: the parent. argv: kind, folder, api port
import { query } from '@anthropic-ai/claude-agent-sdk'
import { startHostProcess } from '../electron/host-process'
import { agentEnv } from '../electron/agents/agent-env'
import { CLAUDE_ONESHOT_FLAGS } from '../electron/claude-oneshot'
import fs from 'node:fs'
import path from 'node:path'
const [kind, dir, port] = process.argv.slice(2)
const api = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'sk-ant-trial', CLAUDE_CONFIG_DIR: path.join(dir, 'config') }
const note = (c: { pid?: number }) => fs.writeFileSync(path.join(dir, 'child.pid'), String(c.pid))
if (kind === 'fake' || kind === 'fake-group') {
  const beat = `let n=0;setInterval(()=>{require('fs').appendFileSync(process.argv[1],'.');if(++n>300)process.exit()},100)`
  const code = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(beat)},${JSON.stringify(path.join(dir, 'beats'))}],{stdio:'ignore',detached:process.platform==='win32',windowsHide:true});${beat.replace('process.argv[1]', JSON.stringify(path.join(dir, 'child-beats')))}`
  note(startHostProcess({ command: process.execPath, args: ['-e', code], env: process.env, ownGroup: kind === 'fake-group' }))
} else if (kind === 'claude') {
  const q = query({ prompt: 'go', options: { pathToClaudeCodeExecutable: process.env.ACB_REAL_CLAUDE!, cwd: dir, env: { ...process.env, ...api }, permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true, settingSources: [],
    spawnClaudeCodeProcess: o => { const c = startHostProcess({ command: o.command, args: o.args, cwd: o.cwd, signal: o.signal, batchThroughShell: true, env: { ...agentEnv(o.env), ...api } }); note(c); c.stderr.resume(); return c as never } } })
  void (async () => { try { for await (const _ of q); } catch { /* ended */ } })()
} else if (kind === 'oneshot') {
  const c = startHostProcess({ command: process.env.ACB_REAL_CLAUDE!, args: ['-p', '--model', 'haiku', ...CLAUDE_ONESHOT_FLAGS, '--system-prompt', 'x'], cwd: dir, env: { ...agentEnv(process.env), ...api } })
  note(c); c.stdin.end('hello')
} else if (kind === 'codex') {
  fs.mkdirSync(path.join(dir, 'codex')); const c = startHostProcess({ command: process.env.ACB_REAL_CODEX!, args: ['app-server'], cwd: dir, env: { ...agentEnv(process.env), CODEX_HOME: path.join(dir, 'codex') } })
  note(c); c.stdin.write(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'trial', title: 'trial', version: '0' } } }) + '\n')
  c.stdout.on('data', () => fs.writeFileSync(path.join(dir, 'beats'), '.'))
}
process.on('message', m => { if (m === 'exit') process.exit(0) })
setInterval(() => {}, 1000)
