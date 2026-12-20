/**
 * 「返事の下書きを、わたしの書き方に合わせる」 on the server (services/mail/writing-samples.ts, google-writing.ts;
 * shared/core/writing-style.ts). What it protects:
 * - the core asks the role, never a tool: only the connector serving `mail` / `chat` in the member's company now,
 *   and only when it declares the capability `sent_samples` — another registered connector, one serving another
 *   company, or one without the capability hands nothing;
 * - nothing is read without the member's own permission (`readable` false → refused, `recentSent` never called);
 * - Gmail's reader: only replies (`In-Reply-To`), only the member's own words (the quoted conversation, a forwarded
 *   part, `>` lines cut off), machine mail and mail to nobody else left out, 身内 = every other address of the company's
 *   domains, at most the asked number, at most 100 listed and 30 read in full, a refusal of the read → not allowed;
 * - what ACB sent as the member is never a sample (acb-sends.ts): its recorded id, ACB's own Message-ID, and around a
 *   send whose id is not known (its place, else any place, from a minute before to a day after) — Gmail and Slack;
 *   only the member's own send rows count, read from the real repository;
 * - the summary key for a thread: the serving connector's id and its judgement of the other side;
 * - Slack's reader (end to end in tests/integration/threads.test.ts): a place where no one else's workspace shows is
 *   left out (neither 身内 nor よそ), a thread is よそ when anyone of another workspace is in it and unknown when
 *   someone's workspace is not known, the reads stop at their limit, and a refusal of the permission ends the making.
 */
import { describe, expect, it, vi } from 'vitest'
import { memberSaid, sendOutcomeOf, type SendOutcome } from '../../shared/core/send-outcome'
import { resolveRole, type RoleCandidate, type RoleServing } from '../../shared/core/connector-roles'
import { audienceOfAddresses, createGoogleSentSamples, ownWords } from '../../src/services/google-writing'
import { createWritingSamples } from '../../src/services/mail/writing-samples'
import { createSlackSentSamples, notASample, parseSlackRef, slackSampleText } from '../../src/services/slack-writing'
import { createAcbSends, sentByAcb } from '../../src/services/mail/acb-sends'
import type { AcbSend } from '../../src/ports/sent-samples'
import type { MailMessage, MailReader, MailSummary } from '../../src/ports/mail'
import type { SentSamplesReader } from '../../src/ports/sent-samples'

const member = (companyId = 'co-a', userId = 'u-sato') => ({ companyId, userId, role: 'member' })

/** A role resolver over fixed candidates per company (the real `resolveRole`). */
function rolesOf(byCompany: Record<string, RoleCandidate[]>) {
  const asked: string[] = []
  return {
    asked,
    resolve: async (companyId: string, role: 'mail' | 'chat' | 'calendar' | 'meetings', operation: string | null = null) => {
      asked.push(companyId)
      return resolveRole(role, operation, byCompany[companyId] ?? [], null)
    },
  }
}
const mailServing = (capabilities: string[] = ['sent_samples']): RoleServing => ({ role: 'mail', operations: ['read', 'send'], capabilities })

function reader(over: Partial<SentSamplesReader> = {}): SentSamplesReader & { sent: ReturnType<typeof vi.fn> } {
  const sent = vi.fn(async () => ({ ok: true as const, samples: [{ text: 'お疲れさまです。', at: null, audience: 'inside' as const }] }))
  return { readable: async () => true, recentSent: sent, audienceOf: () => 'outside', ...over, sent } as never
}

/** What a provider's answer of each stored word looks like (finishSend takes the checked outcome). */
const OUTCOME_OF: Record<'sent' | 'unknown' | 'not-sent' | 'refused', SendOutcome> = {
  sent: sendOutcomeOf({ ok: true }), unknown: sendOutcomeOf({ ok: false, kind: 'unknown' }),
  'not-sent': sendOutcomeOf({ ok: false, kind: 'not-sent' }), refused: sendOutcomeOf({ ok: false, kind: 'refused' }),
}

