/**
 * ACB's standard for outside events (`shared/core/outside-events.ts`, `.claude/rules/webhooks.md`): what a
 * counterpart reads and builds to — Standard Webhooks on the wire, ACB's envelope inside. The signature vector below
 * is published in the design memo: a change here is a change of a released contract. The declaration's side (the
 * `standard_webhooks` scheme, typed event fields) is checked here too.
 */
import { describe, expect, it } from 'vitest'
import { createHmac } from 'crypto'
import {
  OUTSIDE_TEST_EVENT_TYPE, outsideSignedContent, outsideTimestampFresh, outsideWindowSeconds, readOutsideEnvelope, webhookHeadersOk,
  webhookSecretKey, webhookSignatures, type OutsideFieldRule,
} from '../../../shared/core/outside-events'
import { parsePluginManifest } from '../../../shared/core/plugins'

const DECLARED: Record<string, Record<string, OutsideFieldRule>> = {
  mail_arrived: {
    thread_ref: { kind: 'id', required: true },
    message_ref: { kind: 'id', required: false },
    queue: { kind: 'code', values: ['cs', 'sales'], required: false },
    priority: { kind: 'number', required: false },
    urgent: { kind: 'boolean', required: false },
    due: { kind: 'date', required: false },
  },
}

describe('the signature (Standard Webhooks)', () => {
  it('signs `<id>.<timestamp>.<exact body>` with the base64-decoded secret — the published vector', () => {
    const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
    const id = 'evt_1'
    const timestamp = '1764579600'
    const body = '{"id":"evt_1","version":1,"type":"mail_arrived","occurred_at":"2026-12-01T09:00:00Z","data":{"thread_ref":"T-123"}}'
    expect(outsideSignedContent(id, timestamp, body)).toBe(`evt_1.1764579600.${body}`)
    const key = webhookSecretKey(secret) as string
    const signature = createHmac('sha256', Buffer.from(key, 'base64')).update(outsideSignedContent(id, timestamp, body), 'utf8').digest('base64')
    expect(`v1,${signature}`).toBe('v1,kqnL4iRBFtP8DolOhYGaYeoNQE6yYa4nMGV2S2mtlC8=')
  })

  it('reads only `v1` signatures, several of them (a rotation), at most five', () => {
    const s = (c: string) => `v1,${c.repeat(43)}=`
    expect(webhookSignatures(`${s('a')} ${s('b')}`)).toEqual([`${'a'.repeat(43)}=`, `${'b'.repeat(43)}=`])
    expect(webhookSignatures(`v1a,${'a'.repeat(43)}= ${s('c')}`)).toEqual([`${'c'.repeat(43)}=`])
    expect(webhookSignatures([s('a'), s('b'), s('c'), s('d'), s('e'), s('f')].join(' '))).toHaveLength(5)
    for (const bad of [undefined, '', 'v1,', `v1,${'a'.repeat(44)}`, `sha256=${'a'.repeat(64)}`, `v2,${'a'.repeat(43)}=`]) expect(webhookSignatures(bad), String(bad)).toBeNull()
  })

  it('takes the id and timestamp headers only in their shape, and a whsec_ secret only', () => {
    expect(webhookHeadersOk('evt_1', '1764579600')).toBe(true)
    for (const [id, t] of [[undefined, '1'], ['evt_1', undefined], ['a/b', '1'], ['evt_1', '17.5'], ['evt_1', '-1']] as const) expect(webhookHeadersOk(id, t)).toBe(false)
    expect(webhookSecretKey('whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw')).toBe('MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw')
    expect(webhookSecretKey('MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw')).toBeNull()
    expect(webhookSecretKey('whsec_short')).toBeNull()
  })

  it('a window of the declared minutes, on either side; nothing past an hour', () => {
    expect(outsideWindowSeconds('5m')).toBe(300)
    expect(outsideWindowSeconds('2h')).toBeNull()
    const now = 1_764_579_600_000
    expect(outsideTimestampFresh('1764579300', now, 300)).toBe(true)
    expect(outsideTimestampFresh('1764579299', now, 300)).toBe(false)
    expect(outsideTimestampFresh('1764579901', now, 300)).toBe(false)
  })
})

