/**
 * A running test company, driven from another terminal (`acb-kit real reset | call | sink`): `preview --real` opens
 * a small door on 127.0.0.1 with a random token, written with the address to `<home>/world.json` (0600). Only this
 * machine and whoever can read that file can use it.
 *
 * Names in a path or a body are the fixture's: `{company}`, `{plugin}`, `{record:deal-000001}`,
 * `{outside:deal-000001}`, `{user:u-tamura}`.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import { inspectCompany } from '../inspect'
import type { RealWorld } from './world'

export function fill<T>(value: T, w: Pick<RealWorld, 'companyId' | 'pluginId' | 'recordIds' | 'outsideIds' | 'userIds'>): T {
  const one = (s: string) => s.replace(/\{(company|plugin)\}|\{(record|outside|user):([^}]+)\}/g, (all, plain, kind, name) => {
    if (plain === 'company') return w.companyId
    if (plain === 'plugin') return w.pluginId
    const table = kind === 'record' ? w.recordIds : kind === 'outside' ? w.outsideIds : w.userIds
    const v = table[name]
    if (v === undefined) throw new Error(`「${all}」: ${name} はこのテスト会社にありません`)
    return v
  })
  const walk = (v: unknown): unknown =>
    typeof v === 'string' ? one(v)
      : Array.isArray(v) ? v.map(walk)
        : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v
  return walk(value) as T
}

export interface WorldFile { control: string; token: string; base: string; companyId: string; people: string[]; records: Record<string, string> }

export async function openControl(w: RealWorld, people: string[]): Promise<{ file: string; close(): Promise<void> }> {
  const token = randomBytes(24).toString('base64url')
  const server: Server = createServer((req, res) => {
    const answer = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.headers.authorization !== `Bearer ${token}`) return answer(401, { error: 'token' })
    let text = ''
    req.on('data', d => { text += d })
    req.on('end', async () => {
      try {
        const body = text ? JSON.parse(text) : {}
        if (req.url === '/ping') return answer(200, { ok: true })
        if (req.url === '/reset') { await w.reset(); return answer(200, { ok: true }) }
        // A request never runs while a reset stops and starts the processes.
        if (req.url === '/call') {
          const c = fill(body as { as: string; method: string; path: string; body?: unknown }, w)
          const r = await w.serial(() => w.as(c.as)(c.method, c.path, c.body))
          return answer(200, { status: r.status, body: r.body })
        }
        if (req.url === '/inspect') {
          const as = String((body as { as?: unknown }).as ?? '')
          return answer(200, await w.serial(() => inspectCompany(w.as(as), w.companyId)))
        }
        if (req.url === '/sink') {
          const c = fill(body as { method: string; path: string; body?: unknown }, w)
          const r = await w.serial(() => w.sink(c.method, c.path, c.body))
          return answer(200, { status: r.status, body: r.body })
        }
        return answer(404, { error: 'unknown' })
      } catch (err) {
        return answer(400, { error: err instanceof Error ? err.message : String(err) })
      }
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as { port: number }).port
  const file = join(w.home, 'world.json')
  const content: WorldFile = { control: `http://127.0.0.1:${port}`, token, base: w.base, companyId: w.companyId, people, records: w.recordIds }
  writeFileSync(file, JSON.stringify(content, null, 2), { mode: 0o600 })
  return { file, close: () => new Promise(r => server.close(() => r())) }
}

/** One request to a running world's door. */
export async function controlCall(home: string, path: '/ping' | '/reset' | '/call' | '/sink' | '/inspect', body: unknown): Promise<unknown> {
  let world: WorldFile
  try { world = JSON.parse(readFileSync(join(home, 'world.json'), 'utf8')) } catch { throw new Error(`${home} に動いているテスト会社がありません（acb-kit preview <版のフォルダ> --real で起動します）`) }
  const res = await fetch(world.control + path, { method: 'POST', headers: { authorization: `Bearer ${world.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('テスト会社が止まっています（preview --real を起動し直してください）') })
  return res.json()
}
