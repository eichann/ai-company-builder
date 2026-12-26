import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'
import { fork } from 'node:child_process'
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const size = (f: string) => { try { return fs.statSync(f).size } catch { return 0 } }
async function run(kind: string, how: 'exit' | 'SIGKILL' | 'SIGTERM') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-quit-')))
  const beats = path.join(dir, 'beats'), after = path.join(dir, 'after').replaceAll('\\', '/')
  let ended = 0; const asked: number[] = []
  const server = http.createServer((req, res) => { let body = ''; req.on('data', d => { body += d }); req.on('end', async () => {
    if (!req.url!.includes('/v1/messages') || req.url!.includes('count_tokens')) { res.writeHead(404); res.end('{}'); return }
    const j = JSON.parse(body); asked.push(ended ? Date.now() - ended : -1)
    if (kind === 'oneshot') { fs.writeFileSync(beats, '.'); await wait(5000) }
    const done = (JSON.stringify(j.messages).match(/"tool_result"/g) ?? []).length
    // First a command of 8 s, then a second one that must never run once the app is gone, then the end.
    const command = !j.tools?.some((t: { name: string }) => t.name === 'Bash') ? null : done === 0 ? `for i in $(seq 1 16); do echo x >> "${beats.replaceAll('\\', '/')}"; sleep 0.5; done` : done === 1 ? `echo later >> "${after}"` : null
    const usage = { input_tokens: 1, output_tokens: 1 }
    const ev: [string, object][] = [['message_start', { message: { id: 'm' + asked.length, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5', content: [], stop_reason: null, stop_sequence: null, usage } }],
      ['content_block_start', { index: 0, content_block: command ? { type: 'tool_use', id: 'toolu_' + done, name: 'Bash', input: {} } : { type: 'text', text: '' } }],
      ['content_block_delta', { index: 0, delta: command ? { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'trial' }) } : { type: 'text_delta', text: 'ok' } }],
      ['content_block_stop', { index: 0 }], ['message_delta', { delta: { stop_reason: command ? 'tool_use' : 'end_turn', stop_sequence: null }, usage }], ['message_stop', {}]]
    res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const [type, d] of ev) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`); res.end()
  }) })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const parent = fork(path.join(import.meta.dirname, 'zz-parent.mts'), [kind, dir, String((server.address() as { port: number }).port)], { execArgv: process.execArgv, stdio: 'ignore' })
  for (let i = 0; i < 300 && !size(beats); i++) await wait(100)
  if (!size(beats)) console.log(kind, how, 'NEVER STARTED')
  await wait(1000)
  const pid = Number(fs.readFileSync(path.join(dir, 'child.pid'), 'utf8'))
  ended = Date.now(); if (how === 'exit') parent.send('exit'); else parent.kill(how)
  let last = size(beats), lastAt = 0, childGone: number | null = null
  while (Date.now() - ended < 20_000) { await wait(100); const s = size(beats); if (s !== last) { last = s; lastAt = Date.now() - ended }; if (childGone === null && !alive(pid)) childGone = Date.now() - ended }
  console.log(JSON.stringify({ kind, how, childGoneAfterMs: childGone ?? 'still there after 20 s', commandWroteUntilMs: lastAt, askedTheModelAfterMs: asked.filter(t => t >= 0), secondCommandRan: fs.existsSync(after) }))
  if (alive(pid)) process.kill(pid, 'SIGKILL')
  server.close(); server.closeAllConnections()
}
for (const kind of process.argv.slice(2)) for (const how of ['exit', 'SIGKILL'] as const) await run(kind, how)
process.exit(0)
