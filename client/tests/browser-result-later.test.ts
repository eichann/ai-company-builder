// What one site answered to a write (a number, a date) used in a later run on another site, by the two Skills' declarations
// alone: the real server's frames and Skill approvals over a real database, the app's real writer and the words it hands
// the consultation AI. Two unlike, fictional subjects go through the same code; nothing here is known to the app or server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { createFrameWriter } from '../electron/features/browser/frame-writes'
import { workFrameOf, workReceipts, workWordsForAi, type HeldPageWrite, type PressCardItem } from '../shared/browser-frame-writes'
import { browserPromiseState } from '../../shared/core/browser-run-promise'
import { initDatabase } from '../../server/src/db'
import { sqliteCompanyData } from '../../server/src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../server/src/adapters/sqlite/transactions'
import { sqliteMembershipRepository } from '../../server/src/adapters/sqlite/memberships'
import { sha256TokenDigest } from '../../server/src/adapters/system'
import { createBrowserSkillService } from '../../server/src/services/browser-skills'
import { createBrowserFrameService } from '../../server/src/services/browser-frames'
import type { Outcome } from '../../server/src/services/outcome'
import type { Member } from '../../server/src/services/access'

const Database = createRequire(new URL('../../server/package.json', import.meta.url))('better-sqlite3')
const DAY = 24 * 60 * 60_000
const sha = (t: string | Uint8Array) => createHash('sha256').update(t).digest('hex')
const value = <T>(r: Outcome<T>): T => { if (!r.ok) throw new Error(JSON.stringify(r)); return r.value }

/** One subject: two declarations, what site A answers, and what the later write sends for a value. */
interface Subject {
  name: string
  first: { yaml: string; path: string; type: string; body: string; values: Record<string, string>; answer: string }
  next: { yaml: string; method: string; path: string; type: string; body: (v: string) => string; label: string; also?: Record<string, string> }
  expected: string
  /** Another value of the same shape. */
  other: string
}
const NUMBER: Subject = {
  name: 'an application number → a field of another site',
  first: {
    yaml: 'domain: ringi.example.test\nwrites:\n  - method: POST\n    path: /requests/submit\n    max: 1\n    fields: {}\n    body: [title]\n    bind: { title: 件名 }\n    confirm: person\n    receipt: { label: 受付番号, number: "R-{n}" }\n',
    path: '/requests/submit', type: 'application/x-www-form-urlencoded', body: 'title=PC', values: { 件名: 'PC' },
    answer: '<h1>申請しました</h1><p>番号：R-0042</p><p>部長 佐倉 様へ回しました</p>',
  },
  next: {
    yaml: 'domain: shiharai.example.test\nwrites:\n  - method: POST\n    path: /payments\n    max: 1\n    fields: {}\n    body: [ringi_no]\n    bind: { ringi_no: 稟議番号 }\n    confirm: person\n',
    method: 'POST', path: '/payments', type: 'application/x-www-form-urlencoded', body: v => `ringi_no=${v}`, label: '稟議番号',
  },
  expected: 'R-0042', other: 'R-0024',
}
const DATE: Subject = {
  name: 'a booked date → a field of another site',
  first: {
    yaml: 'domain: rooms.example.test\nwrites:\n  - method: POST\n    path: /api/bookings\n    max: 1\n    fields: {}\n    body: [room]\n    bind: { room: 部屋 }\n    confirm: person\n    receipt: { label: 取れた日, number: "{n}-{n}-{n}" }\n',
    path: '/api/bookings', type: 'application/json', body: '{"room":"A"}', values: { 部屋: 'A' },
    answer: '{"booking":{"room":"A","day":"2027-01-15"}}',
  },
  next: {
    yaml: 'domain: events.example.test\nwrites:\n  - method: PUT\n    path: "/api/events/{n}"\n    max: 1\n    fields: {}\n    body: [held_on]\n    bind: { held_on: 開催日 }\n    confirm: person\n',
    method: 'PUT', path: '/api/events/7', type: 'application/json', body: v => JSON.stringify({ held_on: v }), label: '開催日',
    // Which event: the person's own words, as any value they hand.
    also: { 案内の番号: '7' },
  },
  expected: '2027-01-15', other: '2027-01-16',
}