describe('the core asks the role, never a tool', () => {
  it('lists and reads only the connector serving the role in this company, with the capability', async () => {
    const roles = rolesOf({ 'co-a': [{ connectorId: 'mailco', servings: [mailServing()], usable: true }] })
    const ws = createWritingSamples({ roles, labelOf: id => `L:${id}` })
    const mail = reader()
    const other = reader()
    ws.register('mailco', mail)
    ws.register('elsewhere', other)
    const sources = await ws.sources(member())
    expect(sources.ok && sources.value.sources).toEqual([{ connectorId: 'mailco', label: 'L:mailco', readable: true }])
    const r = await ws.samples(member(), 'mailco')
    expect(r.ok && r.value.samples).toHaveLength(1)
    // Registered on the server but serving no role here: the one 404, nothing read.
    const no = await ws.samples(member(), 'elsewhere')
    expect(no.ok ? null : no.body.code).toBe('WRITING_SOURCE_NOT_FOUND')
    expect(other.sent).not.toHaveBeenCalled()
    // Asked for the member's own company only.
    expect(new Set(roles.asked)).toEqual(new Set(['co-a']))
  })

  it('a connector without the capability, or serving only another company, hands nothing', async () => {
    const roles = rolesOf({
      'co-a': [{ connectorId: 'mailco', servings: [mailServing([])], usable: true }],
      'co-b': [{ connectorId: 'mailco', servings: [mailServing()], usable: true }],
    })
    const ws = createWritingSamples({ roles, labelOf: id => id })
    const mail = reader()
    ws.register('mailco', mail)
    const sources = await ws.sources(member('co-a'))
    expect(sources.ok && sources.value.sources).toEqual([])
    const r = await ws.samples(member('co-a'), 'mailco')
    expect(r.ok ? null : r.body.code).toBe('WRITING_SOURCE_NOT_FOUND')
    expect(mail.sent).not.toHaveBeenCalled()
    expect(await ws.keyForThread(member('co-a'), 'mail', [])).toBeNull()
  })

  it('a connector switched off serves no role: nothing read', async () => {
    const ws = createWritingSamples({ roles: rolesOf({ 'co-a': [{ connectorId: 'mailco', servings: [mailServing()], usable: false }] }), labelOf: id => id })
    const mail = reader()
    ws.register('mailco', mail)
    const r = await ws.samples(member(), 'mailco')
    expect(r.ok).toBe(false)
    expect(mail.sent).not.toHaveBeenCalled()
  })

  it('without the member\'s own permission nothing is read', async () => {
    const ws = createWritingSamples({ roles: rolesOf({ 'co-a': [{ connectorId: 'mailco', servings: [mailServing()], usable: true }] }), labelOf: id => id })
    const mail = reader({ readable: async () => false })
    ws.register('mailco', mail)
    const sources = await ws.sources(member())
    expect(sources.ok && sources.value.sources[0].readable).toBe(false)
    const r = await ws.samples(member(), 'mailco')
    expect(r.ok ? null : [r.kind, r.body.code]).toEqual(['conflict', 'WRITING_SOURCE_NOT_READABLE'])
    expect(mail.sent).not.toHaveBeenCalled()
  })

  it('the history turned off reaches a connector not serving now (turned off by an admin meanwhile); on only the serving ones', async () => {
    const roles = rolesOf({ 'co-a': [{ connectorId: 'chatco', servings: [{ role: 'chat', operations: ['receive', 'reply'], capabilities: ['sent_samples'] }], usable: false }] })
    const ws = createWritingSamples({ roles, labelOf: id => id })
    const set = vi.fn(async () => true)
    ws.register('chatco', reader({ setHistory: set }))
    expect((await ws.setHistory(member(), { on: true })).ok).toBe(true)
    expect(set).not.toHaveBeenCalled()
    expect((await ws.setHistory(member(), { on: false })).ok).toBe(true)
    expect(set).toHaveBeenCalledWith('co-a', 'u-sato', false)
    expect(await ws.setHistory(member(), { on: 'yes' })).toMatchObject({ ok: false, kind: 'bad-request' })
  })

  it('a thread\'s key is the serving connector and its judgement; none without one', async () => {
    const ws = createWritingSamples({ roles: rolesOf({ 'co-a': [{ connectorId: 'mailco', servings: [mailServing()], usable: true }] }), labelOf: id => id })
    ws.register('mailco', reader({ audienceOf: () => 'inside' }))
    expect(await ws.keyForThread(member(), 'mail', [])).toEqual({ connectorId: 'mailco', audience: 'inside' })
    expect(await ws.keyForThread(member(), 'chat', [])).toBeNull()
    expect(() => ws.register('mailco', reader())).toThrow()
  })
})

const summary = (id: string, to: string[], over: Partial<MailSummary> = {}): MailSummary => ({
  id, threadId: `t-${id}`, from: { email: 'sato@div.example', name: '' }, to: to.map(email => ({ email, name: '' })), cc: [],
  subject: 's', receivedAt: '2026-11-20T00:00:00Z', messageIdHeader: null, inReplyTo: '<before@x.example>', bulk: false, automated: false, ...over,
})

function gmail(list: MailSummary[], texts: Record<string, string>, over: Partial<MailReader> = {}) {
  const get = vi.fn(async (_c: string, _u: string, id: string) => ({ ok: true as const, value: { ...list.find(m => m.id === id)!, text: texts[id] ?? '', truncated: false } as MailMessage }))
  const mail = {
    listMessages: vi.fn(async () => ({ ok: true as const, value: { messages: list, nextPageToken: null } })),
    getMessage: get, ...over,
  } as unknown as Pick<MailReader, 'listMessages' | 'getMessage'> & { getMessage: typeof get }
  return mail
}

