/**
 * Staging's practice copies (adapters/upstream-practice.ts) never receive a real customer key, whatever header it
 * travels in: the usual credential headers are always checked, and so is every header the caller says it put a key
 * in (`UpstreamRequest.credentialHeaders`: a plugin's or a relay service's own header name). Two parts:
 *
 * - the way out itself, for each practice service and many header names and spellings: a value that is not that
 *   service's practice key is refused (`practice-real-secret`) before anything connects; a practice key goes;
 * - every place in the server that builds a request with a header whose NAME is computed (a plugin's or relay
 *   service's `header`, decided by configuration rather than code) names that same expression in the request's
 *   `credentialHeaders` — so a new path that puts a key in a configured header cannot leave it unchecked.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import { practiceUpstream } from '../../src/adapters/upstream-practice'
import type { UpstreamClient, UpstreamRequest } from '../../src/ports/upstream'
import type { PracticeUpstream } from '../../src/lib/config'

const SRC = resolve(__dirname, '../../src')

let practice: Server
let port: number
const arrived: string[] = []
const realWayOut: UpstreamClient = { async send() { throw new Error('a redirected host never goes the real way') } }

beforeAll(async () => {
  practice = createServer((req, res) => { arrived.push(req.url ?? ''); req.resume(); res.writeHead(200); res.end('{}') })
  await new Promise<void>(r => practice.listen(0, '127.0.0.1', r))
  port = (practice.address() as AddressInfo).port
})
afterAll(async () => { await new Promise(r => practice.close(r)) })

/** Each practice service with a host it redirects, its practice key and a real-looking one. */
const SERVICES = [
  { service: 'hubspot', host: 'api.hubapi.com', practiceKey: 'pat-fake-0123456789abcdef' },
  { service: 'portal', host: 'portal.practice.example', practiceKey: 'pat-fake-portal-0123456789' },
  { service: 'google', host: 'www.googleapis.com', practiceKey: 'ya29.fake-0123456789' },
  { service: 'slack', host: 'slack.com', practiceKey: 'xoxb-fake-0123456789' },
]
const REAL = 'NOT-REAL-but-not-a-practice-key-0123456789'

/** Header names a plugin or a relay service may choose, in the spellings a declaration may use. */
const HEADER_NAMES = ['authorization', 'x-api-key', 'x-goog-api-key', 'x-portal-key', 'X-Portal-Key', 'api-key', 'x-hubspot-token', 'private-token', 'x-auth', 'cookie']
/** How a configured format may wrap the key. */
const VALUES = (key: string) => [key, `Bearer ${key}`, `Token token=${key}`]

function wayOut(): UpstreamClient {
  const upstreams: PracticeUpstream[] = SERVICES.map(s => ({ service: s.service, host: s.host, target: { protocol: 'http:', hostname: '127.0.0.1', port } }))
  return practiceUpstream(realWayOut, upstreams)
}

const request = (host: string, headers: Record<string, string>, credentialHeaders: string[]): UpstreamRequest => ({
  host, method: 'GET', path: `/probe/${encodeURIComponent(Object.keys(headers).join(','))}`, headers, credentialHeaders, body: null,
  allowPrivateHosts: [], signal: new AbortController().signal, headersTimeoutMs: 5000,
})

describe('練習用のつなぎ先には、どの欄に入っていても本物の鍵を送らない（#1280）— practice mode never sends a real customer key to the practice copy, whatever header carries it', () => {
  it('a value that is not a practice key, in any header the caller names, is refused before anything connects', async () => {
    const way = wayOut()
    const before = arrived.length
    for (const s of SERVICES) {
      for (const name of HEADER_NAMES) {
        for (const value of VALUES(REAL)) {
          const sent = await way.send(request(s.host, { accept: 'application/json', [name]: value }, [name]))
          expect([s.service, name, value, sent]).toEqual([s.service, name, value, { ok: false, reason: 'practice-real-secret' }])
        }
        // Named in another case than the header is written in.
        const other = name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase()
        expect(await way.send(request(s.host, { [name]: REAL }, [other]))).toEqual({ ok: false, reason: 'practice-real-secret' })
      }
    }
    expect(arrived.length - before).toBe(0)
  })

  it('the usual headers are checked even when nothing is named, every named header is checked, and every spelling of one', async () => {
    const way = wayOut()
    const before = arrived.length
    for (const s of SERVICES) {
      for (const usual of ['authorization', 'x-api-key', 'x-goog-api-key']) {
        expect(await way.send(request(s.host, { [usual]: REAL }, []))).toEqual({ ok: false, reason: 'practice-real-secret' })
        expect(await way.send(request(s.host, { [usual]: REAL, 'x-other': s.practiceKey }, ['x-other']))).toEqual({ ok: false, reason: 'practice-real-secret' })
      }
      expect(await way.send(request(s.host, { 'x-first': s.practiceKey, 'x-second': REAL }, ['x-first', 'x-second']))).toEqual({ ok: false, reason: 'practice-real-secret' })
      expect(await way.send(request(s.host, { 'X-Key': s.practiceKey, 'x-key': REAL }, ['x-key']))).toEqual({ ok: false, reason: 'practice-real-secret' })
    }
    expect(arrived.length - before).toBe(0)
  })

  it('a practice key in the header the caller names goes to the practice copy', async () => {
    const way = wayOut()
    for (const s of SERVICES) {
      for (const name of HEADER_NAMES) {
        const before = arrived.length
        const sent = await way.send(request(s.host, { [name]: s.practiceKey }, [name]))
        expect([s.service, name, sent.ok]).toEqual([s.service, name, true])
        if (sent.ok) for await (const chunk of sent.response.body) void chunk
        expect(arrived.length - before).toBe(1)
      }
    }
  })
})

