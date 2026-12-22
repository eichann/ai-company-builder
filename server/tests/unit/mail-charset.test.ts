/**
 * A received mail's Japanese body (or subject) in an 8-bit charset reads as Japanese, not U+FFFD:
 * however its charset is spelled, wherever in the message it is named, or when it is named nowhere
 * (`lib/mail-charset.ts`, `google-connector.md` "Gmail"). The texts are made up for the test.
 */
import { describe, expect, it } from 'vitest'
import { mailSummaryOf, mailTextOf } from '../../src/adapters/google-mail'

const TEXT = '来週の打ち合わせの件、承知しました。資料は金曜日までにお送りします。'
/** TEXT in each charset (made with Python's codecs), base64. */
const BYTES = {
  shiftJis: 'l4iPVILMkcWCv42Hgu2CuYLMjI+BQY+zkm2CtYLcgrWCvYFCjpGXv4LNi+CXapP6gtyCxYLJgqiRl4LogrWC3IK3gUI=',
  /** TEXT + 「①～㈱」 (Windows-31J only: NEC row 13, the full-width tilde). */
  cp932: 'l4iPVILMkcWCv42Hgu2CuYLMjI+BQY+zkm2CtYLcgrWCvYFCjpGXv4LNi+CXapP6gtyCxYLJgqiRl4LogrWC3IK3gUKHQIFgh4o=',
  eucJp: 'zei9taTOwsekwbnnpO+ku6TOt++hor61w86kt6TepLekv6Gju/HOwaTPtuLNy8b8pN6kx6TLpKrB96TqpLek3qS5oaM=',
  iso2022jp: 'GyRCTWg9NSROQkckQTlnJG8kOyRON28hIj41Q04kNyReJDckPyEjO3FOQSRPNmJNS0Z8JF4kRyRLJCpBdyRqJDckXiQ5ISMbKEI=',
}
const data = (b64: string) => Buffer.from(b64, 'base64').toString('base64url')
const ct = (value: string) => [{ name: 'Content-Type', value }]

/** A message whose only part is text/plain with these bytes and Content-Type (if any). */
function single(b64: string, contentType?: string) {
  return { id: 'm1', threadId: 't1', payload: { mimeType: 'text/plain', headers: contentType ? ct(contentType) : [], body: { data: data(b64) } } }
}

