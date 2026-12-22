/**
 * 「メールを読む」 through the one door (design 「共通の口」 12/22 §4-2, PR ③): the member's AI reads only the member's own
 * mail with the counterparts of a record they read — never the whole mailbox, never a message without those
 * counterparts, nothing after access is taken away. The door, its AI guards and the mail tools run as in the server;
 * the mail reader and the record's counterparts are fakes that record what they were asked.
 */
import { describe, expect, it } from 'vitest'
import { createOperationsDoor, type AiWho } from '../../src/services/operations/door'
import { MAIL_DAYS_MAX, MAIL_PAGE_MAX, type RecordContacts } from '../../src/services/operations/mail-tools'
import type { MailListQuery, MailMessage, MailReader, MailReadFailure, MailSummary } from '../../src/ports/mail'
import type { Member } from '../../src/services/access'
import type { SafeLog } from '../../src/lib/error-log'
import { notInStep } from '../../src/services/not-in-step'

const member = { companyId: 'c1', userId: 'u1', role: 'member' } as Member
const who: AiWho = { kind: 'ai', agent: 'claude', conversationId: 'conv-1', runId: null }
const DEAL = 'deal-abc123'
const NOW = Date.parse('2026-12-22T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000

const addr = (email: string, name = '') => ({ email, name })
function summary(id: string, from: string, to: string[], extra: Partial<MailSummary> = {}): MailSummary {
  return {
    id, threadId: `t-${id}`, from: addr(from), to: to.map(e => addr(e)), cc: [], subject: `subject ${id}`, receivedAt: `2026-12-2${id.length % 10}T00:00:00Z`,
    messageIdHeader: null, inReplyTo: null, bulk: false, automated: false, ...extra,
  }
}
const message = (s: MailSummary, text: string): MailMessage => ({ ...s, text, truncated: false })

interface Opts {
  contacts?: RecordContacts
  inbox?: MailSummary[]
  sent?: MailSummary[]
  pages?: { inbox?: string | null; sent?: string | null }
  thread?: MailMessage[]
  failure?: MailReadFailure
  gate?: boolean
  now?: () => Member | null
}

function world(opts: Opts = {}) {
  const asked: string[] = []
  const queries: Array<{ label: string; query: MailListQuery }> = []
  const lines: Array<Record<string, unknown>> = []
  const log: SafeLog = { info: (_t, _w, f) => { lines.push({ ...(f ?? {}) }) }, warn: (_t, _w, f) => { lines.push({ ...(f ?? {}) }) } }
  const reader: MailReader = {
    async listMessages(companyId, userId, query) {
      asked.push(`list ${companyId} ${userId} ${query.label}`)
      queries.push({ label: query.label ?? 'inbox', query })
      if (opts.failure) return { ok: false, reason: opts.failure }
      const label = query.label ?? 'inbox'
      return { ok: true, value: { messages: (label === 'sent' ? opts.sent : opts.inbox) ?? [], nextPageToken: opts.pages?.[label] ?? null } }
    },
    async getMessage() { throw new Error('not asked') },
    async getThread(companyId, userId, threadId) {
      asked.push(`thread ${companyId} ${userId} ${threadId}`)
      if (opts.failure) return { ok: false, reason: opts.failure }
      return { ok: true, value: { id: threadId, messages: opts.thread ?? [], more: false } }
    },
  }
  const deps = {
    runRoleRefusal: async () => ((opts.gate ?? true) ? null : notInStep()),
    mail: {
      reader,
      contactsOf: async (m: Member, recordId: string) => {
        asked.push(`contacts ${m.userId} ${recordId}`)
        return opts.contacts ?? { ok: true as const, contacts: [{ email: 'Taro@Client.example' }, { email: null }], still: () => true }
      },
      nowMs: () => NOW,
    },
    log,
  }
  const guarded = new Proxy(deps, { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => { throw new Error(`asked ${String(k)}`) }) })
  const door = createOperationsDoor(guarded as unknown as Parameters<typeof createOperationsDoor>[0])
  const now = opts.now ?? (() => member)
  return {
    door, asked, queries, lines,
    messages: (args: Record<string, unknown>) => door.ai(member, { who, now, op: 'mail.messages', args }),
    thread: (args: Record<string, unknown>) => door.ai(member, { who, now, op: 'mail.thread', args }),
  }
}

