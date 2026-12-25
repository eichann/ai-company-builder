// What one site answered to a write (a number, a date) used in a later run on another site, by the two Skills' declarations
// alone: the app's real writer and the words it hands the consultation AI, over a stand-in of the server's routes. The
// stand-in answers with the server's own types (this file is in client/tsconfig.json, so Typecheck fails when they part) and
// builds its frames from the declarations with the shared parser; what the
// server decides (the ledger that stops a second write after a lost answer, the permits) is tested in
// server/tests/unit/browser-frames.test.ts. Two unlike, fictional subjects go through the same code.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createFrameWriter, type FrameWritesApi } from '../electron/features/browser/frame-writes'
import { workFrameOf, workReceipts, workWordsForAi, type HeldPageWrite, type PressCardItem } from '../shared/browser-frame-writes'
import { parseBrowserSkillDeclaration } from '../../shared/core/browser-skill'
import { browserPromiseState } from '../../shared/core/browser-run-promise'
import type { BrowserFramePermit, BrowserFrameReportAnswer, BrowserFrameRunView, BrowserFrameView } from '../../shared/types/browser-frames'

const sha = (t: string | Uint8Array) => createHash('sha256').update(t).digest('hex')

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

/** A run of an approved Skill as the server answers it: its frames from the declaration, open, nothing written yet. */
function runOf(yaml: string): BrowserFrameRunView {
  const read = parseBrowserSkillDeclaration(yaml)
  assert.ok(read.ok)
  const frames = read.declaration.writes.map(({ query, body, money, ...w }, i): BrowserFrameView => ({
    ...w, frame: i + 1, used: 0, left: w.max, fields: { ...w.fields }, ...(query === null ? {} : { query }),
    ...(body ? { body: [...body] } : {}), ...(w.bind ? { bind: { ...w.bind } } : {}), ...(w.show ? { show: { ...w.show } } : {}),
    ...(money ? { money: [...money] } : {}), ...(w.files ? { files: { ...w.files } } : {}),
  }))
  const at = '2026-12-24T00:00:00.000Z'
  return {
    runId: 'run-1', state: 'open', endReason: null, host: read.declaration.domain, source: 'skill', skill: '.claude/skills/s', planHash: 'sha256:0',
    needsApproval: false, approval: 'pre_approved', createdAt: at, expiresAt: at, endedAt: null, frames, writes: [],
  }
}

/** One run of a Skill, the way the app runs it: the promise from the handed values, the person's press, the held write. */
async function run(yaml: string, w: { method: string; path: string; type: string; body: string }, values: Record<string, string>, answer: string) {
  const server = runOf(yaml)
  const view = server.frames.map(workFrameOf)
  const key = randomBytes(32)
  const digest = (v: string) => `hmac:${createHmac('sha256', key).update(v).digest('hex')}`
  const promise = {
    values: Object.values(values).map(v => ({ digest: digest(v), source: 'person' as const })),
    binds: view.flatMap(f => Object.entries(f.bind ?? {}).map(([field, label]) => ({ frame: f.frame, field, digest: digest(values[label] ?? '') }))), decisions: [],
  }
  const seen: PressCardItem[][] = []
  const reached: string[] = []
  const api: FrameWritesApi = {
    framePermit: async (_c, _r, body) => ({ kind: 'ok', value: { write: 1, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } satisfies BrowserFramePermit }),
    frameReport: async () => ({ kind: 'ok', value: { outcome: 'applied', run: server } satisfies BrowserFrameReportAnswer }),
  }
  const writer = createFrameWriter({
    companyId: 'co-1', runId: server.runId, host: server.host, frames: view, going: () => true, stepsSoFar: () => 0, api,
    promise: () => ({ state: () => browserPromiseState(promise, []), digest, ask: async () => 'denied' as const }),
    press: () => ({ sha256Hex: sha, ask: async (q) => { seen.push(q.items); return { kind: 'pressed' as const, seq: 1 } } }),
  })
  const held: HeldPageWrite = {
    method: w.method, url: `https://${server.host}${w.path}`, contentType: w.type, body: { kind: 'text', text: w.body },
    async send(steps) {
      if (!(await steps.ready())) return { sent: false, stage: 'ready' }
      if (!steps.beforeSend()) return { sent: false, stage: 'before-send' }
      reached.push(w.body)
      return { sent: true, answer: { status: 200, body: answer, headers: [], bytes: new TextEncoder().encode(answer) } }
    },
  }
  await writer.hold(held)
  const receipts = workReceipts(writer.records(), view)
  return { reached, seen, receipts: receipts.flatMap(r => ('value' in r ? [r] : [])), words: workWordsForAi({ kind: 'done', business: 'unconfirmed' }, [], [], [], false, receipts) }
}

const first = ({ first: f }: Subject) => run(f.yaml, { ...f, method: 'POST' }, f.values, f.answer)
const next = ({ next: n }: Subject, handed: string, onPage = handed) =>
  run(n.yaml, { method: n.method, path: n.path, type: n.type, body: n.body(onPage) }, { ...n.also, [n.label]: handed }, '<p>受け付けました</p>')

for (const subject of [NUMBER, DATE]) {
  test(`${subject.name}: by the declarations alone, with one press each`, async () => {
    const a = await first(subject)
    assert.deepEqual(a.receipts.map(r => r.value), [subject.expected])
    assert.ok(a.words.includes(subject.expected))
    const b = await next(subject, a.receipts[0].value)
    assert.deepEqual(b.reached, [subject.next.body(subject.expected)])
    assert.equal(a.seen.length + b.seen.length, 2)
    assert.equal(b.seen[0].find(i => i.label === subject.next.label)?.value, subject.expected)
  })

  test(`${subject.name}: another value on the page than the one handed is never sent`, async () => {
    const b = await next(subject, subject.expected, subject.other)
    assert.deepEqual(b.reached, [])
    assert.equal(b.seen.length, 0)
  })
}