describe('a received mail body in a Japanese charset', () => {
  it('reads Shift_JIS as labelled', () => {
    expect(mailTextOf(single(BYTES.shiftJis, 'text/plain; charset=Shift_JIS')).text).toBe(TEXT)
  })

  it('reads a cp932 label (which TextDecoder refuses) with the Windows-31J characters', () => {
    expect(mailTextOf(single(BYTES.cp932, 'text/plain; charset=cp932')).text).toBe(`${TEXT}①～㈱`)
    expect(mailTextOf(single(BYTES.cp932, 'text/plain; charset=x-ms-cp932')).text).toBe(`${TEXT}①～㈱`)
  })

  it('reads ISO-2022-JP variants labelled as Microsoft names them', () => {
    expect(mailTextOf(single(BYTES.iso2022jp, 'text/plain; charset=cp50220')).text).toBe(TEXT)
    expect(mailTextOf(single(BYTES.iso2022jp, 'text/plain; charset=x-windows-iso2022jp')).text).toBe(TEXT)
  })

  it('reads a quoted, spaced charset among other parameters', () => {
    expect(mailTextOf(single(BYTES.shiftJis, 'text/plain; format=flowed; charset = "Shift_JIS"; delsp=yes')).text).toBe(TEXT)
  })

  it('reads EUC-JP, ISO-2022-JP and Shift_JIS with no charset named anywhere', () => {
    expect(mailTextOf(single(BYTES.eucJp)).text).toBe(TEXT)
    expect(mailTextOf(single(BYTES.iso2022jp)).text).toBe(TEXT)
    expect(mailTextOf(single(BYTES.shiftJis)).text).toBe(TEXT)
  })

  it('reads unlabelled EUC-JP that Shift_JIS would also read without an error (as half-width katakana)', () => {
    // 「ありがとうございます。よろしくお願いします。」 in EUC-JP: every byte pair is valid Shift_JIS too.
    expect(mailTextOf(single('pKKk6qSspMikpqS0pLakpKTepLmho6TopO2kt6SvpKq06qSkpLek3qS5oaM=')).text).toBe('ありがとうございます。よろしくお願いします。')
  })

  it('reads bytes the label does not explain (Shift_JIS labelled UTF-8 or US-ASCII) as what they are', () => {
    expect(mailTextOf(single(BYTES.shiftJis, 'text/plain; charset=UTF-8')).text).toBe(TEXT)
    expect(mailTextOf(single(BYTES.eucJp, 'text/plain; charset=us-ascii')).text).toBe(TEXT)
  })

  it('takes the charset of an enclosing part or of the message when the text part names none', () => {
    const onParent = {
      id: 'm1', threadId: 't1',
      payload: {
        mimeType: 'multipart/mixed', headers: ct('multipart/mixed; boundary="b"'),
        parts: [{
          mimeType: 'multipart/alternative', headers: ct('multipart/alternative; boundary="c"; charset=cp932'),
          parts: [{ mimeType: 'text/plain', headers: ct('text/plain'), body: { data: data('tsC2xQ==') } }],
        }],
      },
    }
    // 「ｶﾀｶﾅ」 in Shift_JIS — bytes EUC-JP reads as two kanji, so only the inherited label tells.
    expect(mailTextOf(onParent).text).toBe('ｶﾀｶﾅ')
    const onMessage = {
      id: 'm1', threadId: 't1',
      payload: {
        mimeType: 'multipart/alternative', headers: ct('text/plain; charset="Shift_JIS"'),
        parts: [{ mimeType: 'text/plain', headers: [], body: { data: data('tsC2xQ==') } }],
      },
    }
    expect(mailTextOf(onMessage).text).toBe('ｶﾀｶﾅ')
  })

  it('reads an HTML-only mail in cp932', () => {
    const html = Buffer.concat([Buffer.from('<p>'), Buffer.from(BYTES.shiftJis, 'base64'), Buffer.from('</p>')]).toString('base64')
    const raw = { id: 'm1', threadId: 't1', payload: { mimeType: 'text/html', headers: ct('text/html; charset=CP932'), body: { data: data(html) } } }
    expect(mailTextOf(raw).text).toBe(TEXT)
  })

  it('never hands out mostly U+FFFD when one reading explains the bytes better', () => {
    // EUC-JP bytes with one stray byte: no charset reads them cleanly; the closest reading is kept.
    const broken = Buffer.concat([Buffer.from(BYTES.eucJp, 'base64'), Buffer.from([0xff])]).toString('base64')
    expect(mailTextOf(single(broken, 'text/plain; charset=utf-8')).text.startsWith(TEXT)).toBe(true)
    // A US-ASCII label on those bytes is not a reading to fall back to either.
    expect(mailTextOf(single(broken, 'text/plain; charset=US-ASCII')).text.startsWith(TEXT)).toBe(true)
    // ISO-2022-JP cut short: the text stays, one U+FFFD at most.
    const cut = Buffer.from(BYTES.iso2022jp, 'base64').subarray(0, -1).toString('base64')
    expect(mailTextOf(single(cut, 'text/plain; charset=ISO-2022-JP')).text.startsWith(TEXT)).toBe(true)
  })

  it('reads CP50222 half-width katakana shifted out with SO / SI', () => {
    // ESC $ B 「あ」 ESC ( B SO 「ｶﾀｶﾅ」 SI 「A」
    const bytes = Buffer.from([0x1b, 0x24, 0x42, 0x24, 0x22, 0x1b, 0x28, 0x42, 0x0e, 0x36, 0x40, 0x36, 0x45, 0x0f, 0x41]).toString('base64')
    expect(mailTextOf(single(bytes, 'text/plain; charset=cp50222')).text).toBe('あｶﾀｶﾅA')
    // Kana only, no escape at all.
    const kanaOnly = Buffer.from([0x41, 0x0e, 0x36, 0x40, 0x36, 0x45, 0x0f, 0x5a]).toString('base64')
    expect(mailTextOf(single(kanaOnly, 'text/plain; charset=cp50222')).text).toBe('AｶﾀｶﾅZ')
    // An escape ISO-2022-JP does not know is not taken as the state SI returns to.
    const odd = Buffer.from([0x1b, 0x24, 0x42, 0x24, 0x22, 0x1b, 0x28, 0x42, 0x1b, 0x28, 0x58, 0x0e, 0x36, 0x0f, 0x41, 0x42, 0x43]).toString('base64')
    expect(mailTextOf(single(odd, 'text/plain; charset=cp50222')).text.endsWith('ABC')).toBe(true)
  })

  it('reads a charset followed by a comment', () => {
    expect(mailTextOf(single('tsC2xQ==', 'text/plain; charset=Shift_JIS (Japanese; old)')).text).toBe('ｶﾀｶﾅ')
  })

  it('never takes a charset from inside a quoted parameter of an enclosing part', () => {
    const raw = {
      id: 'm1', threadId: 't1',
      payload: {
        mimeType: 'multipart/mixed', headers: ct('multipart/mixed; name="memo; charset=iso-8859-1; x.txt"; boundary="b"'),
        parts: [{ mimeType: 'text/plain', headers: [], body: { data: Buffer.from('café 打ち合わせ', 'utf8').toString('base64url') } }],
      },
    }
    expect(mailTextOf(raw).text).toBe('café 打ち合わせ')
  })
})

