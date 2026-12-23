/**
 * The name a file the person sends is given (shared/core/attach-limits.ts, design 「ブラウザの添付」 12-23): the app
 * writes it to its own folder and gives it to a site, so it is one plain name — never a path, never text that reads
 * differently from what it is.
 */
import { describe, expect, it } from 'vitest'
import { attachFileName, attachMimeType, isAttachFileName } from '../../../shared/core/attach-limits'

describe('a sent file\'s name and type', () => {
  it('no separator, control, bidirectional or zero-width character; never empty or only dots; long names keep their extension', () => {
    expect(attachFileName('../../見積\u202e書/最新.pdf')).toBe('.._.._見積_書_最新.pdf')
    expect(attachFileName('a\\b\u0000c\u200b.pdf')).toBe('a_b_c_.pdf')
    for (const empty of ['', ' ', '.', '..', '...', null, 3]) expect(attachFileName(empty)).toBe('添付')
    expect(attachFileName('.pdf')).toBe('添付.pdf')
    const long = attachFileName(`${'あ'.repeat(300)}.pdf`)
    expect([long.length, long.endsWith('.pdf')]).toEqual([200, true])
    expect(attachFileName('ｶﾞ'.normalize('NFD') + '.pdf')).toBe('ｶﾞ'.normalize('NFC') + '.pdf')
  })

  it('a name the rule keeps as it is is a sent name; anything it would change is not', () => {
    expect(isAttachFileName('請求書 2026-12.pdf')).toBe(true)
    for (const bad of ['a/b.pdf', '..', '', 'x\u202e.pdf', ' a.pdf']) expect(isAttachFileName(bad)).toBe(false)
  })

  it('a type is type/subtype or plain bytes', () => {
    expect(attachMimeType('application/pdf')).toBe('application/pdf')
    for (const bad of ['text/html; charset=utf-8', '../x', 'pdf', '', null]) expect(attachMimeType(bad)).toBe('application/octet-stream')
  })
})
