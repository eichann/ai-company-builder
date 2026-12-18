/**
 * The daily send limit's setting (lib/config.ts `mailDailySendLimit`, outbound-mail.md "Daily send limit"): the env
 * value when it is a whole number 1–100000, else 300 — a typo, 0 or a negative value never means "no limit".
 */
import { describe, expect, it } from 'vitest'
import { MAIL_DAILY_SEND_LIMIT_DEFAULT, mailDailySendLimit } from '../../src/lib/config'

describe('MAIL_DAILY_SEND_LIMIT', () => {
  it('defaults to 300 and takes a whole number 1–100000', () => {
    expect(MAIL_DAILY_SEND_LIMIT_DEFAULT).toBe(300)
    expect(mailDailySendLimit({})).toBe(300)
    expect(mailDailySendLimit({ MAIL_DAILY_SEND_LIMIT: '50' })).toBe(50)
    expect(mailDailySendLimit({ MAIL_DAILY_SEND_LIMIT: ' 1000 ' })).toBe(1000)
  })

  it('anything else falls back to 300, never to no limit', () => {
    for (const bad of ['', ' ', '0', '-1', '1.5', 'abc', 'Infinity', '100001', '1e9']) {
      expect(mailDailySendLimit({ MAIL_DAILY_SEND_LIMIT: bad }), bad).toBe(300)
    }
  })
})
