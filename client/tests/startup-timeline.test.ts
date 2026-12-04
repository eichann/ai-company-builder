// The always-on startup timeline (shared/startup-timeline.ts, electron/services/startup-timeline.ts):
// the line carries names, milliseconds and counts only, and the rolling file keeps the last startups.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { KEEP_STARTUPS, appendRolling } from '../shared/startup-timeline'
import { createStartupTimeline } from '../electron/services/startup-timeline'

test('the startup line carries names and numbers only: a title, a path or a company sent as a name is left out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-timeline-'))
  const lines: string[] = []
  const origin = 1_700_000_000_000
  const timeline = createStartupTimeline({
    now: () => 120, originEpochMs: origin, version: '0.3.0', file: () => path.join(dir, 'startup-timeline.log'),
    log: { info: line => lines.push(line), warn: () => {} },
  })
  timeline.mark('app.ready')
  timeline.call('chatHistory:summaries', 40)
  timeline.call('/人事/給与 見直し.md', 5)
  const line = timeline.rendererReported({
    reason: 'painted',
    longTasks: { count: 2, totalMs: 180.4, maxMs: 120 },
    marks: [
      { name: 'chatList.data', at: origin + 900, count: 888 },
      { name: '給与の相談 (田中さん)', at: origin + 950 },
      { name: 'secret token=abc', at: origin + 960 },
      { name: 'chatList.painted', at: origin + 1000, count: 'Acme Corp' },
    ],
  })
  assert.ok(line)
  assert.equal(lines.length, 1)
  assert.ok(lines[0].startsWith('[startup] '))
  assert.match(line, /r\.chatList\.data=900\(888\)/)
  assert.match(line, /chatHistory:summaries=1x40ms\/max40/)
  assert.match(line, /r\.longtask=2x180ms\/max120/)
  for (const leak of ['給与', '田中', 'secret', 'token', 'Acme', '人事', '.md']) assert.ok(!line.includes(leak), `${leak} leaked: ${line}`)
  // Every token is a name=number, a name=number(count) or a name=NxMms/maxK.
  const [, marks, calls] = line.split(' | ')
  for (const token of marks.split(' ')) assert.match(token, /^[A-Za-z][A-Za-z0-9._:-]*=\d+(\(\d+\))?$/)
  for (const token of calls.replace(/^calls ?/, '').split(' ').filter(Boolean)) assert.match(token, /^[A-Za-z][A-Za-z0-9._:-]*=\d+x\d+ms\/max\d+$/)
  // Written once: a second report changes nothing.
  assert.equal(timeline.rendererReported({ reason: 'cap', marks: [], longTasks: { count: 0, totalMs: 0, maxMs: 0 } }), null)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the rolling file keeps the last startups only', () => {
  let content = ''
  for (let i = 1; i <= KEEP_STARTUPS + 5; i++) content = appendRolling(content, `v=0.3.0 end=painted | n=${i} | calls x`)
  const lines = content.trimEnd().split('\n')
  assert.equal(lines.length, KEEP_STARTUPS)
  assert.equal(lines[0], 'v=0.3.0 end=painted | n=6 | calls x')
  assert.equal(lines.at(-1), `v=0.3.0 end=painted | n=${KEEP_STARTUPS + 5} | calls x`)
})

// The owner's startup of 0.7.8 (2026-12-04) ended `no-renderer`: the main window was busy past main's cap and its report
// was dropped. A report after main wrote alone is kept as its own line, after main's, once.
test('a renderer report after main wrote alone at the cap is kept as an end=late line with the renderer\'s marks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-timeline-'))
  const file = path.join(dir, 'startup-timeline.log')
  const origin = 1_700_000_000_000
  const timeline = createStartupTimeline({
    now: () => 50, originEpochMs: origin, version: '0.7.9', file: () => file, log: { info: () => {}, warn: () => {} }, capMs: 1,
  })
  timeline.mark('app.ready')
  timeline.armCap()
  await new Promise(resolve => setTimeout(resolve, 20))
  const late = timeline.rendererReported({ reason: 'cap', marks: [{ name: 'shell', at: origin + 70_000 }], longTasks: { count: 3, totalMs: 900, maxMs: 400 } })
  assert.ok(late)
  assert.match(late, /^v=0\.7\.9 end=late \| r\.shell=70000 \| calls r\.longtask=3x900ms\/max400$/)
  assert.equal(timeline.rendererReported({ reason: 'cap', marks: [], longTasks: { count: 0, totalMs: 0, maxMs: 0 } }), null)
  const read = () => { try { return fs.readFileSync(file, 'utf8').trimEnd().split('\n') } catch { return [] } }
  for (let i = 0; i < 100 && read().length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10))
  const lines = read()
  assert.deepEqual(lines.map(l => l.split(' | ')[0]), ['v=0.7.9 end=no-renderer', 'v=0.7.9 end=late'])
  fs.rmSync(dir, { recursive: true, force: true })
})
