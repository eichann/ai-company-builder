/**
 * The writing-style summary's rules (shared/core/writing-style.ts). What it protects:
 * - the shape: the three choices required, every text one line and cut, at most 8 phrases;
 * - a phrase is a short set expression: longer than 15 → dropped, never cut; a digit, 「」『』 or a column (AD列) →
 *   dropped (a task's content); 「〜してください」 alone stays;
 * - nothing personal is kept: an address, a phone number, a URL, a postal address or a person's name with an
 *   honorific drops that field (a word for anyone — 皆様, お客様, ご担当者様, 部長 — stays);
 * - a pair with too few messages is not made, and only the other audience of the same connector stands in;
 * - another connector's summary never stands in; a set read from disk keeps only known keys;
 * - a summary is made again after a month, or once when it was made before the current method, unless the member
 *   edited it.
 */
import { describe, expect, it } from 'vitest'
import {
  audiencesToSummarize, chooseWritingStyle, looksPersonal, parseKeptWritingStyle, parseWritingStyle, parseWritingStyleSet, writingPhraseProblem,
  writingStyleStale, WRITING_STYLE_METHOD, WRITING_STYLE_MIN_SAMPLES, pickWritingSamples, writingFacts, WRITING_PICK_CHARS, WRITING_PICK_MAX, WRITING_PICK_TEXT_MAX, type KeptWritingStyle, type WritingSample, type WritingStyle,
} from '../../shared/core/writing-style'

const style = (over: Partial<WritingStyle> = {}): WritingStyle => ({
  greeting: 'お疲れさまです。', closing: 'よろしくお願いします。', sentenceLength: 'short', politeness: 'polite', phrases: ['承知しました'], emoji: 'none', notes: '', ...over,
})
const kept = (over: Partial<WritingStyle> = {}, madeAt = '2026-11-01T00:00:00Z', edited = false, method: number | null = WRITING_STYLE_METHOD): KeptWritingStyle =>
  ({ style: style(over), madeAt, sampleCount: 20, edited, ...(method === null ? {} : { method }) })

describe('the shape', () => {
  it('needs the three choices; texts are one line and cut', () => {
    expect(parseWritingStyle({ ...style(), politeness: 'rude' })).toBeNull()
    expect(parseWritingStyle({ ...style(), emoji: undefined })).toBeNull()
    expect(parseWritingStyle('not an object')).toBeNull()
    const p = parseWritingStyle({ ...style(), greeting: 'お疲れさまです。\n本日は', notes: 'あ'.repeat(500), phrases: Array.from({ length: 20 }, (_, i) => `言い回し${'あいうえおかきくけこさしすせそたちつてと'[i]}`) })!
    expect(p.greeting).toBe('お疲れさまです。 本日は')
    expect(Array.from(p.notes)).toHaveLength(200)
    expect(p.phrases).toHaveLength(8)
  })

  it('drops anything personal, field by field', () => {
    for (const bad of ['山田さん', '田中様へ', '山田部長', 'sato@div.example', '03-1234-5678', 'https://example.com/x', '〒100-0001', '千代田区丸の内1丁目', 'Smith様']) {
      expect(looksPersonal(bad), bad).toBe(true)
    }
    for (const fine of ['お疲れさまです。', '皆様', 'お客様', 'ご担当者様', '部長', '仕様どおり', '御社の部長', 'よろしくお願いいたします。', '承知しました']) {
      expect(looksPersonal(fine), fine).toBe(false)
    }
    const p = parseWritingStyle({ ...style(), greeting: '山田さん、お疲れさまです。', phrases: ['承知しました', 'sato@div.example まで', '田中様によろしく'], notes: '署名に 03-1234-5678' })!
    expect(p.greeting).toBe('')
    expect(p.phrases).toEqual(['承知しました'])
    expect(p.notes).toBe('')
  })
})

describe('a phrase is a short set expression, never a task\'s sentence', () => {
  it('longer than 15 code points is dropped, never cut', () => {
    const fifteen = 'あ'.repeat(15)
    const p = parseWritingStyle({ ...style(), phrases: [fifteen, 'い'.repeat(16), 'この件を修正してから共有をお願いします'] })!
    expect(p.phrases).toEqual([fifteen])
    expect(writingPhraseProblem('🙇'.repeat(15))).toBeNull()
  })

  it('a digit, a quoted value or a column-like token is dropped; 「〜してください」 alone stays', () => {
    const p = parseWritingStyle({ ...style(), phrases: ['3日までに', '２件あります', '『反映する』に', '「確定」で', 'AD列を見て', 'A列も', '確認してください', '承知しました', 'PDFで送ります'] })!
    expect(p.phrases).toEqual(['確認してください', '承知しました', 'PDFで送ります'])
    expect(writingPhraseProblem('AD列を見て')).toBe('content')
    expect(writingPhraseProblem('確認してください')).toBeNull()
  })

  it('the owner\'s case: the task sentence of 2026-12-03 leaves nothing behind', () => {
    const p = parseWritingStyle({ ...style(), phrases: ['〜を修正してAD列を『反映する』にしてください'] })!
    expect(p.phrases).toEqual([])
  })
})