const valueOf = (r: Awaited<ReturnType<ReturnType<typeof world>['messages']>>) => {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r.body)}`)
  return r.value.value as { messages: Array<Record<string, unknown>>; cursor: string | null; more?: boolean }
}

describe('メールを読む：受信箱を丸ごとは読まない', () => {
  it('記録に相手のアドレスが無ければ、メールは1通も読まない（空の絞り込みは受信箱全体になるので）', async () => {
    const w = world({ contacts: { ok: true, contacts: [{ email: null }, { email: 'not an address' }], still: () => true } })
    expect(await w.messages({ recordId: DEAL, days: 7 })).toMatchObject({ ok: false, body: { code: 'MAIL_NO_COUNTERPART' } })
    expect(await w.thread({ recordId: DEAL, threadId: 't1' })).toMatchObject({ ok: false, body: { code: 'MAIL_NO_COUNTERPART' } })
    expect(w.asked.filter(a => !a.startsWith('contacts'))).toEqual([])
  })

  it('記録は読めるが相手を読めない時は、理由の分かる一言で、メールは読まない', async () => {
    for (const [reason, code] of [['not-linked', 'MAIL_NO_COUNTERPART'], ['read-not-allowed', 'MAIL_COUNTERPARTS_NOT_ALLOWED'], ['unavailable', 'MAIL_COUNTERPARTS_UNAVAILABLE']]) {
      const w = world({ contacts: { ok: false, reason } })
      expect(await w.messages({ recordId: DEAL, days: 7 })).toMatchObject({ ok: false, body: { code } })
      expect(w.queries).toEqual([])
    }
  })

  it('読めない記録（無い・見られない）は、ほかの断りと同じ答えで、メールは読まない', async () => {
    const w = world({ contacts: { ok: false, reason: 'not-found' } })
    expect(await w.messages({ recordId: DEAL, days: 7 })).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(w.asked).toEqual([`contacts u1 ${DEAL}`])
  })

  it('読み手には、必ず相手のアドレスで絞って、受信と送信の両方を、サーバーの時刻から数えた日数で聞く', async () => {
    const w = world()
    await w.messages({ recordId: DEAL, days: 7 })
    expect(w.queries.map(q => q.label)).toEqual(['inbox', 'sent'])
    for (const { query } of w.queries) {
      expect(query.withAddresses).toEqual(['taro@client.example'])
      expect(query.afterMs).toBe(NOW - 7 * DAY)
      expect(query.max).toBe(MAIL_PAGE_MAX)
    }
  })

  it('読み手が絞らずに返しても、相手の入っていないメールは渡さない（口が1通ずつ確かめる）', async () => {
    const w = world({
      inbox: [summary('a1', 'taro@client.example', ['me@acme.example']), summary('x1', 'boss@other.example', ['me@acme.example'])],
      sent: [summary('s1', 'me@acme.example', ['TARO@client.example']), summary('x2', 'me@acme.example', ['friend@else.example'])],
    })
    const v = valueOf(await w.messages({ recordId: DEAL, days: 7 }))
    expect(v.messages.map(m => m.id).sort()).toEqual(['a1', 's1'])
    expect(v.messages.find(m => m.id === 'a1')?.direction).toBe('received')
    expect(v.messages.find(m => m.id === 's1')?.direction).toBe('sent')
  })

  it('一覧は見出しだけ：本文の欄は無い。同じメールは1つにまとめる', async () => {
    const one = summary('a1', 'taro@client.example', ['me@acme.example'])
    const w = world({ inbox: [one], sent: [one] })
    const v = valueOf(await w.messages({ recordId: DEAL, days: 7 }))
    expect(v.messages).toHaveLength(1)
    expect(Object.keys(v.messages[0]).sort()).toEqual(['cc', 'direction', 'from', 'id', 'receivedAt', 'subject', 'threadId', 'to'])
  })
})

describe('メールを読む：続きのページ', () => {
  it('続きは、同じ記録・同じ相手・同じ時刻からで、読み終えた側は読み直さない', async () => {
    const first = world({ inbox: [summary('a1', 'taro@client.example', [])], pages: { inbox: 'p2', sent: null } })
    const cursor = valueOf(await first.messages({ recordId: DEAL, days: 30 })).cursor
    expect(cursor).not.toBeNull()
    const next = world({ inbox: [summary('a2', 'taro@client.example', [])] })
    const v = valueOf(await next.messages({ recordId: DEAL, days: 1, cursor }))
    expect(next.queries).toEqual([{ label: 'inbox', query: expect.objectContaining({ pageToken: 'p2', afterMs: NOW - 30 * DAY, withAddresses: ['taro@client.example'] }) }])
    expect(v.cursor).toBeNull()
  })

  it('別の記録の続き・相手が変わった後の続き・作った覚えのない続きは断り、何も読まない', async () => {
    const first = world({ inbox: [], pages: { inbox: 'p2', sent: 'q2' } })
    const cursor = valueOf(await first.messages({ recordId: DEAL, days: 30 })).cursor!
    const other = world()
    expect(await other.messages({ recordId: 'deal-zzz999', days: 7, cursor })).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    const moved = world({ contacts: { ok: true, contacts: [{ email: 'someone@else.example' }], still: () => true } })
    expect(await moved.messages({ recordId: DEAL, days: 7, cursor })).toMatchObject({ ok: false })
    const forged = world()
    expect(await forged.messages({ recordId: DEAL, days: 7, cursor: 'bm90LWEtY3Vyc29y' })).toMatchObject({ ok: false })
    expect([...other.queries, ...moved.queries, ...forged.queries]).toEqual([])
  })

  it('続きの時刻を書き換えて、読める日数（90日）より前や先を読ませることはできない', async () => {
    const first = world({ inbox: [], pages: { inbox: 'p2', sent: null } })
    const cursor = valueOf(await first.messages({ recordId: DEAL, days: 7 })).cursor!
    const made = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    for (const t of [0, NOW - 200 * DAY, NOW + DAY]) {
      const w = world()
      expect(await w.messages({ recordId: DEAL, days: 7, cursor: Buffer.from(JSON.stringify({ ...made, t })).toString('base64url') })).toMatchObject({ ok: false })
      expect(w.queries).toEqual([])
    }
  })
})

describe('メールを読む：読んでいる間に取り上げられたら、何も出ていかない', () => {
  it('相手の記録を読む権利が、読んでいる間に無くなったら断る', async () => {
    const w = world({ inbox: [summary('a1', 'taro@client.example', [])], contacts: { ok: true, contacts: [{ email: 'taro@client.example' }], still: () => false } })
    expect(await w.messages({ recordId: DEAL, days: 7 })).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    const t = world({ thread: [message(summary('a1', 'taro@client.example', []), 'hello')], contacts: { ok: true, contacts: [{ email: 'taro@client.example' }], still: () => false } })
    expect(await t.thread({ recordId: DEAL, threadId: 't1' })).toMatchObject({ ok: false })
  })

  it('AI の鍵が、読んでいる間に取り消されたら断る', async () => {
    let calls = 0
    const w = world({ inbox: [summary('a1', 'taro@client.example', [])], now: () => (++calls > 1 ? null : member) })
    expect(await w.messages({ recordId: DEAL, days: 7 })).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
  })

  it('手順がメールを読むと宣言していなければ、記録の相手も受信箱も読まない', async () => {
    const w = world({ gate: false })
    expect(await w.messages({ recordId: DEAL, days: 7 })).toMatchObject({ ok: false, body: { code: 'NOT_IN_STEP' } })
    expect(w.asked).toEqual([])
  })
})

describe('メールを読む：スレッド', () => {
  it('スレッドの中でも、相手が From・To・Cc に入ったメールだけを本文つきで渡し、ほかは渡さない', async () => {
    const w = world({
      thread: [
        message(summary('m1', 'taro@client.example', ['me@acme.example']), 'from the client'),
        message(summary('m2', 'me@acme.example', ['colleague@acme.example']), 'internal note'),
        message(summary('m3', 'me@acme.example', ['x@other.example'], { cc: [addr('taro@client.example')] }), 'reply with cc'),
      ],
    })
    const v = valueOf(await w.thread({ recordId: DEAL, threadId: 't1' }))
    expect(v.messages.map(m => [m.id, m.fromCounterpart, m.text])).toEqual([['m1', true, 'from the client'], ['m3', false, 'reply with cc']])
    expect(v.messages.every(m => !('direction' in m))).toBe(true)
    expect(v.more).toBe(true)
  })

  it('相手のいないスレッドは、無いのと同じ答え', async () => {
    const w = world({ thread: [message(summary('m2', 'me@acme.example', ['colleague@acme.example']), 'internal')] })
    expect(await w.thread({ recordId: DEAL, threadId: 't1' })).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
  })
})

describe('メールを読む：そのほか', () => {
  it('頼める日数の上限は、続きの時刻を確かめる上限と同じ', async () => {
    const w = world()
    expect(await w.messages({ recordId: DEAL, days: MAIL_DAYS_MAX })).toMatchObject({ ok: true })
    expect(await w.messages({ recordId: DEAL, days: MAIL_DAYS_MAX + 1 })).toMatchObject({ ok: false })
  })

  it('読めない理由は、メンバーに分かる一言で返す', async () => {
    expect(await world({ failure: 'not-connected' }).messages({ recordId: DEAL, days: 7 })).toMatchObject({ ok: false, body: { code: 'MAIL_READ_OFF' } })
    expect(await world({ failure: 'stopped' }).messages({ recordId: DEAL, days: 7 })).toMatchObject({ ok: false, body: { code: 'MAIL_READ_STOPPED' } })
    expect(await world({ failure: 'unavailable' }).thread({ recordId: DEAL, threadId: 't1' })).toMatchObject({ ok: false, body: { code: 'MAIL_UNAVAILABLE' } })
  })

  it('プラグインの画面とスマホには開いていない', async () => {
    const w = world()
    expect(await w.door.bridge(member, { pluginId: 'p', version: '1.0.0', op: 'mail.messages', args: { recordId: DEAL, days: 7 } })).toMatchObject({ ok: false, body: { code: 'UNKNOWN_OP' } })
    expect(await w.door.phone(member, { op: 'mail.thread', args: { recordId: DEAL, threadId: 't1' } })).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(w.asked).toEqual([])
  })

  it('跡には、アドレス・件名・本文を残さない', async () => {
    const w = world({ inbox: [summary('a1', 'taro@client.example', ['me@acme.example'])] })
    await w.messages({ recordId: DEAL, days: 7 })
    const text = JSON.stringify(w.lines)
    expect(w.lines).toHaveLength(1)
    expect(text).not.toMatch(/@|subject|client/i)
  })
})
