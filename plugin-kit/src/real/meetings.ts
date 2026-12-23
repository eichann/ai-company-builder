/**
 * The sample's meetings on a test company. The core makes a meeting only by finding it in the calendar of somebody who
 * attended, so the kit goes that way: a practice Google (the core's own fake, on this machine) holds the sample's
 * meetings, those who attended allow it, the server finds them, and one of them has their AI read them and says which
 * まとまり they belong to. Everything through the API, nothing written behind the server.
 *
 * Google is there only while the company is made (unless it is kept, world.ts `keepGoogle`): afterwards the company's Google is turned off, so the server never
 * looks for it again (world.ts restarts it without the practice address).
 */
import { writeFileSync } from 'node:fs'
import type { SampleData, SampleRecord } from '../sample-data'
import { MEETING_TYPE } from '../sample-data'
import { client, must, type Req, type Session } from './api'
import { startGoogle } from './processes'

const DAY = 86_400_000
/** The server looks for meetings of the last 3 days: the oldest a test company's can be. */
const OLDEST = 2
const PRACTICE_CLIENT = { clientId: '000000000000-acb-kit.apps.googleusercontent.com', clientSecret: 'fake-google-secret-acb-kit-00000000' }
/** The domain of the test company's accounts (world.ts). */
const DOMAIN = 'example.invalid'
const emailOf = (person: string) => `${person.toLowerCase()}@${DOMAIN}`

/** What the reader's AI and the reader do from 「届いた」 to each state, in this order. */
const WAYS: Record<string, ReadonlyArray<'ask' | 'start' | 'finish' | 'fail' | 'skip'>> = {
  arrived: [], skipped: ['skip'], received: ['ask'], reading: ['ask', 'start'], read: ['ask', 'start', 'finish'], failed: ['ask', 'start', 'fail'],
}

export interface Planned { rec: SampleRecord; attendees: string[]; reader: string; start: string; end: string; daysAgo: number; bundle: string | null }

/** Each meeting with who reads it and when it was held (its own minute, by which it is found again). */
function plan(data: SampleData, nowMs: number): Planned[] {
  return data.records.filter(r => r.type === MEETING_TYPE).map((rec, i) => {
    const attendees = rec.held?.attendees ?? []
    const link = rec.links?.bundle
    const bundle = (Array.isArray(link) ? link[0] : link) ?? null
    const own = rec.fields?.assignee
    const inCharge = data.records.find(r => r.id === bundle)?.fields?.assignee
    const reader = typeof own === 'string' ? own : typeof inCharge === 'string' && attendees.includes(inCharge) ? inCharge : attendees[0]
    const daysAgo = Math.min(rec.held?.daysAgo ?? 0, OLDEST)
    // To the minute, over an hour ago: the meeting has ended.
    const start = Math.floor(nowMs / 60_000) * 60_000 - daysAgo * DAY - (90 + i) * 60_000
    return { rec, attendees, reader, start: new Date(start).toISOString(), end: new Date(start + 30 * 60_000).toISOString(), daysAgo, bundle }
  })
}

/** What keeps the sample's meetings from being made, before anything is started. */
export function meetingProblems(data: SampleData): string[] {
  const all = data.records.filter(r => r.type === MEETING_TYPE)
  if (all.length > 20) return ['テスト会社に入れられる会議は 20 件までです']
  return all.flatMap(r => {
    if (!r.held) return [`${r.id}: 会議には held（いつ・だれが出たか）が要ります。例: "held": { "daysAgo": 1, "attendees": ["${data.people[0]?.id ?? 'u-aoki'}"], "outside": 1 }`]
    const reader = r.fields?.assignee
    return [
      ...(typeof reader === 'string' && !r.held.attendees.includes(reader) ? [`${r.id}: 会議の担当「${reader}」が出席者にいません。held.attendees に「${reader}」を足してください（議事録を AI に読ませられるのは、出た人だけです）`] : []),
      ...(r.state === 'read' && !r.fields?.summary_text ? [`${r.id}: 読み終えた会議（read）には、要約 fields.summary_text が要ります`] : []),
      ...(r.state !== 'read' && r.fields?.summary_text ? [`${r.id}: 要約（summary_text）があるのは、読み終えた会議（read）だけです`] : []),
      ...(r.links?.bundle && ['arrived', 'skipped'].includes(r.state) ? [`${r.id}: まだ読んでいない会議（${r.state}）は、まとまりにつなげません（つなぐのは、AI に読ませた担当です）`] : []),
      ...(Array.isArray(r.links?.bundle) && r.links.bundle.length > 1 ? [`${r.id}: 会議がつながるまとまりは1つだけです`] : []),
    ]
  })
}

/** Letters for a Meet code (`xxx-xxxx-xxx`), one per meeting. */
const codeOf = (n: number) => `kit-aaaa-${[676, 26, 1].map(k => String.fromCharCode(97 + (Math.floor(n / k) % 26))).join('')}`