describe('a header in encoded words', () => {
  const subjectOf = (value: string) => mailSummaryOf({ id: 'm1', threadId: 't1', payload: { headers: [{ name: 'Subject', value }] } })?.subject

  it('reads a cp932 encoded word', () => {
    expect(subjectOf('=?cp932?B?kcWCv42Hgu2CuYLMjI8=?=')).toBe('打ち合わせの件')
  })

  it('joins a UTF-8 character split across two encoded words', () => {
    const bytes = Buffer.from('打ち合わせ', 'utf8')
    const a = bytes.subarray(0, 4).toString('base64')
    const b = bytes.subarray(4).toString('base64')
    expect(subjectOf(`Re: =?UTF-8?B?${a}?= =?UTF-8?B?${b}?= の件`)).toBe('Re: 打ち合わせ の件')
  })

  it('reads adjacent ISO-2022-JP words one by one (each returns to ASCII)', () => {
    expect(subjectOf('=?ISO-2022-JP?B?GyRCJCIbKEI=?= =?ISO-2022-JP?B?GyRCJCQbKEI=?=')).toBe('あい')
    expect(subjectOf('=?csISO2022JP?B?GyRCJCIbKEI=?= =?csISO2022JP?B?GyRCJCQbKEI=?=')).toBe('あい')
  })

  it('does not read UTF-8 bytes under a 7-bit label with a language suffix as Windows-1252', () => {
    expect(subjectOf('=?US-ASCII*ja?B?5pel5pys6Kqe?=')).toBe('日本語')
  })

  it('tolerates a stray space inside Q-encoded text', () => {
    expect(subjectOf('=?UTF-8?Q?Re: caf=C3=A9?=')).toBe('Re: café')
  })

  it('reads ISO-2022-JP with a language suffix and keeps plain text around it', () => {
    const word = Buffer.from(BYTES.iso2022jp, 'base64').toString('base64')
    expect(subjectOf(`[社外] =?ISO-2022-JP*ja?B?${word}?=`)).toBe(`[社外] ${TEXT}`)
  })
})
