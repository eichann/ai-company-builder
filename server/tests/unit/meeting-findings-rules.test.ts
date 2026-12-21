/** What may be kept of a meeting's minutes (shared/core/meeting-findings.ts), against documents as the provider gives them. */
import { describe, expect, it } from 'vitest'
import { keepHeadAndTail } from '../../../shared/core/minutes'
import { FINDING_QUOTES_TOTAL_MAX, checkFindings, type MeetingFindingInput, type MinutesDocument } from '../../../shared/core/meeting-findings'

const NOTES = `${'前置きの話をした。'.repeat(200)}\n対象を営業部全体に広げ、見積は150万円に改める。\n`
const TRANSCRIPT = `00:05:12\n佐藤 健: その場合、お見積は150万円になります。\n鈴木 一郎: はい、10:00から始めて、その金額で進めたいと思います。\n${'鈴木 一郎: そうですね。\n'.repeat(200)}`
const DOCS: MinutesDocument[] = [{ kind: 'notes', text: NOTES }, { kind: 'transcript', text: TRANSCRIPT }]
const f = (over: Partial<MeetingFindingInput> = {}): MeetingFindingInput => ({ text: '金額は150万円で合意', quote: '見積は150万円に改める', saidBy: null, ...over })
const problems = (...a: Parameters<typeof checkFindings>) => checkFindings(...a).problems
const problem = (over: Partial<MeetingFindingInput>, docs = DOCS) => problems([f(over)], docs)[0]?.problem ?? null

describe('what a finding must be to be kept', () => {
  it('the quote is in the minutes word for word (spacing aside), inside one document', () => {
    expect(problem({})).toBeNull()
    expect(problem({ quote: '見積は 150万円に　改める' })).toBe('quote-not-found')
    expect(problem({ quote: '見積は180万円に改める' })).toBe('quote-not-found')
    // The end of one document and the beginning of the next are not one sentence.
    expect(problem({ quote: '150万円に改める。 00:05:12' })).toBe('quote-not-found')
  })

  it('lengths are bounded: a statement of 120, a quote of 6 to 300, a name of 60', () => {
    expect(problem({ text: 'あ'.repeat(120) })).toBeNull()
    expect(problem({ text: 'あ'.repeat(121) })).toBe('text-length')
    expect(problem({ text: '' })).toBe('text-length')
    expect(problem({ quote: '150万円' })).toBe('quote-length')
    expect(problem({ quote: '前置きの話をした。'.repeat(34) })).toBe('quote-length')
    expect(problem({ saidBy: 'あ'.repeat(61) })).toBe('speaker-length')
  })

  it('a statement may not be the quote again, which it would outlive; an ordinary phrase both hold is no reason to lose it', () => {
    const quote = '対象を営業部全体に広げ、見積は150万円に改める。'
    expect(problem({ quote, text: quote })).toBe('quote-in-text')
    expect(problem({ quote: '見積は150万円に改める', text: '来月から見積は150万円に改める方向' })).toBeNull()
    const long = '前置きの話をした。'.repeat(8)
    expect(problem({ quote: long, text: `まとめると${long.slice(0, 40)}` })).toBe('quote-in-text')
    expect(problem({ quote: long, text: `まとめると${long.slice(0, 39)}` })).toBeNull()
  })

  it('who said it does not travel in the quote: the 「名前:」 it begins with, whole or cut, is left off; a quote over two speakers is refused', () => {
    for (const quote of ['佐藤 健: その場合、お見積は150万円になります。', '健: その場合、お見積は150万円になります。']) {
      expect(checkFindings([f({ quote })], DOCS).keep.map(k => k.quote), quote).toEqual(['その場合、お見積は150万円になります。'])
    }
    expect(problem({ quote: 'お見積は150万円になります。 鈴木 一郎: はい、10:00から' })).toBe('speaker-in-quote')
    expect(problem({ quote: 'はい、10:00から始めて' })).toBeNull()
    // Only where a name stands in the transcript: a time after a line that ends in one, and notes writing 「名前：」, are words.
    const docs: MinutesDocument[] = [
      { kind: 'transcript', text: `研修のご相談 - 2026/11/05 14:00 JST - 文字起こし\n鈴木: 14:00から打ち合わせです。\n15:30に終わる予定です。\n${'鈴木: そうですね。\n'.repeat(60)}` },
      { kind: 'notes', text: '前半の担当は鈴木：資料の用意。' },
    ]
    for (const quote of ['14:00から打ち合わせです。', '15:30に終わる予定です。', '前半の担当は鈴木：資料の用意。']) expect(checkFindings([f({ quote })], docs).keep.map(k => k.quote)).toEqual([quote])
  })

  it('a statement may name people, the one who said it too: a fact about someone is what later work needs', () => {
    expect(problem({ quote: 'その場合、お見積は150万円になります。', saidBy: '佐藤 健', text: '決めるのは佐藤 健さん' })).toBeNull()
  })

  it('all quotes together stay within a fifth of the minutes and 3000 characters: the ones over it are named, the ones within stay', () => {
    const short: MinutesDocument[] = [{ kind: 'notes', text: 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほ'.repeat(2) }] // 60 characters → 12
    expect(problems([f({ quote: 'あいうえおか' }), f({ quote: 'きくけこさし' }), f({ quote: 'すせそたちつ' })], short)).toEqual([{ index: 2, problem: 'over-limit' }])
    const lines = Array.from({ length: 20 }, (_, i) => `${i}番目の話`.padEnd(200, '話'))
    const long: MinutesDocument[] = [{ kind: 'notes', text: `${lines.join('\n')}\n${'余白'.repeat(20_000)}` }]
    const over = problems(lines.map(quote => f({ quote })), long)
    expect(over.map(p => p.index)).toEqual([15, 16, 17, 18, 19])
    expect(15 * 200).toBe(FINDING_QUOTES_TOTAL_MAX)
  })

  it('what the meeting already keeps from a reading since taken back counts too', () => {
    expect(problems([f()], DOCS, { count: 0, quoteLength: 3000 }).map(p => p.problem)).toEqual(['over-limit'])
    expect(problems([f(), f()], DOCS, { count: 19, quoteLength: 0 })).toEqual([{ index: 1, problem: 'over-limit' }])
  })

  it('ACB\'s own 「省きました」 lines are not the minutes\' words; a line members wrote in 【】 is', () => {
    const cut = keepHeadAndTail(`${'余白の文。\n'.repeat(200)}`, 900).text
    const docs: MinutesDocument[] = [{ kind: 'notes', text: `【研修は来月から開始】\n${cut}\n【長いため、ここから先は省きました】` }]
    expect(problem({ quote: '研修は来月から開始' }, docs)).toBeNull()
    for (const quote of ['長いため、ここから先は省きました', 'は、長いため省きました']) expect(problem({ quote }, docs), quote).toBe('quote-not-found')
  })
})