describe('Gmail\'s reader of the member\'s own sent mail', () => {
  const deps = (mail: Pick<MailReader, 'listMessages' | 'getMessage'>, ready = true, acb: AcbSend[] = []) => ({
    mail, ready: async () => ready, internalDomains: () => ['div.example'], emailOf: () => 'sato@div.example', acbSends: () => acb, nowMs: () => Date.parse('2026-11-28T00:00:00Z'),
  })

  it('only the member\'s own words: quoted and forwarded parts cut off', () => {
    expect(ownWords('了解です。\n明日送ります。\n\n2026年11月27日(木) 10:00 山田 <y@a.example>:\n> 資料をください')).toBe('了解です。\n明日送ります。')
    expect(ownWords('Thanks!\n\nOn Thu, Nov 27, 2026 at 10:00 AM Yamada <y@a.example> wrote:\n> please')).toBe('Thanks!')
    expect(ownWords('転送します。\n\n---------- Forwarded message ---------\nFrom: x')).toBe('転送します。')
    expect(ownWords('本文\n> 引用\nつづき')).toBe('本文\nつづき')
    expect(ownWords('本文です\n-- \n山田太郎\n03-1234-5678')).toBe('本文です')
    // Gmail folds a long 「On … wrote:」 onto two lines; the name and address go too.
    expect(ownWords('OK!\n\nOn Thu, Nov 27, 2026 at 10:00 AM Yamada Taro\n<yamada@a.example> wrote:\n> please')).toBe('OK!')
    // A line of the member's own that ends with a colon is not an attribution.
    expect(ownWords('以下の通りです：\n> 引用したい一文\n- 一つ目')).toBe('以下の通りです：\n- 一つ目')
  })

  it('身内 only when every other address is of the company\'s domains', () => {
    expect(audienceOfAddresses(['a@div.example', 'sato@div.example'], 'sato@div.example', ['div.example'])).toBe('inside')
    expect(audienceOfAddresses(['a@div.example', 'b@a-corp.example'], 'sato@div.example', ['div.example'])).toBe('outside')
    // A look-alike sub-domain is someone else.
    expect(audienceOfAddresses(['a@sub.div.example'], null, ['div.example'])).toBe('outside')
    expect(audienceOfAddresses(['sato@div.example'], 'sato@div.example', ['div.example'])).toBeNull()
  })

  it('leaves out machine mail and mail to nobody else, stops at max, and reads the Sent label only', async () => {
    const list = [
      summary('m1', ['a@div.example']),
      summary('m2', ['b@a-corp.example']),
      summary('m3', ['c@a-corp.example'], { automated: true }),
      summary('m4', ['sato@div.example']),
      summary('m5', ['d@div.example']),
    ]
    const mail = gmail(list, { m1: 'お疲れさまです。', m2: 'いつもお世話になっております。', m3: '不在のため自動で返信しています', m4: '自分あてのメモ', m5: '了解！' })
    const r = await createGoogleSentSamples(deps(mail)).recentSent('co-a', 'u-sato', 3)
    expect(r).toEqual({ ok: true, samples: [
      { text: 'お疲れさまです。', at: '2026-11-20T00:00:00Z', audience: 'inside' },
      { text: 'いつもお世話になっております。', at: '2026-11-20T00:00:00Z', audience: 'outside' },
      { text: '了解！', at: '2026-11-20T00:00:00Z', audience: 'inside' },
    ] })
    expect(mail.listMessages).toHaveBeenCalledWith('co-a', 'u-sato', expect.objectContaining({ label: 'sent' }))
    expect(mail.getMessage.mock.calls.map(c => c[2])).toEqual(['m1', 'm2', 'm5'])
    // Stops at max.
    expect((await createGoogleSentSamples(deps(gmail(list, { m1: 'お疲れさまです。', m2: 'はい' }))).recentSent('co-a', 'u-sato', 1) as { samples: unknown[] }).samples).toHaveLength(1)
  })

  it('only a reply is a sample: a new mail (a script\'s report, an announcement) is not', async () => {
    const list = [summary('m1', ['a@div.example'], { inReplyTo: null }), summary('m2', ['a@div.example'])]
    const mail = gmail(list, { m1: '■週次レポート', m2: '了解です' })
    const r = await createGoogleSentSamples(deps(mail)).recentSent('co-a', 'u-sato', 20)
    expect(r).toEqual({ ok: true, samples: [{ text: '了解です', at: '2026-11-20T00:00:00Z', audience: 'inside' }] })
    expect(mail.getMessage.mock.calls.map(c => c[2])).toEqual(['m2'])
  })

  it('never a mail ACB sent for the member: its Gmail id, ACB\'s Message-ID, or around a send whose id is not known', async () => {
    const at = (h: number) => new Date(Date.parse('2026-11-20T00:00:00Z') + h * 3_600_000).toISOString()
    const list = [
      summary('acb1', ['b@a-corp.example']),
      summary('acb2', ['b@a-corp.example'], { messageIdHeader: '<acb.s123@div.example>' }),
      summary('t1', ['b@a-corp.example'], { threadId: 'th-unknown', receivedAt: at(3) }),
      summary('t2', ['b@a-corp.example'], { threadId: 'th-unknown', receivedAt: at(30) }),
      summary('t3', ['b@a-corp.example'], { threadId: 'th-other', receivedAt: at(3) }),
      summary('own', ['b@a-corp.example']),
    ]
    const texts = { acb1: 'ACB1', acb2: 'ACB2', t1: 'T1 window', t2: 'T2 later', t3: 'T3 other thread', own: 'OWN mail' }
    const acb: AcbSend[] = [{ id: 'acb1', place: null, startedAt: at(0) }, { id: null, place: 'th-unknown', startedAt: at(0) }]
    const r = await createGoogleSentSamples(deps(gmail(list, texts), true, acb)).recentSent('co-a', 'u-sato', 20)
    expect(r.ok && r.samples.map(s => s.text)).toEqual(['T2 later', 'T3 other thread', 'OWN mail'])
    // An id-less send whose thread is not known either: every mail in its window.
    const wide = await createGoogleSentSamples(deps(gmail(list, texts), true, [{ id: null, place: null, startedAt: at(0) }])).recentSent('co-a', 'u-sato', 20)
    expect(wide.ok && wide.samples.map(s => s.text)).toEqual(['T2 later'])
  })

  it('lists at most 100 (two pages) and reads at most 30 in full', async () => {
    const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => summary(`p${from + i}`, ['a@div.example']))
    const listMessages = vi.fn(async (_c: string, _u: string, q: { pageToken?: string; max?: number }) => ({
      ok: true as const, value: q.pageToken ? { messages: page(50, q.max!), nextPageToken: 'tok3' } : { messages: page(0, q.max!), nextPageToken: 'tok2' },
    }))
    // Every body is empty after the member's own words: each costs a full read and none is kept.
    const getMessage = vi.fn(async (_c: string, _u: string, id: string) => ({ ok: true as const, value: { ...summary(id, ['a@div.example']), text: '> quoted only', truncated: false } as MailMessage }))
    const r = await createGoogleSentSamples(deps({ listMessages, getMessage } as never)).recentSent('co-a', 'u-sato', 20)
    expect(r).toEqual({ ok: true, samples: [] })
    expect(getMessage).toHaveBeenCalledTimes(30)
    // Replies are few: only new mails listed — two pages, 100 in all, then it stops.
    const news = vi.fn(async (_c: string, _u: string, q: { pageToken?: string; max?: number }) => ({
      ok: true as const, value: { messages: page(0, q.max!).map(m => ({ ...m, inReplyTo: null })), nextPageToken: 'more' },
    }))
    await createGoogleSentSamples(deps({ listMessages: news, getMessage } as never)).recentSent('co-a', 'u-sato', 20)
    expect(news.mock.calls.map(c => [c[2].max, c[2].pageToken ?? null])).toEqual([[50, null], [50, 'more']])
  })

  it('a refused read is not allowed; readable follows the member\'s 受信を読む', async () => {
    const mail = gmail([], {}, { listMessages: vi.fn(async () => ({ ok: false as const, reason: 'turned-off' as const })) })
    const g = createGoogleSentSamples(deps(mail, false))
    expect(await g.readable('co-a', 'u-sato')).toBe(false)
    expect(await g.recentSent('co-a', 'u-sato', 20)).toEqual({ ok: false, reason: 'not-allowed' })
  })

  it('judges a thread by every address in it but the member\'s own', () => {
    const g = createGoogleSentSamples(deps(gmail([], {})))
    expect(g.audienceOf('co-a', 'u-sato', [{ mine: false, fromAddress: 'a@div.example', to: ['sato@div.example'], cc: [] }])).toBe('inside')
    expect(g.audienceOf('co-a', 'u-sato', [
      { mine: false, fromAddress: 'a@div.example', to: ['sato@div.example'], cc: ['x@a-corp.example'] },
    ])).toBe('outside')
  })
})