async function world(subject: Subject) {
  const conn = new Database(':memory:')
  initDatabase(conn)
  let now = Date.parse('2026-12-24T00:00:00.000Z')
  const at = () => new Date(now).toISOString()
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-1', 'co-1', 'co-1', 'u-1', at(), at())
  conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-1', 'u-1', 'co-1', 'owner', at(), at())
  const me: Member = { companyId: 'co-1', userId: 'u-1', role: 'owner' }
  const content = Object.fromEntries((['first', 'next'] as const).map((k) => {
    const path = `.claude/skills/${k}`
    return [path, { path, declaration: subject[k].yaml, files: `git:${sha(subject[k].yaml).slice(0, 40)}` }]
  }))
  const hosts = [subject.first.yaml, subject.next.yaml].map(y => /^domain: (.+)$/m.exec(y)![1])
  const deps = {
    companyData: sqliteCompanyData(conn), clock: { now: at, nowMs: () => now },
    ids: { newId: () => randomBytes(8).toString('hex'), newToken: () => randomBytes(32).toString('hex') },
  }
  const skills = createBrowserSkillService({
    ...deps, memberships: sqliteMembershipRepository(conn), accounts: { byIds: (l: string[]) => new Map(l.map(id => [id, { name: id, email: `${id}@example.test` }])) },
    source: {
      list: async () => ({ paths: Object.keys(content), complete: true }), withName: async (_c: string, n: string) => ({ paths: Object.keys(content).filter(p => p.endsWith(`/${n}`)), complete: true }),
      read: async (_c: string, p: string) => content[p] ?? null, pushed: async () => [], shelfLanded: async () => null, stepFiles: async () => [{ name: 'SKILL.md', text: 'v1' }],
    },
    registeredHosts: () => hosts, sha256: sha, readsPath: () => true,
  } as unknown as Parameters<typeof createBrowserSkillService>[0])
  for (const item of value(await skills.list(me)).items) value(await skills.approve(me, { skill: item.path, declarationHash: item.declarationHash, files: item.files, mode: 'pre_approved' }))
  const frames = createBrowserFrameService({
    ...deps, transactions: sqliteTransactions(conn), tokenDigest: sha256TokenDigest, monotonic: { bootId: 'b', monoMs: () => now },
    browserPolicy: () => ({ mode: 'on', sites: hosts.map(host => ({ host, level: 'write', assetHosts: [] })) }), aiStops: () => ({ all: false, tools: [] }),
    devices: { check: () => ({ ok: true, value: { deviceId: 'pc' } }) }, siteGrants: { allows: () => true }, skills,
  } as unknown as Parameters<typeof createBrowserFrameService>[0])

  /** One run of a Skill, the way the app runs it: the promise from the handed values, the person's press, the held write. */
  async function run(skill: string, w: { method: string; path: string; type: string; body: string }, values: Record<string, string>, answer: string | null) {
    const seen: PressCardItem[][] = []
    const run = value(await frames.start(me, { skill, press: 1 }, 'k'))
    if (run.needsApproval) value(await frames.approve(me, run.runId, { planHash: run.planHash, approvalToken: run.approvalToken }, 'k'))
    const view = run.frames.map(workFrameOf)
    const key = randomBytes(32)
    const digest = (v: string) => `hmac:${createHmac('sha256', key).update(v).digest('hex')}`
    const promise = {
      values: Object.values(values).map(v => ({ digest: digest(v), source: 'person' as const })),
      binds: view.flatMap(f => Object.entries(f.bind ?? {}).map(([field, label]) => ({ frame: f.frame, field, digest: digest(values[label] ?? '') }))), decisions: [],
    }
    value(frames.promise(me, run.runId, promise, 'k'))
    const reached: string[] = []
    const lines = (r: Outcome<unknown>) => (r.ok ? { kind: 'ok', value: r.value } : { kind: 'refused', code: r.body.code, words: r.body.error }) as never
    const writer = createFrameWriter({
      companyId: 'co-1', runId: run.runId, host: run.host, frames: view, going: () => true, stepsSoFar: () => 0,
      api: { framePermit: async (_c, r, b) => lines(await frames.permit(me, r, b, 'k')), frameReport: async (_c, r, b) => lines(frames.report(me, r, b, 'k')) },
      promise: () => ({ state: () => browserPromiseState(promise, []), digest, ask: async () => 'denied' as const }),
      press: () => ({
        sha256Hex: sha,
        ask: async (q) => {
          seen.push(q.items)
          const p = value(await frames.registerPress(me, run.runId, { frame: q.frame, fingerprint: q.fingerprint }, 'k'))
          value(await frames.press(me, run.runId, String(p.press), { pressToken: p.pressToken, fingerprint: q.fingerprint }, 'k'))
          return { kind: 'pressed' as const, seq: p.press }
        },
      }),
    })
    const held: HeldPageWrite = {
      method: w.method, url: `https://${run.host}${w.path}`, contentType: w.type, body: { kind: 'text', text: w.body },
      async send(steps) {
        if (!(await steps.ready())) return { sent: false, stage: 'ready' }
        if (!steps.beforeSend()) return { sent: false, stage: 'before-send' }
        reached.push(w.body)
        return { sent: true, answer: answer === null ? null : { status: 200, body: answer, headers: [], bytes: new TextEncoder().encode(answer) } }
      },
    }
    await writer.hold(held)
    frames.end(me, run.runId, {})
    const receipts = workReceipts(writer.records(), view)
    return { reached, seen, receipts, words: workWordsForAi({ kind: 'done', business: 'unconfirmed' }, [], [], [], false, receipts) }
  }
  return {
    first: (answer: string | null = subject.first.answer) => run('first', { ...subject.first, method: 'POST' }, subject.first.values, answer),
    next: (handed: string, onPage = handed, answer: string | null = '<p>受け付けました</p>') => run('next', { method: subject.next.method, path: subject.next.path, type: subject.next.type, body: subject.next.body(onPage) }, { ...subject.next.also, [subject.next.label]: handed }, answer),
    later: (ms: number) => { now += ms },
    close: () => conn.close(),
  }
}

