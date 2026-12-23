/**
 * Meetings in the sample (`held`): made on a test company the way the core makes them (src/real/meetings.ts), and seen
 * by a step's AI in `run-step`.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { client } from '../src/real/api'
import { makeMeetings, meetingProblems, practiceGoogle } from '../src/real/meetings'
import { runStep } from '../src/real/run-step'
import { startRealWorld } from '../src/real/world'
import { sampleDataProblems, typesWithCore, type SampleData, type SampleRecord } from '../src/sample-data'
import { createWorld } from '../src/world'

const root = mkdtempSync(join(tmpdir(), 'acb-kit-meetings-'))
const dir = join(root, 'sample-corporate-sales@0.1.0')
before(() => {
  cpSync(join(dirname(SAMPLE_DIR), 'connectors'), join(root, 'connectors'), { recursive: true })
  // The sample as `create` copies it: its 打ち合わせをした is also the AI's, so the core moves a 案件 on by itself once a
  // meeting linked to it is read (the step 打ち合わせの中身を案件に反映する then starts with nobody pressing).
  cpSync(SAMPLE_DIR, dir, { recursive: true })
})
after(() => rmSync(root, { recursive: true, force: true }))

const SUMMARY = '席を10増やす。見積もりを来週送る。'
const meeting = (n: number, more: Partial<SampleRecord> = {}): SampleRecord => ({
  id: `meeting-00000${n}`, type: 'meeting', title: '席の打ち合わせ', state: 'read', held: { daysAgo: 1, attendees: ['u-tamura'], outside: 2 },
  fields: { summary_text: SUMMARY }, links: { bundle: 'deal-000002' }, ...more,
})
const sampleWith = (...meetings: SampleRecord[]): SampleData => {
  const data = JSON.parse(readFileSync(SAMPLE_DATA, 'utf8')) as SampleData
  return { ...data, records: [...meetings, ...data.records] }
}
function saved(name: string, data: SampleData): string {
  const path = join(root, `${name}.sample.json`)
  writeFileSync(path, JSON.stringify(data))
  return path
}

test('会議の見本は本物の道で入る: 出た人だけに見え、要約と案件のつながりがあり、案件が動けば知らせ、Google は止まっている', { timeout: 600_000 }, async t => {
  const w = await startRealWorld({
    pluginDir: dir, fixturePath: saved('world', sampleWith(
      meeting(1, { links: { bundle: 'deal-000001' } }),
      // The same title, found but not read; older than the server looks back.
      meeting(2, { state: 'arrived', held: { daysAgo: 30, attendees: ['u-tamura', 'u-mori'] }, fields: {}, links: {} }),
      // Linked to a meeting: made after it, by somebody who attended.
      { id: 'task-000001', type: 'task', title: '見積もりを作る', state: 'todo', fields: { assignee: 'u-tamura' }, links: { meeting: 'meeting-000001' } },
    )),
  })
  t.after(() => w.close())
  const api = `/api/companies/${w.companyId}`
  const get = async (who: string, id: string) => (await w.as(who)('GET', `${api}/records/item/${w.recordIds[id]}`)).data
  const read = await get('u-tamura', 'meeting-000001')
  assert.deepEqual([read.record.state, read.record.fields.summary_text, read.record.fields.external_count, read.record.fields.assignee], ['read', SUMMARY, 2, w.userIds['u-tamura']])
  assert.deepEqual(read.links.filter((l: { name: string }) => l.name === 'bundle').map((l: { record: { id: string } }) => l.record.id), [w.recordIds['deal-000001']])
  assert.equal((await get('u-mori', 'meeting-000001')).record, undefined)
  assert.equal((await get('u-mori', 'meeting-000002')).record.state, 'arrived')

  const task = await get('u-tamura', 'task-000001')
  assert.deepEqual(task.links.map((l: { record: { id: string } }) => l.record.id), [w.recordIds['meeting-000001']])
  assert.equal((await get('u-mori', 'task-000001')).record, undefined)

  const days = (r: { fields: { meeting_at: string } }) => Math.floor((Date.now() - Date.parse(r.fields.meeting_at)) / 86_400_000)
  assert.deepEqual([days(read.record), days((await get('u-mori', 'meeting-000002')).record)], [1, 2])
  assert.ok(w.notes.some(n => /^meeting-000002 は 2 日前の会議として入れました（見本では 30 日前/.test(n)), w.notes.join('\n'))

  assert.equal((await get('u-tamura', 'deal-000001')).record.state, 'after_meeting')
  assert.ok(w.notes.some(n => /^deal-000001 は、会議 meeting-000001 をつないだので、本体が状態を open から after_meeting に進めました（見本では open）/.test(n)), w.notes.join('\n'))

  // Without the practice Google the server must not go looking for the real one, whoever asks.
  assert.equal((await w.as('u-tamura')('POST', `${api}/me/minutes/check`, {})).status, 403)
  assert.deepEqual(w.refusedOutside(), [])
})

test('run-step の AI は、案件につながった会議の要約を読める（議事録の本文を読む道具は、アプリと同じく無い）', { timeout: 600_000 }, async () => {
  let seen = ''
  const lines: string[] = []
  const good = await runStep({
    pluginDir: dir, fixturePath: saved('step', sampleWith(meeting(1))), step: 'reflect_meeting', record: 'deal-000002', minutes: 1, say: (_mark, text) => lines.push(text),
    ai: async job => {
      const call = async (name: string, args: object) => {
        const r = await fetch(job.url, { method: 'POST', headers: { authorization: `Bearer ${job.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
        return (await r.json()).result.content[0].text as string
      }
      assert.ok(!job.tools.includes('minutes_read'))
      const id = /記録 (deal-[0-9a-z]+) について/.exec(job.message)![1]
      seen = await call('records_query', { type: 'meeting', link: { name: 'bundle', id } })
      const { version } = JSON.parse(await call('records_get', { id })).record
      await call('deal__finish_after_meeting', { id, expectedVersion: version, next_step: '見積もりを送る' })
      return { said: '', model: 'fake', had: [], stopped: null }
    },
  })
  assert.ok(seen.includes(SUMMARY), seen)
  assert.ok(lines.some(l => l.startsWith('設定「approval_amount」は入れていません')), 'what the test company could not be given, or the core changed, is told')
  assert.equal(good, true)
})

test('メールの下書きを宣言した手順は、会議に出た社外の人を宛先に下書きまで作れ、送る道具は無く、できた下書きが出る', { timeout: 600_000 }, async () => {
  const mailDir = join(root, 'with-mail', 'sample-corporate-sales@0.1.0')
  cpSync(dir, mailDir, { recursive: true })
  cpSync(join(root, 'connectors'), join(root, 'with-mail', 'connectors'), { recursive: true })
  const yaml = readFileSync(join(mailDir, 'plugin.yaml'), 'utf8')
  assert.ok(yaml.includes('    tools: [records]\n'))
  writeFileSync(join(mailDir, 'plugin.yaml'), yaml.replace('    tools: [records]\n', '    tools: [records, outbound_draft]\n'))
  const lines: string[] = []
  const good = await runStep({
    pluginDir: mailDir, fixturePath: saved('mail', sampleWith(meeting(1))), step: 'reflect_meeting', record: 'deal-000002', minutes: 1, say: (_mark, text) => lines.push(text),
    ai: async job => {
      const call = async (name: string, args: object) => {
        const r = await fetch(job.url, { method: 'POST', headers: { authorization: `Bearer ${job.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
        const { content, isError } = (await r.json()).result
        assert.equal(isError, false, `${name}: ${content[0].text}`)
        return JSON.parse(content[0].text)
      }
      assert.deepEqual(job.tools.filter(t => t.startsWith('mail_')).sort(), ['mail_draft_create', 'mail_draft_show', 'mail_draft_update', 'mail_recipients'])
      const id = /記録 (deal-[0-9a-z]+) について/.exec(job.message)![1]
      const meetingId = (await call('records_query', { type: 'meeting', link: { name: 'bundle', id } })).records[0].id
      const { recipients } = await call('mail_recipients', { meetingId })
      const guests = recipients.filter((r: { source: string }) => r.source === 'calendar')
      assert.deepEqual(guests.map((r: { email: string }) => r.email).sort(), ['guest-1@example.org', 'guest-2@example.org'])
      const { draft } = await call('mail_draft_create', { meetingId, bundleId: id, toRefs: [guests[0].ref], subject: 'お打ち合わせのお礼', body: 'ありがとうございました。' })
      await call('mail_draft_update', { id: draft.id, expectedVersion: draft.version, body: '本日はありがとうございました。\n見積もりは来週お送りします。' })
      assert.equal((await call('mail_draft_show', { id: draft.id })).draft.state, 'draft')
      const { version } = (await call('records_get', { id })).record
      await call('deal__finish_after_meeting', { id, expectedVersion: version, next_step: '見積もりを送る' })
      return { said: '', model: 'fake', had: [], stopped: null }
    },
  })
  const all = lines.join('\n')
  assert.match(all, /送っていません[^\n]*\n    宛先: guest-1@example\.org \/ CC: なし\n    件名: お打ち合わせのお礼\n    \| 本日はありがとうございました。\n    \| 見積もりは来週お送りします。/)
  assert.doesNotMatch(all, /ここでは渡していない道具:[^\n]*mail_/)
  assert.equal(good, true)
})

test('案件の担当が会議に出ていなければ、run-step はだれを足せばよいかを言って、始める前に止まる', async () => {
  const path = saved('absent', sampleWith(meeting(1, { held: { daysAgo: 1, attendees: ['u-mori'] } })))
  await assert.rejects(runStep({ pluginDir: dir, fixturePath: path, step: 'reflect_meeting', record: 'deal-000002', minutes: 1, say: () => {}, ai: null }),
    /会議「meeting-000001」.*担当「u-tamura」が出席者にいない.*held\.attendees に「u-tamura」を足してください/)
})

test('テスト会社に入れられない会議は、作る前に理由と直し方を言う', async () => {
  const problem = (more: Partial<SampleRecord>) => meetingProblems(sampleWith(meeting(1, more))).join('\n')
  assert.equal(problem({}), '')
  assert.match(problem({ held: undefined }), /会議には held.*が要ります/)
  assert.match(problem({ fields: { summary_text: SUMMARY, assignee: 'u-mori' } }), /held\.attendees に「u-mori」を足してください/)
  assert.match(problem({ fields: {} }), /要約 fields\.summary_text が要ります/)
  assert.match(problem({ state: 'reading' }), /読み終えた会議（read）だけ/)
  assert.match(problem({ state: 'arrived', fields: {} }), /まとまりにつなげません/)
  await assert.rejects(startRealWorld({ pluginDir: dir, fixturePath: saved('unusable', sampleWith(meeting(1, { fields: {} }))) }), /要約 fields\.summary_text が要ります/)
})

test('サーバーが練習用でない Google を案内したら、そこへは何も送らずに止まる', async t => {
  let asked = 0
  const listen = async (answer: (path: string) => unknown) => {
    const s = createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(answer(q.url ?? ''))) })
    await new Promise<void>(ok => s.listen(0, '127.0.0.1', ok))
    t.after(() => s.close())
    return `http://127.0.0.1:${(s.address() as { port: number }).port}`
  }
  const elsewhere = await listen(() => { asked++; return {} })
  const base = await listen(path => (path.endsWith('/connect') ? { data: { authorizeUrl: `${elsewhere}/o/oauth2/v2/auth` } } : { data: {} }))
  const data = sampleWith(meeting(1))
  await assert.rejects(makeMeetings({
    base, api: '/api', owner: client(base, null), sessions: new Map([['u-tamura', { cookie: '', token: '', userId: 'x' }]]), googleUrl: await listen(() => ({})),
    meetings: practiceGoogle(data, Date.now(), base).meetings, data, recordIds: {}, notes: [],
  }), /練習用の Google を使っていません/)
  assert.equal(asked, 0)
})

test('held の書き間違いは check で分かり、下見の会議の日時は、開いた時から数える', () => {
  const { manifest, types } = checkFolder(SAMPLE_DIR)
  const all = typesWithCore(types)
  const problems = (r: SampleRecord) => sampleDataProblems(sampleWith(r), manifest!, all).join('\n')
  assert.equal(problems(meeting(1)), '')
  assert.match(problems(meeting(1, { held: { daysAgo: -1, attendees: ['u-nobody'], outside: 0.5 } })), /daysAgo は.*\n.*outside は.*\n.*「u-nobody」は people にいません/)
  assert.match(problems(meeting(1, { fields: { meeting_at: '2026-01-01T00:00:00Z' } })), /欄「meeting_at」は held から入ります/)
  assert.match(problems({ ...meeting(1), id: 'deal-000009', type: 'deal', state: 'open', fields: {}, links: {} }), /held は会議/)

  const data = sampleWith(meeting(1))
  for (const now of ['2027-01-10T03:00:00.000Z', '2027-06-10T03:00:00.000Z']) {
    const w = createWorld({ manifest: manifest!, types: all, data, now: () => now })
    const r = w.query({ companyId: 'sample-company', userId: 'u-tamura', role: 'member' }, { type: 'meeting' })
    assert.ok(r.ok)
    const { fields } = r.value.records[0]
    assert.equal(Math.floor((Date.parse(now) - Date.parse(String(fields.meeting_at))) / 86_400_000), 1)
    assert.deepEqual([fields.attendees, fields.external_count], ['["u-tamura"]', 2])
  }
})