describe('the envelope', () => {
  const base = { id: 'evt_1', version: 1, type: 'mail_arrived', occurred_at: '2026-12-01T18:00:00+09:00', data: { thread_ref: 'T-1', queue: 'cs' } }

  it('keeps the declared fields of their shape, normalizes the time, drops the rest', () => {
    const read = readOutsideEnvelope({ ...base, data: { ...base.data, subject: 'secret words', message_ref: null, priority: 2, urgent: true, due: '2026-12-02' }, extra: 1 }, DECLARED)
    expect(read).toEqual({ ok: true, event: { externalId: 'evt_1', version: 1, type: 'mail_arrived', occurredAt: '2026-12-01T09:00:00.000Z', test: false,
      fields: { thread_ref: 'T-1', queue: 'cs', message_ref: null, priority: 2, urgent: true, due: '2026-12-02' } } })
    // A field that did not come and is not required is simply absent.
    expect(readOutsideEnvelope({ ...base, data: { thread_ref: 'T-1' } }, DECLARED)).toMatchObject({ ok: true, event: { fields: { thread_ref: 'T-1' } } })
  })

  it('a test event needs no declaration and keeps nothing of its data', () => {
    expect(readOutsideEnvelope({ ...base, type: OUTSIDE_TEST_EVENT_TYPE, data: { note: 'hello' } }, DECLARED))
      .toEqual({ ok: true, event: { externalId: 'evt_1', version: 1, type: 'acb.test', occurredAt: '2026-12-01T09:00:00.000Z', fields: {}, test: true } })
  })

  it('a type not declared, and a version this build does not read, are their own refusals', () => {
    expect(readOutsideEnvelope({ ...base, type: 'payment_failed' }, DECLARED)).toEqual({ ok: false, error: 'UNKNOWN_EVENT_TYPE' })
    expect(readOutsideEnvelope({ ...base, type: 'constructor' }, DECLARED)).toEqual({ ok: false, error: 'UNKNOWN_EVENT_TYPE' })
    expect(readOutsideEnvelope({ ...base, version: 2 }, DECLARED)).toEqual({ ok: false, error: 'UNSUPPORTED_VERSION' })
    // A type is a plain name: anything else is a malformed envelope, never an ignored type.
    for (const type of ['', 'a b', 'メール', 'x'.repeat(65), '-x']) expect(readOutsideEnvelope({ ...base, type }, DECLARED), type).toEqual({ ok: false, error: 'BAD_ENVELOPE' })
  })

  it('refuses a missing required field, free text in a typed field, and every other shape problem', () => {
    const bad = [
      null, [], { ...base, id: undefined }, { ...base, id: 'a/b' }, { ...base, version: undefined }, { ...base, version: '1' }, { ...base, version: 1.5 },
      { ...base, occurred_at: '2026-12-01' }, { ...base, data: [] },
      // required
      { ...base, data: { queue: 'cs' } }, { ...base, data: { thread_ref: null } }, { ...base, data: undefined },
      // an id field holding text or an address
      { ...base, data: { thread_ref: 'お問い合わせの本文です' } }, { ...base, data: { thread_ref: 'someone@example.com' } }, { ...base, data: { thread_ref: 'a b' } },
      // a code outside its list, a number as text, a date that is not one
      { ...base, data: { thread_ref: 'T-1', queue: 'other' } }, { ...base, data: { thread_ref: 'T-1', priority: '2' } },
      { ...base, data: { thread_ref: 'T-1', urgent: 'yes' } }, { ...base, data: { thread_ref: 'T-1', due: 'tomorrow' } },
      { ...base, data: { thread_ref: { a: 1 } } },
    ]
    for (const raw of bad) expect(readOutsideEnvelope(raw, DECLARED), JSON.stringify(raw)).toEqual({ ok: false, error: 'BAD_ENVELOPE' })
  })
})

describe('the declaration', () => {
  const connector = (extra: string) => `id: sample-x
label: 見本
version: 1.0.0
kind: official
contract: 3
service: sample-x
base_url: https://x.sample.example/api
${extra}`
  const errorsOf = (text: string) => { const r = parsePluginManifest(text); return r.ok ? [] : r.errors }

  it('standard_webhooks fixes its headers: the declaration writes only the window', () => {
    const ok = parsePluginManifest(connector('signature: { scheme: standard_webhooks, max_age: 5m }\n'))
    expect(ok.ok && ok.value.calling?.signature).toEqual({ scheme: 'standard_webhooks', header: 'webhook-signature', timestampHeader: 'webhook-timestamp', maxAge: '5m' })
    expect(errorsOf(connector('signature: { scheme: standard_webhooks, header: X-Sig, max_age: 5m }\n')).join()).toMatch(/決まっています/)
    expect(errorsOf(connector('signature: { scheme: standard_webhooks, max_age: 2h }\n')).join()).toMatch(/max_age/)
  })

  it('an event field may say its shape, its codes and that it is required — and nothing free-form', () => {
    const ok = parsePluginManifest(connector('events:\n  e:\n    fields:\n      r: { class: normal, keep: pointer, kind: id, required: true }\n      q: { class: normal, keep: summary, kind: code, values: [cs, sales] }\n'))
    expect(ok.ok && ok.value.events?.e.fields).toEqual({
      r: { dataClass: 'normal', keep: 'pointer', outside: false, kind: 'id', required: true },
      q: { dataClass: 'normal', keep: 'summary', outside: false, kind: 'code', values: ['cs', 'sales'] },
    })
    expect(errorsOf(connector('events:\n  e:\n    fields:\n      r: { class: normal, keep: pointer, kind: text }\n')).join()).toMatch(/kind/)
    expect(errorsOf(connector('events:\n  e:\n    fields:\n      q: { class: normal, keep: summary, kind: code }\n')).join()).toMatch(/values/)
    expect(errorsOf(connector('events:\n  e:\n    fields:\n      q: { class: normal, keep: summary, kind: id, values: [a] }\n')).join()).toMatch(/values/)
    // Only an event's field takes them: a call's returns do not.
    expect(errorsOf(connector('calls:\n  c:\n    label: x\n    kind: read\n    path: "/x/{id}"\n    inputs: { id: { kind: id, class: normal } }\n    returns: { a: { class: normal, keep: none, kind: id } }\n')).length).toBeGreaterThan(0)
  })
})
