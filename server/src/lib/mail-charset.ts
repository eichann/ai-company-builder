/**
 * How the bytes of a received mail become text (`google-connector.md` "Gmail"): one rule for
 * bodies and for RFC 2047 encoded words alike. Pure: bytes and labels in, text out.
 *
 * Japanese business mail often names its charset in a way `TextDecoder` does not take (`cp932`,
 * `x-windows-iso2022jp`, `eucjp-ms`…), names it only on a parent part or the message, or not at
 * all — and decoding such bytes as UTF-8 turns every Japanese character into U+FFFD while the
 * ASCII stays (production, 2026-12-16). So:
 *
 * 1. A label is mapped to one `TextDecoder` takes (`charsetAlias`), the parameter parsed robustly
 *    (`charsetParam`: quotes, spaces, other parameters).
 * 2. 7-bit bytes holding ISO-2022-JP's escapes are read as ISO-2022-JP (any label: UTF-8 and ASCII
 *    would read the escapes as text without an error; CP5022x's SO / SI kana included), tolerantly:
 *    one bad sequence costs one U+FFFD. Otherwise the label is tried first, strictly
 *    (`fatal: true`); a clean decode wins.
 * 3. Otherwise (no label, an unknown one, or bytes the label does not explain) a short ordered
 *    list is tried strictly: UTF-8, then Shift_JIS (Windows-31J) and EUC-JP — the one with fewer
 *    half-width katakana between those two, since EUC-JP's kana bytes also read as valid
 *    half-width katakana in Shift_JIS.
 * 4. Nothing decodes cleanly: the reading with the fewest U+FFFD, never a silent UTF-8.
 */

/** Labels `TextDecoder` refuses → the one that reads the same bytes. */
const ALIASES: Record<string, string> = {
  // Shift_JIS family: TextDecoder's shift_jis is Windows-31J (NEC / IBM extensions included).
  cp932: 'shift_jis', 'ms-932': 'shift_jis', 'x-ms-cp932': 'shift_jis', 'windows-932': 'shift_jis', ibm943: 'shift_jis', 'ibm-943': 'shift_jis',
  'shift-jisx0213': 'shift_jis', shift_jisx0213: 'shift_jis', 'shift_jis-2004': 'shift_jis', 'x-mac-japanese': 'shift_jis', 'x-shift_jis': 'shift_jis',
  'shift_jis-ms': 'shift_jis', 'sjis-win': 'shift_jis', 'sjis-open': 'shift_jis', 'x-sjis-cp932': 'shift_jis',
  // ISO-2022-JP family (CP5022x are Microsoft's, with half-width katakana and NEC rows).
  cp50220: 'iso-2022-jp', cp50221: 'iso-2022-jp', cp50222: 'iso-2022-jp', 'iso-2022-jp-ms': 'iso-2022-jp', 'x-windows-iso2022jp': 'iso-2022-jp',
  'iso-2022-jp-1': 'iso-2022-jp', 'iso-2022-jp-2': 'iso-2022-jp', 'iso-2022-jp-3': 'iso-2022-jp', 'iso-2022-jp-2004': 'iso-2022-jp', jis: 'iso-2022-jp',
  // EUC-JP family.
  eucjp: 'euc-jp', 'eucjp-ms': 'euc-jp', 'euc-jp-ms': 'euc-jp', 'eucjp-win': 'euc-jp', 'eucjp-open': 'euc-jp', cp51932: 'euc-jp', 'euc-jis-2004': 'euc-jp', 'euc-jisx0213': 'euc-jp',
  // UTF-8 spellings TextDecoder does not list.
  'utf-8-sig': 'utf-8', utf_8: 'utf-8', 'x-utf-8': 'utf-8',
}

/** A charset label as written → a label `TextDecoder` takes, or null (none, or none it knows). */
export function charsetAlias(label: string | null | undefined): string | null {
  if (!label) return null
  // Quotes, spaces, an RFC 2231 language suffix (`ISO-2022-JP*ja`).
  const key = label.trim().replace(/^["']|["']$/g, '').replace(/\*.*$/, '').trim().toLowerCase()
  if (!key) return null
  const name = ALIASES[key] ?? key
  try {
    new TextDecoder(name)
    return name
  } catch {
    return null
  }
}

/** The `charset` parameter of a Content-Type value (`text/plain; charset = "Shift_JIS"; format=flowed`), as written. */
export function charsetParam(contentType: string | null | undefined): string | null {
  if (!contentType) return null
  // Split on `;` outside quotes, so a quoted value (`name="a; charset=x"`) never reads as a parameter.
  const params: string[] = []
  let current = ''
  let quoted = false
  for (let i = 0; i < contentType.length; i++) {
    const ch = contentType[i]
    if (quoted && ch === '\\') { current += ch + (contentType[i + 1] ?? ''); i++; continue }
    if (ch === '"') quoted = !quoted
    if (ch === ';' && !quoted) { params.push(current); current = ''; continue }
    current += ch
  }
  params.push(current)
  for (const p of params.slice(1)) {
    const m = /^\s*charset\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))\s*$/i.exec(p)
    const value = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim()
    if (value) return value
  }
  return null
}