for (const subject of [NUMBER, DATE]) {
  test(`${subject.name}: by the declarations alone, three days later, with one press each`, async () => {
    const w = await world(subject)
    const a = await w.first()
    assert.deepEqual(a.receipts.map(r => r.value), [subject.expected])
    assert.ok(a.words.includes(subject.expected))
    w.later(3 * DAY)
    const b = await w.next(a.receipts[0].value)
    assert.deepEqual(b.reached, [subject.next.body(subject.expected)])
    assert.equal(a.seen.length + b.seen.length, 2)
    assert.equal(b.seen[0].find(i => i.label === subject.next.label)?.value, subject.expected)
    w.close()
  })

  test(`${subject.name}: another value on the page is never sent, and nothing more is after an answer that was lost`, async () => {
    const w = await world(subject)
    assert.deepEqual((await w.next(subject.expected, subject.other)).reached, [])
    // The app went away with the first site's answer: asked again, the first write does not go out a second time.
    assert.equal((await w.first(null)).reached.length, 1)
    w.later(DAY)
    assert.deepEqual((await w.first()).reached, [])
    assert.equal((await w.next(subject.expected, subject.expected, null)).reached.length, 1)
    w.later(DAY)
    assert.deepEqual((await w.next(subject.expected)).reached, [])
    w.close()
  })
}