/** The practice Google's starting data (server/tests/fakes/google/seed.ts `GoogleSeed`) and its one client. */
export function practiceGoogle(data: SampleData, nowMs: number, base: string) {
  const meetings = plan(data, nowMs)
  const going = data.people.filter(p => meetings.some(m => m.attendees.includes(p.id)))
  const accepted = (email: string) => ({ email, responseStatus: 'accepted' as const })
  return {
    meetings,
    env: { FAKE_GOOGLE_CLIENT_ID: PRACTICE_CLIENT.clientId, FAKE_GOOGLE_CLIENT_SECRET: PRACTICE_CLIENT.clientSecret, FAKE_GOOGLE_REDIRECT_URIS: `${base}/api/oauth/google/callback` },
    seed: {
      users: going.map((p, i) => ({ email: emailOf(p.id), sub: String(110_000_000_000 + i), name: p.name, givenName: p.name, familyName: '', hd: DOMAIN })),
      events: meetings.map((m, i) => ({
        id: `acbkit${String(i).padStart(6, '0')}`, summary: m.rec.title, start: m.start, end: m.end, organizer: emailOf(m.reader), meetingCode: codeOf(i),
        attendees: [...m.attendees.map(a => accepted(emailOf(a))), ...Array.from({ length: m.rec.held?.outside ?? 0 }, (_, n) => accepted(`guest-${n + 1}@example.org`))],
      })),
      conferences: meetings.map((m, i) => ({
        id: `acb-kit-conf-${i}`, meetingCode: codeOf(i), space: `spaces/acb-kit-${i}`, startTime: m.start, endTime: m.end, participants: m.attendees.map(emailOf),
        smartNotes: [{ id: `acb-kit-note-${i}`, state: 'FILE_GENERATED' as const, docId: `acb-kit-doc-${i}` }], transcripts: [],
      })),
      docs: meetings.map((m, i) => ({
        id: `acb-kit-doc-${i}`, name: m.rec.title, owner: emailOf(m.reader), readers: m.attendees.map(emailOf), createdByMeet: true,
        text: `${m.rec.title}\n${String(m.rec.fields?.summary_text ?? '')}\n`, version: 1, modifiedTime: m.end,
      })),
      mails: [],
    },
  }
}

/** The practice Google, started from `file` with the sample's meetings in it. */
export async function startPracticeGoogle(data: SampleData, base: string, file: string) {
  const { seed, env, meetings } = practiceGoogle(data, Date.now(), base)
  writeFileSync(file, JSON.stringify(seed), { mode: 0o600 })
  return Object.assign(await startGoogle(file, env), { meetings })
}

export interface MeetingsInput {
  base: string
  api: string
  owner: Req
  sessions: Map<string, Session>
  /** The practice Google's address. */
  googleUrl: string
  meetings: Planned[]
  data: SampleData
  /** Sample record id → the server's; the meetings are added to it. */
  recordIds: Record<string, string>
  notes: string[]
  /** The practice Google stays with the company (world.ts `keepGoogle`). */
  keepGoogle?: boolean
}