describe('Slack\'s reader of the member\'s own messages', () => {
  const NOW = Date.parse('2026-11-28T00:00:00Z')
  const ts = (n: number) => `${Math.floor(NOW / 1000) - n * 60}.000100`
  function slackReader(answers: (method: string, channel: string) => Record<string, unknown> | 'refused', refs: string[], acb: AcbSend[] = []) {
    const calls: string[] = []
    const userCall = vi.fn(async (_c: string, _u: string, req: { method: string; params: Record<string, string> }) => {
      calls.push(`${req.method}:${req.params.channel}`)
      const a = answers(req.method, req.params.channel)
      return a === 'refused' ? { ok: false as const, kind: 'not-sent' as const, reason: 'feature-off' } : { ok: true as const, json: a }
    })
    const grant = { status: 'active', scopes: ['im:history', 'mpim:history', 'channels:history', 'groups:history', 'users:read', 'users:read.email'], featuresOff: [], accountEmail: 'sato@div.example' }
    const r = createSlackSentSamples({
      slack: { userCall } as never,
      companyData: { forCompany: () => ({ connectors: { grant: () => grant }, inbox: { recentSourceRefs: () => refs } }) } as never,
      slackData: { forCompany: () => ({ app: () => ({ teamId: 'T0DIV', enabled: true }), slackUserOfEmail: () => 'U0SATO' }) } as never,
      readsIncoming: () => true,
      acbSends: () => acb,
      nowMs: () => NOW,
    })
    return { r, calls }
  }

  it('a DM where no one else\'s workspace shows hands nothing; a known colleague makes it 身内', async () => {
    const mine = { ts: ts(1), user: 'U0SATO', text: 'りょうかいです' }
    const alone = slackReader(() => ({ messages: [mine] }), ['slack:D0A:' + ts(1)])
    expect(await alone.r.recentSent('co', 'u', 20)).toEqual({ ok: true, samples: [] })
    const withColleague = slackReader(() => ({ messages: [mine, { ts: ts(2), user: 'U0TWO', team: 'T0DIV', text: 'x' }] }), ['slack:D0A:' + ts(1)])
    expect((await withColleague.r.recentSent('co', 'u', 20))).toMatchObject({ ok: true, samples: [{ text: 'りょうかいです', audience: 'inside' }] })
    // Someone whose workspace Slack does not give: never guessed as 身内.
    const unknown = slackReader(() => ({ messages: [mine, { ts: ts(2), user: 'U0TWO', team: 'T0DIV', text: 'x' }, { ts: ts(3), user: 'U0X', text: 'y' }] }), ['slack:D0A:' + ts(1)])
    expect(await unknown.r.recentSent('co', 'u', 20)).toEqual({ ok: true, samples: [] })
    const guest = slackReader(() => ({ messages: [mine, { ts: ts(3), user: 'U0X', text: 'y' }, { ts: ts(4), user: 'U0G', user_team: 'T0GUEST', text: 'z' }] }), ['slack:D0A:' + ts(1)])
    expect(await guest.r.recentSent('co', 'u', 20)).toMatchObject({ ok: true, samples: [{ audience: 'outside' }] })
  })

  it('never a reply ACB posted for the member: its (channel, ts), or around a send whose ts is not known', async () => {
    const colleague = { ts: ts(500), user: 'U0TWO', team: 'T0DIV', text: 'x' }
    const messages = [
      { ts: ts(1), user: 'U0SATO', text: 'ACB POSTED' },
      { ts: ts(2), user: 'U0SATO', text: 'SAME TS ELSEWHERE' },
      { ts: ts(10), user: 'U0SATO', text: 'IN WINDOW' },
      { ts: ts(3000), user: 'U0SATO', text: 'DAYS BEFORE' },
      colleague,
    ]
    const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()
    const read = (acb: AcbSend[]) => slackReader(() => ({ messages }), ['slack:D0A:' + ts(1)], acb).r.recentSent('co', 'u', 20)
    const texts = async (acb: AcbSend[]) => { const r = await read(acb); return r.ok ? r.samples.map(s => s.text) : r }
    expect(await texts([])).toEqual(['ACB POSTED', 'SAME TS ELSEWHERE', 'IN WINDOW', 'DAYS BEFORE'])
    // The recorded ts in this channel; the same ts in another channel is someone else's message.
    expect(await texts([{ id: ts(1), place: 'D0A', startedAt: at(1) }, { id: ts(2), place: 'C0OTHER', startedAt: at(2) }])).toEqual(['SAME TS ELSEWHERE', 'IN WINDOW', 'DAYS BEFORE'])
    // A send whose ts is not known: its channel from a minute before to a day after.
    expect(await texts([{ id: null, place: 'D0A', startedAt: at(20) }])).toEqual(['DAYS BEFORE'])
    expect(await texts([{ id: null, place: 'C0OTHER', startedAt: at(20) }])).toEqual(['ACB POSTED', 'SAME TS ELSEWHERE', 'IN WINDOW', 'DAYS BEFORE'])
  })

  it('a reply ACB posts while the samples are being read is left out too (the sends are read after each read)', async () => {
    let posted = false
    const userCall = vi.fn(async () => { posted = true; return { ok: true as const, json: { messages: [{ ts: ts(1), user: 'U0SATO', text: 'ACB JUST POSTED' }, { ts: ts(2), user: 'U0TWO', team: 'T0DIV', text: 'x' }] } } })
    const grant = { status: 'active', scopes: ['im:history', 'mpim:history', 'channels:history', 'groups:history', 'users:read', 'users:read.email'], featuresOff: [], accountEmail: 'sato@div.example' }
    const r = createSlackSentSamples({
      slack: { userCall } as never,
      companyData: { forCompany: () => ({ connectors: { grant: () => grant }, inbox: { recentSourceRefs: () => ['slack:D0A:' + ts(1)] } }) } as never,
      slackData: { forCompany: () => ({ app: () => ({ teamId: 'T0DIV', enabled: true }), slackUserOfEmail: () => 'U0SATO' }) } as never,
      readsIncoming: () => true,
      acbSends: () => (posted ? [{ id: ts(1), place: 'D0A', startedAt: new Date(NOW).toISOString() }] : []),
      nowMs: () => NOW,
    })
    expect(await r.recentSent('co', 'u', 20)).toEqual({ ok: true, samples: [] })
  })

  it('reads each DM once and stops at its limit; a refused permission ends the making', async () => {
    const refs = Array.from({ length: 40 }, (_, i) => `slack:D0${String.fromCharCode(65 + (i % 20))}X:${ts(i)}`)
    const many = slackReader(() => ({ messages: [] }), refs)
    await many.r.recentSent('co', 'u', 20)
    expect(many.calls.length).toBe(12)
    expect(new Set(many.calls).size).toBe(12)
    const refused = slackReader(() => 'refused', ['slack:D0A:' + ts(1)])
    expect(await refused.r.recentSent('co', 'u', 20)).toEqual({ ok: false, reason: 'not-allowed' })
  })

  it('a thread is よそ with anyone of another workspace, 身内 when all are known to be of the company, else unknown', () => {
    const { r } = slackReader(() => ({}), [])
    const p = (external?: boolean, mine = false) => ({ mine, fromAddress: null, to: [], cc: [], ...(external === undefined ? {} : { external }) })
    expect(r.audienceOf('co', 'u', [p(false), p(true)])).toBe('outside')
    expect(r.audienceOf('co', 'u', [p(false), p(undefined, true)])).toBe('inside')
    expect(r.audienceOf('co', 'u', [p(false), p(undefined)])).toBeNull()
    expect(r.audienceOf('co', 'u', [p(undefined, true)])).toBeNull()
  })

  it('takes only the inbox\'s Slack pointers', () => {
    expect(parseSlackRef('slack:D0AB:1793400000.000100')).toEqual({ channel: 'D0AB', ts: '1793400000.000100' })
    for (const bad of ['gmail:abc', 'slack:../x:1.1', 'slack:D0AB:1793400000.000100:x', 'slack:d0ab:1793400000.000100']) expect(parseSlackRef(bad)).toBeNull()
  })
})