// ---------------------------------------------------------------------------------------------------------------
// Every request built with a computed header name declares it.

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') ? [p] : []
  })
}

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/** Computed header names that never carry a key, each with its reason. */
const NOT_KEYS: Record<string, string[]> = {
  // The relay's copy of the caller's own headers: the caller's ACB token is stripped from them, whatever header it
  // came in, and the caller never holds the company's key.
  'services/broker-relay.ts': ['name'],
  // A contract-3 plugin's actor headers: the acting member's outside id and email, never a key.
  'services/plugin-connector.ts': ['actor.memberHeader.toLowerCase()', 'actor.emailHeader.toLowerCase()'],
}

/** The computed names a file writes into request headers: `headers[x] = …` and `{ [x]: … }` in a headers literal. */
function computedHeaderNames(source: string): string[] {
  const assigned = [...source.matchAll(/\bheaders\s*\[\s*([^\]'"`][^\]]*?)\s*\]\s*=(?!=)/g)].map(m => m[1].trim())
  const literal = [...source.matchAll(/\bheaders(?:\s*:\s*Record<[^>]+>)?\s*[:=]\s*\{([^{}]*)\}/g)]
    .flatMap(m => [...m[1].matchAll(/\[\s*([^\]'"`][^\]]*?)\s*\]\s*:/g)].map(k => k[1].trim()))
  return [...new Set([...assigned, ...literal])]
}

/** The text of the `credentialHeaders:` a request passes. */
function declared(source: string): string {
  return [...source.matchAll(/credentialHeaders\s*:\s*([^\n]+)/g)].map(m => m[1]).join('\n')
}

/**
 * Each `upstream.send({ … })` of a file with the code that builds its request: from the end of the previous send (or
 * the start of the file) to the end of this one's argument. A header written there is this request's.
 */
function requests(source: string): Array<{ built: string; call: string }> {
  const out: Array<{ built: string; call: string }> = []
  let from = 0
  for (const m of source.matchAll(/\bupstream\.send\s*\(\s*\{/g)) {
    const open = m.index! + m[0].length - 1
    let depth = 0
    let close = open
    for (let i = open; i < source.length; i++) {
      if (source[i] === '{') depth++
      else if (source[i] === '}' && --depth === 0) { close = i; break }
    }
    out.push({ built: source.slice(from, close + 1), call: source.slice(open, close + 1) })
    from = close + 1
  }
  return out
}

describe('every request the server sends out with a configured header name says that header carries a key', () => {
  const senders = tsFiles(SRC)
    .map(f => ({ path: relative(SRC, f).split('\\').join('/'), source: code(readFileSync(f, 'utf8')) }))
    .filter(f => /\bupstream\.send\s*\(\s*\{/.test(f.source))

  it('each sender names in credentialHeaders every computed header it writes', () => {
    expect(senders.map(f => f.path)).toEqual(expect.arrayContaining(['services/plugin-connector.ts', 'services/broker-relay.ts', 'services/broker-key-check.ts']))
    for (const f of senders) {
      for (const [i, r] of requests(f.source).entries()) {
        const names = computedHeaderNames(r.built).filter(n => !(NOT_KEYS[f.path] ?? []).includes(n))
        const said = declared(r.call)
        expect(names.filter(n => !said.includes(n)), `${f.path}, request ${i + 1}: header names written without naming them in its credentialHeaders`).toEqual([])
      }
    }
  })

  it('the check finds a configured header written by assignment or in a literal', () => {
    expect(computedHeaderNames("headers[relay.header] = v\nconst headers = { a: 1, [credential.header]: k, 'x-y': 2 }\nheaders['content-length'] = '1'\nif (headers[x] === y) {}"))
      .toEqual(['relay.header', 'credential.header'])
    expect(declared('send({ host, credentialHeaders: [relay.header], body })')).toContain('relay.header')
  })
})
