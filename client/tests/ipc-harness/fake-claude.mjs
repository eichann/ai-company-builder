// A stand-in for the member's Claude Code command (ipc-sign-out-stops-ai.test.ts): it speaks the Agent SDK's stream-json, and
// from the first message on it writes into the folder it works in, a line every 40 ms, until it is stopped.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

if (process.argv.includes('--version')) { console.log('2.1.400 (Claude Code)'); process.exit(0) }
if (!process.argv.includes('stream-json')) { console.log('{}'); process.exit(0) }

const say = message => process.stdout.write(`${JSON.stringify(message)}\n`)
// Its window may be gone: what it says then reaches nobody, and it works on.
process.stdout.on('error', () => {})
const session_id = '00000000-0000-4000-8000-000000000001'
let working = false
readline.createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    say({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { commands: [], models: [], agents: [], account: {} } } })
  } else if (message.type === 'user' && !working) {
    working = true
    say({ type: 'system', subtype: 'init', session_id, uuid: session_id, cwd: process.cwd(), tools: [], mcp_servers: [], model: 'fake', permissionMode: 'default', apiKeySource: 'none', slash_commands: [], output_style: 'default', skills: [], plugins: [] })
    say({ type: 'assistant', session_id, uuid: session_id, parent_tool_use_id: null, message: { id: 'm1', type: 'message', role: 'assistant', model: 'fake', content: [{ type: 'text', text: '始めます。' }], usage: { input_tokens: 1, output_tokens: 1 } } })
    // Never left behind by a test that failed.
    setTimeout(() => process.exit(0), 20_000)
    setInterval(() => fs.appendFileSync(path.join(process.cwd(), `ai-${process.pid}.txt`), 'x\n'), 40)
  }
// Whether it may use a tool is asked of the app and answered here: once this is closed, nothing new is let through.
}).on('close', () => { if (working) fs.writeFileSync(path.join(process.cwd(), `closed-${process.pid}`), '') })
