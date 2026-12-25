/** 「直す」's comparison and its 「直っていない所」 (shared/core/run-correction.ts): nothing changed goes unsaid. */
import { describe, expect, it } from 'vitest'
import {
  changedLines, correctionLeftLines, CORRECTION_LEFT_LINE_MAX, CORRECTION_LEFT_MAX, CORRECTION_STOPPED_LINE, parseCorrectionLines, storedCorrectionLeft, type PressLine,
} from '../../../shared/core/run-correction'
import { mailContentCanonical, mailLines } from '../../../shared/core/mail'

const line = (label: string, text: string, same = text): PressLine => ({ label, text, same })

describe('変えた所（前→後）', () => {
  it('a changed, an added and a removed line are each said; an unchanged one is not', () => {
    expect(changedLines(
      [line('件名', '御礼'), line('宛先', 'a@x.example'), line('CC', 'b@x.example')],
      [line('件名', '御礼'), line('宛先', 'c@x.example'), line('添付', '見積.pdf')],
    )).toEqual([
      { label: '宛先', before: 'a@x.example', after: 'c@x.example' },
      { label: '添付', before: null, after: '見積.pdf' },
      { label: 'CC', before: 'b@x.example', after: null },
    ])
  })
  it('a file changed under the same name is a change; the same file in another place is not', () => {
    const [x, y] = [line('添付', '見積.pdf', 'x'), line('添付', '案内.pdf', 'y')]
    expect(changedLines([x, y], [y, x])).toEqual([])
    expect(changedLines([x, y], [y, line('添付', '見積.pdf', 'z')])).toEqual([{ label: '添付', before: '見積.pdf', after: '見積.pdf（名前は同じですが、中身が変わりました）' }])
  })
})

describe('a message\'s lines', () => {
  it('a change of the settled time alone is said, as a change of any other part is', () => {
    const at = (start: string) => {
      const schedule = { date: '2027-01-15', start, end: '12:00' }
      const [to, cc] = [[{ email: 'a@x.example', name: '架空 太郎' }], []]
      return mailLines({ canonical: mailContentCanonical({ from: 'me@x.example', to: ['a@x.example'], cc: [], subject: '日程', body: '承知しました', schedule }), schedule, to, cc, files: [] })
    }
    expect(at('10:00').map(l => l.label)).toEqual(['件名', '宛先', '本文', '予定に入れる日時'])
    expect(changedLines(at('10:00'), at('11:00'))).toEqual([{ label: '予定に入れる日時', before: '2027-01-15 10:00〜12:00', after: '2027-01-15 11:00〜12:00' }])
  })
})

describe('直っていない所', () => {
  it('more or longer lines than the limit are refused, never cut', () => {
    expect(parseCorrectionLines(Array(CORRECTION_LEFT_MAX).fill('あ'))).toHaveLength(CORRECTION_LEFT_MAX)
    expect(parseCorrectionLines(Array(CORRECTION_LEFT_MAX + 1).fill('あ'))).toBeNull()
    expect(parseCorrectionLines(['あ'.repeat(CORRECTION_LEFT_LINE_MAX + 1)])).toBeNull()
    expect(parseCorrectionLines(['一行\n二行'])).toBeNull()
  })
  it('a stopped correction always says so first; a text this build cannot read counts as stopped', () => {
    expect(correctionLeftLines(storedCorrectionLeft({ stopped: true, lines: ['表紙'] }))).toEqual([CORRECTION_STOPPED_LINE, '表紙'])
    expect(correctionLeftLines(storedCorrectionLeft({ stopped: false, lines: ['表紙'] }))).toEqual(['表紙'])
    for (const odd of ['', '{}', '{"stopped":"no","lines":[]}']) expect(correctionLeftLines(odd)).toEqual([CORRECTION_STOPPED_LINE])
    expect(correctionLeftLines(null)).toEqual([])
  })
})