export async function makeMeetings(i: MeetingsInput): Promise<void> {
  const { base, api, owner } = i
  const as = (person: string) => client(base, i.sessions.get(person)!)
  must(await owner('PUT', `${api}/google/client`, { ...PRACTICE_CLIENT, domain: DOMAIN }), '練習用の Google を登録する')
  const going = [...new Set(i.meetings.flatMap(m => m.attendees))]
  for (const person of going) {
    must(await client(i.googleUrl, null)('POST', '/__fake/sign-in', { email: emailOf(person) }), `${person} が練習用の Google に入る`)
    const start = must(await as(person)('POST', `${api}/me/google/connect`, { features: ['minutes'] }), `${person} が Google をつなぐ`)
    // The kit itself has no outside guard: only the practice Google is ever asked.
    if (new URL(start.authorizeUrl).origin !== new URL(i.googleUrl).origin) throw new Error('サーバーが練習用の Google を使っていません。外へは何も送らずに止めました')
    const consent = await fetch(start.authorizeUrl, { redirect: 'manual' })
    const back = consent.headers.get('location')
    if (!back?.startsWith(`${base}/`)) throw new Error(`${person} の Google の許可が戻ってきませんでした（HTTP ${consent.status}）`)
    const done = await fetch(back, { redirect: 'manual' })
    if (!done.ok) throw new Error(`${person} の Google の許可を保存できませんでした（HTTP ${done.status}）`)
    // Which meetings the AI reads is the sample's to say, not a newcomer's default.
    must(await as(person)('PUT', `${api}/me/minutes/auto-read`, { mode: 'off' }), `${person} の自動で読む設定`)
  }

  for (const m of i.meetings) {
    const { rec, reader } = m
    const me = as(reader)
    if (m.bundle && !i.recordIds[m.bundle]) throw new Error(`${rec.id} をつなぐ「${m.bundle}」が、まだ作れていません（「${m.bundle}」が会議につながる記録を先に要るため、輪になっています）`)
    if (!i.recordIds[rec.id]) must(await me('POST', `${api}/me/minutes/check`, {}), `${rec.id} を予定から見つける`)
    const found = must(await me('POST', `${api}/records/query`, { type: MEETING_TYPE, limit: 200 }), `${rec.id} を探す`)
    const hit = ((found.records ?? found.items ?? []) as Array<{ id: string; fields: Record<string, unknown> }>).find(x => Date.parse(String(x.fields.meeting_at)) === Date.parse(m.start))
    if (!hit) throw new Error(`${rec.id}（${rec.title}）を、${reader} の予定から見つけられませんでした`)
    i.recordIds[rec.id] = hit.id
    if (m.daysAgo !== rec.held?.daysAgo) i.notes.push(`${rec.id} は ${m.daysAgo} 日前の会議として入れました（見本では ${rec.held?.daysAgo} 日前。本体は直近 3 日の会議しか見つけません）`)

    const version = async (): Promise<number> => must(await me('GET', `${api}/records/item/${hit.id}`), `${rec.id} を読む`).record.version
    const ai = async (path: string, body: Record<string, unknown>, what: string) => {
      const token = must(await me('POST', `${api}/me/record-tokens`, { conversationId: 'acb-kit-sample-meeting', agent: 'claude-code', scope: 'act' }), 'AI の合鍵').token as string
      must(await client(base, null)('POST', `/api/records-ai${path}`, { expectedVersion: await version(), ...body }, { authorization: `Bearer ${token}` }), `${rec.id} ${what}`)
    }
    const steps = {
      ask: async () => { must(await me('POST', `${api}/me/minutes/item/${hit.id}/read-request`, {}), `${rec.id} を AI に読ませる`) },
      skip: async () => { must(await me('POST', `${api}/me/minutes/item/${hit.id}/skip`, {}), `${rec.id} を読まない`) },
      start: () => ai(`/item/${hit.id}/actions/start_reading`, {}, 'を読み始める'),
      fail: () => ai(`/item/${hit.id}/actions/fail_reading`, {}, 'を読めなかった'),
      finish: () => ai(`/minutes/${hit.id}/finish`, { args: { summary_text: rec.fields?.summary_text }, findings: [] }, 'を読み終える'),
    }
    for (const step of WAYS[rec.state]) await steps[step]()
    if (m.bundle) await link(m, me, hit.id)
  }
  // Nothing more is asked of Google: the server must not look for it once the practice one is gone.
  if (!i.keepGoogle) must(await owner('PUT', `${api}/google/enabled`, { enabled: false }), '練習用の Google を止める')

  async function link(m: Planned, me: Req, id: string) {
    const bundleId = i.recordIds[m.bundle!]
    const sample = i.data.records.find(r => r.id === m.bundle)
    const state = async (): Promise<string | null> => (await owner('GET', `${api}/records/item/${bundleId}`)).data?.record?.state ?? null
    const before = await state()
    const r = await me('POST', `${api}/me/minutes/item/${id}/bundle`, { bundleId })
    if (r.status >= 400) {
      const inCharge = sample?.fields?.assignee
      const hint = typeof inCharge === 'string' && inCharge !== m.reader ? `。「${m.bundle}」の担当「${inCharge}」を held.attendees に足し、会議の fields.assignee にしてください` : ''
      throw new Error(`${m.rec.id} を「${m.bundle}」につなげませんでした: 会議の担当「${m.reader}」が選びます（${r.body?.error ?? `HTTP ${r.status}`}）${hint}`)
    }
    // The core moves the まとまり to its plugin's step for a meeting just read: told, never put back.
    const after = await state()
    if (after !== before) i.notes.push(`${m.bundle} は、会議 ${m.rec.id} をつないだので、本体が状態を ${before} から ${after} に進めました（見本では ${sample?.state}）`)
  }
}

/**
 * Who has to be added to a sample meeting for a step's AI to see it: a meeting is seen by those who attended only, and
 * the AI at a record is its assignee's or its next actor's. One sentence each; none when every one attended.
 */
export function meetingsNotSeen(data: SampleData, record: string): string[] {
  const f = data.records.find(r => r.id === record)?.fields ?? {}
  const owners = [...new Set([f.assignee, f.next_actor].filter(p => typeof p === 'string'))] as string[]
  return data.records.filter(r => r.type === MEETING_TYPE && [r.links?.bundle].flat().includes(record))
    .flatMap(r => owners.filter(p => !r.held?.attendees.includes(p)).map(p =>
      `会議「${r.id}」は「${record}」につながっていますが、「${record}」の担当「${p}」が出席者にいないので、その人の AI からは見えません。${r.id} の held.attendees に「${p}」を足してください`))
}
