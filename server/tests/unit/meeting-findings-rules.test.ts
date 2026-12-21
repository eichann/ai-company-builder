/** What may be kept of a meeting's minutes (shared/core/meeting-findings.ts), against documents as the provider gives them. */
import { describe, expect, it } from 'vitest'
import { FINDING_QUOTES_TOTAL_MAX, findingProblems, type MeetingFindingInput, type MinutesDocument } from '../../../shared/core/meeting-findings'

const NOTES = `${'前置きの話をした。'.repeat(200)}\n対象を営業部全体に広げ、見積は150万円に改める。\n`
const TRANSCRIPT = `00:05:12\n佐藤 健: その場合、お見積は150万円になります。\n鈴木 一郎: はい、10:00から始めて、その金額で進めたいと思います。\n${'鈴木 一郎: そうですね。\n'.repeat(200)}`
const DOCS: MinutesDocument[] = [{ kind: 'notes', text: NOTES }, { kind: 'transcript', text: TRANSCRIPT }]
const f = (over: Partial<MeetingFindingInput> = {}): MeetingFindingInput => ({ text: '金額は150万円で合意', quote: '見積は150万円に改める', saidBy: null, ...over })
const problem = (over: Partial<MeetingFindingInput>, docs = DOCS) => findingProblems([f(over)], docs)[0]?.problem ?? null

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

  it('a statement may not be the quote again: the quote is erased after three years, the statement is not', () => {
    const quote = '対象を営業部全体に広げ、見積は150万円に改める。'
    expect(problem({ quote, text: `まとめ：${quote}` })).toBe('quote-in-text')
    expect(problem({ quote, text: '対象は営業部全体' })).toBeNull()
  })

  it('a quote may not carry who said it: a transcript line\'s name, whole, cut, or in the middle; a time is not a name', () => {
    for (const quote of ['佐藤 健: その場合、お見積は150万円になります。', '健: その場合、お見積は150万円', 'お見積は150万円になります。 鈴木 一郎: はい、10:00から']) {
      expect(problem({ quote }), quote).toBe('speaker-in-quote')
    }
    expect(problem({ quote: 'その場合、お見積は150万円になります。' })).toBeNull()
    expect(problem({ quote: 'はい、10:00から始めて' })).toBeNull()
  })

  it('all quotes together stay within a fifth of the minutes and 3000 characters: the ones over it are named, the ones within stay', () => {
    const short: MinutesDocument[] = [{ kind: 'notes', text: 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほ'.repeat(2) }] // 60 characters → 12
    expect(findingProblems([f({ quote: 'あいうえおか' }), f({ quote: 'きくけこさし' }), f({ quote: 'すせそたちつ' })], short)).toEqual([{ index: 2, problem: 'quotes-total' }])
    const lines = Array.from({ length: 20 }, (_, i) => `${i}番目の話`.padEnd(200, '話'))
    const long: MinutesDocument[] = [{ kind: 'notes', text: `${lines.join('\n')}\n${'余白'.repeat(20_000)}` }]
    const over = findingProblems(lines.map(quote => f({ quote })), long)
    expect(over.map(p => p.index)).toEqual([15, 16, 17, 18, 19])
    expect(15 * 200).toBe(FINDING_QUOTES_TOTAL_MAX)
  })
})
