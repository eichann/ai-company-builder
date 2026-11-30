/**
 * ACB's standard for outside events (`shared/core/outside-events.ts`, `.claude/rules/outside-events.md`): what a
 * counterpart reads and builds to. The signature vector below is published in the design memo — a change here is a
 * change of a released contract.
 */
import { describe, expect, it } from 'vitest'
import { createHmac } from 'crypto'
import {
  OUTSIDE_SIGNATURE_PREFIX, outsideSignatureHeadersOk, outsideSignedText, outsideTimestampFresh, outsideWindowSeconds, readOutsideEnvelope,
} from '../../../shared/core/outside-events'

const DECLARED = { mail_arrived: ['thread_ref', 'message_ref', 'queue'] }

describe('the signature (hmac_sha256_ts_body)', () => {
  it('signs `<timestamp>.<exact body>` — the published vector', () => {
    const secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    const timestamp = '1764579600'
    const body = '{"id":"evt_1","type":"mail_arrived","occurred_at":"2026-12-01T09:00:00Z","data":{"thread_ref":"T-123"}}'
    expect(outsideSignedText(timestamp, body)).toBe(`1764579600.${body}`)
    const signature = OUTSIDE_SIGNATURE_PREFIX + createHmac('sha256', secret).update(outsideSignedText(timestamp, body), 'utf8').digest('hex')
    expect(signature).toBe('sha256=eb7d14035e0036279c2bab4f4fc1be9b9c9de7b1ab47847560aee944e5737b4c')
  })

  it('takes only the scheme\'s header shapes', () => {
    const hex = 'a'.repeat(64)
    expect(outsideSignatureHeadersOk('1764579600', `sha256=${hex}`)).toBe(true)
    for (const [t, s] of [[undefined, `sha256=${hex}`], ['1764579600', undefined], ['17645.79600', `sha256=${hex}`], ['1764579600', `v0=${hex}`],
      ['1764579600', `sha256=${hex.toUpperCase()}`], ['1764579600', `sha256=${hex}0`], ['-1', `sha256=${hex}`]] as const) {
      expect(outsideSignatureHeadersOk(t, s), `${t} ${s}`).toBe(false)
    }
  })

  it('a window of the declared minutes, on either side; nothing past an hour', () => {
    expect(outsideWindowSeconds('5m')).toBe(300)
    expect(outsideWindowSeconds('1h')).toBe(3600)
    expect(outsideWindowSeconds('2h')).toBeNull()
    expect(outsideWindowSeconds('soon')).toBeNull()
    const now = 1_764_579_600_000
    expect(outsideTimestampFresh('1764579600', now, 300)).toBe(true)
    expect(outsideTimestampFresh('1764579300', now, 300)).toBe(true)
    expect(outsideTimestampFresh('1764579299', now, 300)).toBe(false)
    expect(outsideTimestampFresh('1764579901', now, 300)).toBe(false)
  })
})

describe('the envelope', () => {
  const base = { id: 'evt_1', type: 'mail_arrived', occurred_at: '2026-12-01T18:00:00+09:00', data: { thread_ref: 'T-1', queue: 'cs' } }

  it('keeps the declared fields, normalizes the time, drops the rest', () => {
    const read = readOutsideEnvelope({ ...base, data: { ...base.data, subject: 'secret words', message_ref: null }, extra: 1 }, DECLARED)
    expect(read).toEqual({ ok: true, event: { externalId: 'evt_1', type: 'mail_arrived', occurredAt: '2026-12-01T09:00:00.000Z', fields: { thread_ref: 'T-1', queue: 'cs', message_ref: null } } })
    expect(readOutsideEnvelope({ ...base, data: undefined }, DECLARED)).toMatchObject({ ok: true, event: { fields: {} } })
    // A declared field that did not come is simply absent.
    expect(readOutsideEnvelope({ ...base, data: { queue: 'cs' } }, DECLARED)).toMatchObject({ ok: true, event: { fields: { queue: 'cs' } } })
  })

  it('a type not declared is its own refusal', () => {
    expect(readOutsideEnvelope({ ...base, type: 'payment_failed' }, DECLARED)).toEqual({ ok: false, error: 'UNKNOWN_EVENT_TYPE' })
    expect(readOutsideEnvelope({ ...base, type: 'constructor' }, DECLARED)).toEqual({ ok: false, error: 'UNKNOWN_EVENT_TYPE' })
    expect(readOutsideEnvelope({ ...base, type: 'toString' }, DECLARED)).toEqual({ ok: false, error: 'UNKNOWN_EVENT_TYPE' })
  })

  it('refuses every other shape problem', () => {
    const bad = [
      null, [], 'x', { ...base, id: undefined }, { ...base, id: '' }, { ...base, id: 'a/b' }, { ...base, id: 'x'.repeat(129) }, { ...base, id: 7 },
      { ...base, type: 3 }, { ...base, occurred_at: '2026-12-01' }, { ...base, occurred_at: '2026-13-45T99:00:00Z' },
      { ...base, data: [] }, { ...base, data: 'x' },
      { ...base, data: { thread_ref: { a: 1 } } }, { ...base, data: { thread_ref: ['a'] } }, { ...base, data: { thread_ref: 'x'.repeat(257) } },
      { ...base, data: { thread_ref: Number.NaN } },
    ]
    for (const raw of bad) expect(readOutsideEnvelope(raw, DECLARED), JSON.stringify(raw)).toEqual({ ok: false, error: 'BAD_ENVELOPE' })
    expect(readOutsideEnvelope({ ...base, data: { thread_ref: 'x'.repeat(256), queue: 3, message_ref: true } }, DECLARED).ok).toBe(true)
  })
})