describe('what ACB sent as the member, from the real repository (acb-sends.ts)', () => {
  const TS = '2026-11-20T00:00:00.000Z'
  const HASH = `sha256:${'0'.repeat(64)}`
  async function world() {
    const Database = (await import('better-sqlite3')).default
    const { initDatabase } = await import('../../src/db')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const conn = new Database(':memory:')
    initDatabase(conn)
    for (const id of ['co-a', 'co-b']) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u-owner', TS, TS)
    const companyData = sqliteCompanyData(conn)
    let n = 0
    /** One draft of `by` with one send row that ends `outcome` (its provider id `id`). */
    const send = (companyId: string, by: string, fields: Record<string, unknown>, outcome: 'sent' | 'unknown' | 'not-sent' | 'refused' | 'sending', id: string | null, canonical?: string) => {
      const h = companyData.forCompany(companyId)
      const messageId = `outbound_message-${String(++n).padStart(4, '0')}`
      h.outbound.insertMail({ messageId, authorId: by, fromEmail: 'x@div.example', meetingId: null, bundleId: null, createdAt: TS, finishedAt: null, bodyDeletedAt: null })
      conn.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)').run(companyId, messageId, 'sent', JSON.stringify(fields), TS)
      if (canonical) h.fixedPayloads.insert({ ownerKind: 'outbound_message', ownerId: messageId, version: 1, canonical, hash: HASH, createdAt: TS })
      const sendId = `send-${n}`
      expect(h.outbound.startSend({ id: sendId, messageId, version: 1, hash: HASH, by, startedAt: TS, outcome: 'sending', reason: null, providerMessageId: null, finishedAt: null })).toBe(true)
      if (outcome !== 'sending') h.outbound.finishSend(sendId, OUTCOME_OF[outcome], null, id, TS)
    }
    return { companyData, send }
  }

  it('every send of the member that went, is going or may have gone; never another member\'s or company\'s, never one not sent', async () => {
    const { companyData, send } = await world()
    send('co-a', 'u-sato', { channel: 'email' }, 'sent', 'gm-1', JSON.stringify({ reply: { threadId: 'th-1' } }))
    send('co-a', 'u-sato', { channel: 'email' }, 'unknown', null)
    send('co-a', 'u-sato', { channel: 'email' }, 'sending', null)
    send('co-a', 'u-sato', { channel: 'email' }, 'not-sent', null)
    send('co-a', 'u-sato', { channel: 'email' }, 'refused', null)
    send('co-a', 'u-tanaka', { channel: 'email' }, 'sent', 'gm-tanaka')
    send('co-b', 'u-sato', { channel: 'email' }, 'sent', 'gm-other-company')
    send('co-a', 'u-sato', { channel: 'slack', slack_thread: 'C0SALES:1793400000.000100' }, 'sent', '1793400100.000200')
    send('co-a', 'u-sato', { channel: 'slack', slack_thread: 'D0DM:1793400000.000100' }, 'unknown', null)
    const of = createAcbSends({ companyData })
    const since = Date.parse('2026-11-01T00:00:00Z')
    expect(of('mail')('co-a', 'u-sato', since)).toEqual([
      { id: 'gm-1', place: 'th-1', startedAt: TS },
      { id: null, place: null, startedAt: TS },
      { id: null, place: null, startedAt: TS },
    ])
    expect(of('chat')('co-a', 'u-sato', since)).toEqual([
      { id: '1793400100.000200', place: 'C0SALES', startedAt: TS },
      { id: null, place: 'D0DM', startedAt: TS },
    ])
    // Sends that started before the look-back are not read.
    expect(of('mail')('co-a', 'u-sato', Date.parse('2026-11-21T00:00:00Z'))).toEqual([])
  })

  it('more sends than it reads: every message is left out (none missed)', () => {
    const rows = (limit: number) => Array.from({ length: limit }, (_, i) => ({ id: `s${i}`, messageId: `outbound_message-${i}`, version: 1, hash: HASH, by: 'u-sato', startedAt: TS, outcome: 'sent', reason: null, providerMessageId: `gm-${i}`, finishedAt: TS }))
    const companyData = { forCompany: () => ({ outbound: { sendsBy: (_u: string, _s: string, limit: number) => rows(limit) }, records: { states: () => [] }, fixedPayloads: { latestOf: () => [] } }) } as never
    const sends = createAcbSends({ companyData })('chat')('co-a', 'u-sato', 0)
    expect(sentByAcb(sends, { id: 'any', place: 'C0ANY', atMs: Date.parse('2020-01-01T00:00:00Z') })).toBe(true)
  })

  it('「送られていた」 settled by the person keeps no Gmail id: excluded around its start', async () => {
    const { companyData, send } = await world()
    send('co-a', 'u-sato', { channel: 'email' }, 'unknown', null)
    companyData.forCompany('co-a').outbound.resolveSend('send-1', memberSaid(true), TS)
    const sends = createAcbSends({ companyData })('mail')('co-a', 'u-sato', 0)
    expect(sends).toEqual([{ id: null, place: null, startedAt: TS }])
    expect(sentByAcb(sends, { id: 'anything', place: 'th-x', atMs: Date.parse(TS) + 3_600_000 })).toBe(true)
    expect(sentByAcb(sends, { id: 'anything', place: 'th-x', atMs: Date.parse(TS) + 25 * 3_600_000 })).toBe(false)
    expect(sentByAcb(sends, { id: 'anything', place: 'th-x', atMs: Date.parse(TS) - 2 * 60_000 })).toBe(false)
  })
})