describe('which summary', () => {
  const samples = (inside: number, outside: number): WritingSample[] => [
    ...Array.from({ length: inside }, () => ({ text: 'x', at: null, audience: 'inside' as const })),
    ...Array.from({ length: outside }, () => ({ text: 'x', at: null, audience: 'outside' as const })),
  ]

  it('is made only for an audience with enough messages', () => {
    expect(audiencesToSummarize(samples(WRITING_STYLE_MIN_SAMPLES, WRITING_STYLE_MIN_SAMPLES - 1))).toEqual(['inside'])
    expect(audiencesToSummarize(samples(20, 5))).toEqual(['inside', 'outside'])
  })

  it('the one asked for, else the other audience of the same connector, never another connector', () => {
    const set = { mailco: { inside: kept({ greeting: 'おつです' }) }, chatco: { outside: kept({ greeting: 'Hi' }) } }
    expect(chooseWritingStyle(set, 'mailco', 'inside')).toMatchObject({ audience: 'inside', standIn: false, style: { greeting: 'おつです' } })
    expect(chooseWritingStyle(set, 'mailco', 'outside')).toMatchObject({ audience: 'inside', standIn: true })
    expect(chooseWritingStyle({ chatco: set.chatco }, 'mailco', 'outside')).toBeNull()
    expect(chooseWritingStyle(set, 'constructor', 'inside')).toBeNull()
  })

  it('a set from disk keeps only known connectors, audiences and valid summaries', () => {
    const set = parseWritingStyleSet({ mailco: { inside: kept(), outside: { style: { greeting: 'x' } }, extra: kept() }, 'Bad Id': { inside: kept() } })
    expect(Object.keys(set)).toEqual(['mailco'])
    expect(Object.keys(set.mailco)).toEqual(['inside'])
  })

  it('is made again after a month, unless the member edited it', () => {
    const now = Date.parse('2026-12-05T00:00:00Z')
    expect(writingStyleStale(kept({}, '2026-11-20T00:00:00Z'), now)).toBe(false)
    expect(writingStyleStale(kept({}, '2026-11-01T00:00:00Z'), now)).toBe(true)
    expect(writingStyleStale(kept({}, '2026-11-01T00:00:00Z', true), now)).toBe(false)
  })

  it('an automatic summary made before the current method is made again once; one the member corrected is kept', () => {
    const now = Date.parse('2026-12-05T00:00:00Z')
    expect(writingStyleStale(kept({}, '2026-12-01T00:00:00Z', false, null), now)).toBe(true)
    expect(writingStyleStale(kept({}, '2026-12-01T00:00:00Z', false, 1), now)).toBe(true)
    expect(writingStyleStale(kept({}, '2026-12-01T00:00:00Z', true, null), now)).toBe(false)
    // The method survives the file; an older app that rewrites it without the field makes it old again (safe).
    expect(parseKeptWritingStyle(JSON.parse(JSON.stringify(kept({}, '2026-12-01T00:00:00Z'))))?.method).toBe(WRITING_STYLE_METHOD)
    expect(parseKeptWritingStyle({ ...kept({}, '2026-12-01T00:00:00Z'), method: 'x' })?.method).toBeUndefined()
  })
})

describe('choosing what the AI reads (pickWritingSamples) and the counts over all (writingFacts)', () => {
  const at = (i: number) => new Date(Date.parse('2026-10-01T00:00:00Z') + i * 3_600_000).toISOString()
  const s = (text: string, i: number, place?: string): WritingSample => ({ text, at: at(i), audience: 'inside', ...(place ? { place } : {}) })

  it('the same text at most twice; at most 5 from one conversation, the newest kept', () => {
    const repeated = Array.from({ length: 50 }, (_, i) => s('了解です！', i))
    expect(pickWritingSamples(repeated).map(x => x.text)).toEqual(['了解です！', '了解です！'])
    const busy = Array.from({ length: 30 }, (_, i) => s(`返事 ${i}`, i, 'busy'))
    const picked = pickWritingSamples([...busy, s('別の場所', 1, 'quiet')])
    expect(picked.filter(x => x.place === 'busy').map(x => x.text)).toEqual(['返事 25', '返事 26', '返事 27', '返事 28', '返事 29'])
    expect(picked.map(x => x.text)).toContain('別の場所')
  })

  it('every length is represented, spread over time, at most 40 and 16,000 characters, each cut at 600', () => {
    const pool = [
      ...Array.from({ length: 300 }, (_, i) => s(`短い ${i}`, i)),
      s('中くらいの長さの返事です。'.repeat(4), 400),
      s('長'.repeat(1000), 500),
    ]
    const picked = pickWritingSamples(pool)
    expect(picked.length).toBeLessThanOrEqual(WRITING_PICK_MAX)
    expect(picked.some(x => Array.from(x.text).length >= 30 && Array.from(x.text).length <= 150)).toBe(true)
    expect(picked.find(x => x.text.startsWith('長'))?.text).toHaveLength(WRITING_PICK_TEXT_MAX)
    // Spread over time: the oldest and the newest short ones are both read.
    expect(picked.map(x => x.text)).toEqual(expect.arrayContaining(['短い 0', '短い 299']))
    const huge = Array.from({ length: 60 }, (_, i) => s(`${'あ'.repeat(590)}${i}`, i))
    expect(pickWritingSamples(huge).reduce((n, x) => n + Array.from(x.text).length, 0)).toBeLessThanOrEqual(WRITING_PICK_CHARS)
  })

  it('counts over the whole pool, numbers only', () => {
    const f = writingFacts([s('了解です。', 1), s('ありがとう！🙏', 2), s('明日\nよろしく', 3), s(':pray: 助かります', 4)])
    expect(f).toEqual({ count: 4, medianLength: 7, withEmoji: 0.5, withExclamation: 0.25, withLineBreak: 0.25, endsWithPeriod: 0.25 })
  })
})