function strict(bytes: Uint8Array, name: string): string | null {
  try {
    return new TextDecoder(name, { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}


/** How many characters of `s` fall in [from, to] (no allocation: bodies can be long). */
function countRange(s: string, from: number, to: number): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= from && c <= to) n++
  }
  return n
}
const halfWidthKana = (s: string) => countRange(s, 0xff61, 0xff9f)
const replacements = (s: string) => countRange(s, 0xfffd, 0xfffd)
const hasHighBytes = (bytes: Uint8Array) => bytes.some(b => b >= 0x80)
/** ISO-2022-JP's designations (ESC $ … / ESC ( …). */
function hasJisEscapes(bytes: Uint8Array): boolean {
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === 0x1b && (bytes[i + 1] === 0x24 || bytes[i + 1] === 0x28)) return true
  }
  return false
}

/**
 * CP50221/50222 also shift to half-width katakana with SO … SI, which TextDecoder's ISO-2022-JP does
 * not know: SO becomes ESC ( I, SI the designation that was in force before it.
 */
function shiftOutToEscapes(bytes: Uint8Array): Uint8Array {
  if (!bytes.includes(0x0e)) return bytes
  const out: number[] = []
  let current = [0x1b, 0x28, 0x42]
  let saved: number[] | null = null
  // TextDecoder refuses two designations with nothing between them: a new one replaces the last.
  let lastEscape = -1
  const designate = (seq: number[]) => {
    if (lastEscape >= 0) out.length = lastEscape
    lastEscape = out.length
    out.push(...seq)
  }
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]
    if (b === 0x1b && i + 2 < bytes.length) {
      const seq = bytes[i + 1] === 0x24 && bytes[i + 2] === 0x28 && i + 3 < bytes.length ? [b, bytes[i + 1], bytes[i + 2], bytes[i + 3]] : [b, bytes[i + 1], bytes[i + 2]]
      current = seq
      designate(seq)
      i += seq.length - 1
      continue
    }
    if (b === 0x0e && saved === null) { saved = current; designate([0x1b, 0x28, 0x49]); continue }
    if (b === 0x0f && saved !== null) { designate(saved); current = saved; saved = null; continue }
    out.push(b)
    lastEscape = -1
  }
  return Uint8Array.from(out)
}

/** Mail bytes → text, by the declared charset (any spelling) when it explains them, else by what they are. */
export function decodeMailBytes(bytes: Uint8Array, declared: string | null | undefined): string {
  const high = hasHighBytes(bytes)
  // 7-bit bytes switching to JIS X 0208 are ISO-2022-JP whatever the label says (UTF-8 and ASCII
  // labels read the escapes as text without an error): one bad sequence costs one U+FFFD, not the text.
  if (!high && hasJisEscapes(bytes)) return new TextDecoder('iso-2022-jp').decode(shiftOutToEscapes(bytes))
  // A 7-bit label on 8-bit bytes says nothing about them (a mailer's default): read them as they are.
  const sevenBit = /^\s*["']?(us-)?ascii["']?\s*$/i.test(declared ?? '')
  const label = sevenBit && high ? null : charsetAlias(declared)
  if (label) {
    const text = strict(bytes, label)
    if (text !== null) return text
  }
  const utf8 = strict(bytes, 'utf-8')
  if (utf8 !== null) return utf8
  const sjis = strict(bytes, 'shift_jis')
  const euc = strict(bytes, 'euc-jp')
  if (sjis !== null && euc !== null) return halfWidthKana(euc) < halfWidthKana(sjis) ? euc : sjis
  if (sjis !== null || euc !== null) return (sjis ?? euc)!
  // Nothing reads cleanly: the reading with the fewest replacement characters (the label's first on a tie).
  let best: { text: string; bad: number } | null = null
  for (const name of new Set([...(label ? [label] : []), 'utf-8', 'shift_jis', 'euc-jp'])) {
    const text = new TextDecoder(name).decode(bytes)
    const bad = replacements(text)
    if (best === null || bad < best.bad) best = { text, bad }
  }
  return best!.text
}

/** Encoded text may hold a stray space (non-conforming mailers); the charset never does. */
const ENCODED_WORD = /=\?([^?\s]+)\?([BbQq])\?([^?]*)\?=/g

function wordBytes(enc: string, text: string): Uint8Array {
  if (enc.toUpperCase() === 'B') return new Uint8Array(Buffer.from(text, 'base64'))
  return new Uint8Array(Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1'))
}

/**
 * RFC 2047 encoded words (`=?UTF-8?B?…?=`, `=?cp932?Q?…?=`) → text, by `decodeMailBytes`. Adjacent
 * words of one stateless charset are joined before decoding (mailers split a multibyte character
 * across two words); ISO-2022-JP words each return to ASCII, so they are read one by one. The space
 * between encoded words goes.
 */
export function decodeEncodedWords(value: string): string {
  const out: string[] = []
  let last = 0
  let run: { charset: string; bytes: number[] } | null = null
  const flush = () => {
    if (run) out.push(decodeMailBytes(Uint8Array.from(run.bytes), run.charset))
    run = null
  }
  for (const m of value.matchAll(ENCODED_WORD)) {
    const start = m.index ?? 0
    const between = value.slice(last, start)
    const adjacent = run !== null && /^\s*$/.test(between)
    const charset = m[1].toLowerCase()
    const joinable = charsetAlias(charset) !== 'iso-2022-jp'
    if (!(adjacent && joinable && run!.charset === charset)) {
      flush()
      if (!adjacent) out.push(between)
      run = { charset, bytes: [] }
    }
    run!.bytes.push(...wordBytes(m[2], m[3]))
    last = start + m[0].length
  }
  flush()
  out.push(value.slice(last))
  return out.join('')
}