describe('Slack\'s history read (自分が送ったメッセージを探す)', () => {
  const NOW = Date.parse('2026-12-03T00:00:00Z')
  const ts = (minutesAgo: number) => `${Math.floor(NOW / 1000) - minutesAgo * 60}.000100`
  const SCOPES = ['im:history', 'mpim:history', 'channels:history', 'groups:history', 'users:read', 'users:read.email', 'search:read']
  type Match = Record<string, unknown>
  function historyReader(opts: { matches?: Match[]; pages?: number; scopes?: string[]; off?: string[]; reads?: boolean; acb?: AcbSend[]; facts?: Record<string, { team: string | null; isBot: boolean } | null> } = {}) {
    const calls: Array<{ method: string; params: Record<string, string>; scope: string }> = []
    const userCall = vi.fn(async (_c: string, _u: string, req: { method: string; params: Record<string, string>; scope: string }) => {
      calls.push(req)
      return { ok: true as const, json: { messages: { matches: opts.matches ?? [], paging: { page: Number(req.params.page), pages: opts.pages ?? 1, total: (opts.matches ?? []).length } } } }
    })
    const looked: string[] = []
    const grant = { status: 'active', scopes: opts.scopes ?? SCOPES, featuresOff: opts.off ?? [], accountEmail: 'sato@div.example' }
    const r = createSlackSentSamples({
      slack: { userCall } as never,
      companyData: { forCompany: () => ({ connectors: { grant: () => grant }, inbox: { recentSourceRefs: () => [] } }) } as never,
      slackData: { forCompany: () => ({ app: () => ({ teamId: 'T0DIV', enabled: true }), slackUserOfEmail: () => 'U0SATO' }) } as never,
      readsIncoming: () => opts.reads ?? true,
      acbSends: () => opts.acb ?? [],
      nowMs: () => NOW,
      names: {
        cachedFacts: () => null,
        factsOf: async (_c: string, id: string) => { looked.push(id); return opts.facts?.[id] ?? null },
      },
      placeOf: ch => `place-of-${ch}`,
      setOwnHistory: () => true,
    })
    return { r, calls, looked }
  }
  const channel = (id: string, over: Match = {}): Match => ({ id, is_im: false, is_ext_shared: false, is_org_shared: false, name: `name-${id}`, ...over })
  const match = (text: string, ch: Match, over: Match = {}): Match => ({ type: 'message', user: 'U0SATO', ts: ts(5), text, channel: ch, ...over })

  it('asks Slack exactly one search — her own messages after a day within 92 days — and keeps only what she posted', async () => {
    const { r, calls } = historyReader({ matches: [match('了解です！', channel('C0GEN')), match('他人の発言', channel('C0GEN'), { user: 'U0TWO' }), match('ボットです', channel('C0GEN'), { bot_id: 'B1' })] })
    const page = await r.history!('co', 'u', { afterDay: '2020-01-01', page: 1 })
    expect(calls).toEqual([expect.objectContaining({
      method: 'search.messages', scope: 'search:read',
      params: { query: 'from:<@U0SATO> after:2026-09-02', sort: 'timestamp', sort_dir: 'desc', count: '100', page: '1' },
    })])
    expect(page).toEqual({ ok: true, samples: [{ text: '了解です！', at: new Date(Number(ts(5)) * 1000).toISOString(), audience: 'inside', place: 'place-of-C0GEN' }], next: null, total: 3 })
    // A later day is kept as asked.
    await r.history!('co', 'u', { afterDay: '2026-11-01', page: 2 })
    expect(calls[1].params.query).toBe('from:<@U0SATO> after:2026-11-01')
  })

  it('身内 / よそ by the conversation; a shared one of another kind, a missing flag, a bot or an unknown DM partner left out', async () => {
    const { r, looked } = historyReader({
      matches: [
        match('CHANNEL inside', channel('C0IN')),
        match('CONNECT outside', channel('C0EXT', { is_ext_shared: true })),
        match('GRID left out', channel('C0ORG', { is_org_shared: true })),
        match('NOFLAG left out', { id: 'C0NOFLAG', is_im: false }),
        match('DM colleague', { id: 'D0A', is_im: true, user: 'U0TWO' }),
        match('DM guest', { id: 'D0B', is_im: true, user: 'U0GUEST' }),
        match('DM bot', { id: 'D0C', is_im: true, user: 'U0BOT' }),
        match('DM slackbot', { id: 'D0D', is_im: true, user: 'USLACKBOT' }),
        match('DM unknown', { id: 'D0E', is_im: true, user: 'U0WHO' }),
        // An Enterprise Grid shared DM: left out even with a colleague of the workspace on the other side.
        match('GRID DM left out', { id: 'D0F', is_im: true, user: 'U0TWO', is_org_shared: true }),
      ],
      facts: { U0TWO: { team: 'T0DIV', isBot: false }, U0GUEST: { team: 'T0OTHER', isBot: false }, U0BOT: { team: 'T0DIV', isBot: true }, U0WHO: null },
    })
    const page = await r.history!('co', 'u', { afterDay: '2026-11-01', page: 1 })
    expect(page.ok && page.samples.map(s => [s.text, s.audience])).toEqual([
      ['CHANNEL inside', 'inside'], ['CONNECT outside', 'outside'], ['DM colleague', 'inside'], ['DM guest', 'outside'],
    ])
    expect(looked).not.toContain('USLACKBOT')
  })

  it('a reply ACB posted for her, and around a send whose ts is not known, is never a sample', async () => {
    const { r } = historyReader({
      matches: [match('ACB POSTED', channel('C0A'), { ts: ts(1) }), match('IN WINDOW', channel('C0B'), { ts: ts(10) }), match('HERS', channel('C0C'), { ts: ts(10) })],
      acb: [{ id: ts(1), place: 'C0A', startedAt: new Date(NOW).toISOString() }, { id: null, place: 'C0B', startedAt: new Date(NOW - 30 * 60_000).toISOString() }],
    })
    const page = await r.history!('co', 'u', { afterDay: '2026-11-01', page: 1 })
    expect(page.ok && page.samples.map(s => s.text)).toEqual(['HERS'])
  })

  it('no name of a person or a channel in a sample; a command, links only or mostly code is not one', () => {
    expect(slackSampleText('<@U0TWO|田中> さん <#C0SECRET|極秘案件> の件、<https://x.example/deal/9|見積書> を見ました &amp; OK')).toBe('@Slack の人 さん #チャンネル の件、（リンク） を見ました & OK')
    expect(slackSampleText('<!here> <!subteam^S1|@営業部> どうぞ')).toBe('@here  どうぞ')
    expect(notASample('/remind me 9am')).toBe(true)
    expect(notASample('@Slack の人 （リンク）')).toBe(true)
    expect(notASample('```\nconst a = 1\nconst b = 2\n```\nok')).toBe(true)
    expect(notASample('了解です')).toBe(false)
  })

  it('without the permission, with it off, or without 読む: nothing searched', async () => {
    for (const [opts, reason] of [[{ scopes: SCOPES.filter(s => s !== 'search:read') }, 'history-off'], [{ off: ['own_history'] }, 'history-off'], [{ reads: false }, 'not-allowed'], [{ off: ['read'] }, 'not-allowed']] as const) {
      const { r, calls } = historyReader(opts)
      expect(await r.history!('co', 'u', { afterDay: '2026-11-01', page: 1 }), JSON.stringify(opts)).toEqual({ ok: false, reason })
      expect(calls).toEqual([])
    }
    expect(await historyReader({ off: ['own_history'] }).r.historyState!('co', 'u')).toBe('off')
    expect(await historyReader({ scopes: SCOPES.filter(s => s !== 'search:read') }).r.historyState!('co', 'u')).toBe('not-granted')
    expect(await historyReader({ reads: false }).r.historyState!('co', 'u')).toBeNull()
  })

  it('pages up to 20; a page beyond is never asked', async () => {
    const { r, calls } = historyReader({ pages: 50 })
    expect(await r.history!('co', 'u', { afterDay: '2026-11-01', page: 19 })).toMatchObject({ ok: true, next: 20 })
    expect(await r.history!('co', 'u', { afterDay: '2026-11-01', page: 20 })).toMatchObject({ ok: true, next: null })
    expect(await r.history!('co', 'u', { afterDay: '2026-11-01', page: 21 })).toEqual({ ok: false, reason: 'unavailable' })
    expect(calls).toHaveLength(2)
    expect(await historyReader({ pages: 3 }).r.history!('co', 'u', { afterDay: '2026-11-01', page: 3 })).toMatchObject({ ok: true, next: null })
  })
})
