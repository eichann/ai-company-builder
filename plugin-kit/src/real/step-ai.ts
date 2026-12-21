/**
 * How `acb-kit run-step` meets an AI: the step's tools on a small MCP server of this machine, and the member's own
 * Claude Code started with those tools and nothing else. Tests put another `StepAi` in its place (no AI, no cost).
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StepTool } from './step-tools'

/** The name the app gives the same server, so the AI sees the same tool ids. */
export const TOOL_SERVER = 'acb_records'
const idOf = (name: string) => `mcp__${TOOL_SERVER}__${name}`

export interface StepJob { message: string; url: string; token: string; tools: string[]; model?: string; timeoutMs: number }
export interface StepAnswer {
  /** The AI's last words (shown, never judged). */
  said: string
  model: string | null
  /** Every tool it could use, as it reported them; null when it did not say. */
  had: string[] | null
  /** Why it did not run to its end. */
  stopped: string | null
}
export type StepAi = (job: StepJob) => Promise<StepAnswer>

export interface ToolDoor { url: string; token: string; close(): Promise<void> }

/** The tools over MCP (streamable HTTP, one JSON answer per request), on 127.0.0.1 and behind a token. */
export async function openToolDoor(tools: StepTool[], call: (name: string, input: unknown) => Promise<{ text: string; failed: boolean }>): Promise<ToolDoor> {
  const token = randomBytes(32).toString('base64url')
  const expected = Buffer.from(`Bearer ${token}`)
  const answer = async (method: unknown, params: Record<string, unknown>) => {
    if (method === 'initialize') return { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: TOOL_SERVER, version: '1' } }
    if (method === 'ping') return {}
    if (method === 'tools/list') return { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }
    if (method === 'tools/call') {
      const r = await call(String(params.name), params.arguments ?? {})
      return { content: [{ type: 'text', text: r.text }], isError: r.failed }
    }
    return null
  }
  const server = createServer((req, res) => {
    const given = Buffer.from(req.headers.authorization ?? '')
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) { res.writeHead(401).end(); return }
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    const parts: Buffer[] = []
    req.on('data', (d: Buffer) => parts.push(d))
    req.on('end', () => {
      void (async () => {
        const { id, method, params } = JSON.parse(Buffer.concat(parts).toString('utf8')) as { id?: unknown; method?: unknown; params?: Record<string, unknown> }
        // A notification (no id) is only taken.
        if (id === undefined) { res.writeHead(202).end(); return }
        const result = await answer(method, params ?? {})
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'no such method' } }) }))
      })().catch(() => { if (!res.headersSent) res.writeHead(400); res.end() })
    })
  })
  await new Promise<void>((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok) })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, token,
    close: () => new Promise(r => { server.close(() => r()); server.closeAllConnections() }),
  }
}

/** What Claude Code's own event lines say (`--output-format stream-json`). */
export function readClaude(lines: string[]): StepAnswer {
  const out: StepAnswer = { said: '', model: null, had: null, stopped: 'AI が最後まで動きませんでした' }
  for (const line of lines) {
    let e: Record<string, unknown>
    try { e = JSON.parse(line) as Record<string, unknown> } catch { continue }
    if (e.type === 'system' && e.subtype === 'init') {
      out.model = typeof e.model === 'string' ? e.model : null
      out.had = Array.isArray(e.tools) ? e.tools.map(String) : null
    }
    if (e.type === 'result') {
      out.said = typeof e.result === 'string' ? e.result : ''
      out.stopped = e.subtype === 'success' && e.is_error !== true ? null : `AI が途中で止まりました（${String(e.subtype)}）${out.said ? `: ${out.said.slice(0, 300)}` : ''}`
    }
  }
  return out
}

/** Stopped by a signal, the AI and its folder go with this process. */
const running = new Set<ChildProcess>()
const folders = new Set<string>()
process.on('exit', () => {
  for (const c of running) c.kill('SIGKILL')
  for (const d of folders) rmSync(d, { recursive: true, force: true })
})

/**
 * The member's own Claude Code, once: no built-in tool, none of their settings, connectors or project files (as the app
 * starts an unattended step), in an empty folder.
 */
export const claudeCode: StepAi = async job => {
  const dir = mkdtempSync(join(tmpdir(), 'acb-kit-step-'))
  folders.add(dir)
  try {
    const cwd = join(dir, 'empty')
    const config = join(dir, 'mcp.json')
    writeFileSync(config, JSON.stringify({ mcpServers: { [TOOL_SERVER]: { type: 'http', url: job.url, headers: { Authorization: `Bearer ${job.token}` } } } }), { mode: 0o600 })
    mkdirSync(cwd)
    const env = { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
    // Started from inside another Claude Code (an FDE's own): this one is not its child.
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k === 'CLAUDE_CODE_ENTRYPOINT') delete env[k as keyof typeof env]
    const child = spawn('claude', [
      '-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--disable-slash-commands',
      '--tools', '', '--strict-mcp-config', '--mcp-config', config, '--setting-sources', '', '--allowedTools', job.tools.map(idOf).join(','),
      ...(job.model ? ['--model', job.model] : []),
    ], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    running.add(child)
    let out = ''
    let err = ''
    let late = false
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-2000) })
    child.stdin.on('error', () => {})
    child.stdin.end(job.message)
    const timer = setTimeout(() => { late = true; child.kill('SIGKILL') }, job.timeoutMs)
    const failed = await new Promise<string | null>(r => {
      child.once('error', e => r((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'Claude Code（claude）がこの PC に見つかりません' : e.message))
      child.once('close', code => r(code === 0 ? null : `Claude Code が終了コード ${code ?? '（なし）'} で終わりました${err ? `: ${err.trim()}` : ''}`))
    })
    clearTimeout(timer)
    running.delete(child)
    const answer = readClaude(out.split('\n'))
    if (late) return { ...answer, stopped: `AI が ${Math.round(job.timeoutMs / 60_000)} 分で終わらないので止めました` }
    // Its own words on why it stopped come first; without any (it never started), how the process ended.
    return failed && (!answer.stopped || answer.had === null) ? { ...answer, stopped: failed } : answer
  } finally { rmSync(dir, { recursive: true, force: true }); folders.delete(dir) }
}

/** Tools the AI had beyond the step's (none, when it was started as asked). */
export const extraTools = (had: string[] | null, tools: string[]): string[] => (had ?? []).filter(t => !tools.map(idOf).includes(t))
