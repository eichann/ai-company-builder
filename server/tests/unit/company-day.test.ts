/**
 * 会社の日付 (shared/core/company-day.ts): a day in the company's time zone, made only from an instant and the zone or
 * from a day the company wrote. #766: between 00:00 and 09:00 in Japan, a UTC day made today's things read as
 * yesterday's (or past due). The decisions are the test names; each was broken once in the PR.
 */
import { describe, expect, it } from 'vitest'
import { companyDateText, companyDayOf, companyDayText, readableDay, companyToday, parseCompanyDay } from '../../shared/core/company-day'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'

const TOKYO = DEFAULT_COMPANY_TIME_ZONE
/** 2026-12-20 08:30 in Japan = 2026-12-19 23:30 UTC. */
const MORNING = Date.parse('2026-12-19T23:30:00.000Z')

describe('会社の今日', () => {
  it('日本の朝9時前でも、会社の今日は日本の日付（UTC の日付にならない）', () => {
    expect(companyToday(MORNING, TOKYO)).toBe('2026-12-20')
    expect(new Date(MORNING).toISOString().slice(0, 10)).toBe('2026-12-19')
  })

  it('日本の夜11時台も、その日のまま', () => {
    expect(companyToday(Date.parse('2026-12-20T14:59:00.000Z'), TOKYO)).toBe('2026-12-20')
    expect(companyToday(Date.parse('2026-12-20T15:00:00.000Z'), TOKYO)).toBe('2026-12-21')
  })

  it('時刻帯の違う会社では、その会社の日付になる', () => {
    expect(companyToday(MORNING, 'America/Los_Angeles')).toBe('2026-12-19')
  })
})

describe('出来事の日（時刻つきの記録から）', () => {
  it('朝8時半の会議は、その日の会議として出る', () => {
    expect(companyDayOf('2026-12-19T23:30:00.000Z', TOKYO)).toBe('2026-12-20')
    expect(companyDateText('2026-12-19T23:30:00.000Z', TOKYO)).toBe('2026年12月20日')
  })

  it('時刻帯の無い時刻は会社の時計で書いた時刻：書いたとおりの日（サーバーの時刻帯で読み直さない）', () => {
    expect(companyDayOf('2026-12-20T08:30', TOKYO)).toBe('2026-12-20')
    expect(companyDayOf('2026-12-19T23:30:00', TOKYO)).toBe('2026-12-19')
    expect(companyDayOf('2026-12-20', TOKYO)).toBe('2026-12-20')
    expect(companyDayOf('2026-02-30T10:00', TOKYO), 'a day that does not exist is not rolled over').toBeNull()
    expect(companyDayOf('2026-02-30T10:00:00Z', TOKYO)).toBeNull()
  })

  it('読めない時刻・知らない時刻帯は日付にしない（推さない）', () => {
    expect(companyDayOf('きのう', TOKYO)).toBeNull()
    expect(companyDayOf(MORNING, 'Mars/Olympus')).toBeNull()
    expect(companyDateText('', TOKYO)).toBe('')
  })
})

describe('会社が書いた日', () => {
  it('期限や休みの日のように会社が書いた日は、そのまま会社の日', () => {
    expect(parseCompanyDay('2026-12-20')).toBe('2026-12-20')
  })

  it('時刻つきの値・ありえない日は、会社の日として受け取らない', () => {
    for (const v of ['2026-12-19T23:30:00.000Z', '2026-02-30', '2026-13-01', '20261220', 20261220, null]) expect(parseCompanyDay(v), String(v)).toBeNull()
  })

  it('日付の表示は年まで出す', () => {
    const day = parseCompanyDay('2027-01-05')
    expect(day && companyDayText(day)).toBe('2027年1月5日')
  })
})

describe('readableDay: a day on a card to be checked', () => {
  it('a real day, with its weekday; anything else is left to be shown as it is written, never guessed', () => {
    expect(readableDay('2027-01-22')).toBe('2027年1月22日（金）')
    for (const v of ['2027-02-30', '1/22', '2027-1-22', '2027-01-22T10:00', ' 2027-01-22', '20270122', '']) expect(readableDay(v), v).toBeNull()
  })
})
