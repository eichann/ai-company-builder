// diskKey has to say what a Mac's disk does: under-folding lets a look-alike land
// on a protected path, over-folding refuses a member's ordinary names and stops
// their sync. The table holds everywhere; on macOS every cased character is
// compared with the real file system (the reason this file is on the macOS list).
// Across macOS versions the key takes the safe side: one key when any supported
// macOS makes two spellings one file (an older one refuses the newer letter).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { diskKey, lookalikeKey } from '../../shared/core/paths'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const SAME: Array<[string, string]> = [
  ['ſ', 's'], ['K', 'k'], ['ß', 'ss'], ['ẞ', 'ss'], ['ﬁ', 'fi'], ['ﬆ', 'st'], ['Ａ', 'ａ'], ['É', 'é'], ['Ⅰ', 'ⅰ'], ['Ⓐ', 'ⓐ'], ['ς', 'σ'], ['µ', 'μ'],
]
const APART: Array<[string, string]> = [
  ['ı', 'i'], ['⭐️', '⭐'], ['葛\u{E0100}城', '葛城'], ['a\u200Bb', 'ab'], ['a\u00ADb', 'ab'], ['（1）', '(1)'], ['ｶ', 'カ'], ['～', '〜'],
]
// Every case pair CaseFolding.txt gained from Unicode 15.0 to 17.0 (C entries; no new F),
// as [capital, small], copied from the Unicode data rather than from shared/core.
const pair = (a: number, ...b: number[]): [string, string] => [String.fromCodePoint(a), String.fromCodePoint(...b)]
const NEWER_PAIRS: Array<[string, string]> = [
  pair(0x1C89, 0x1C8A), pair(0xA7CB, 0x0264), pair(0xA7CC, 0xA7CD), pair(0xA7CE, 0xA7CF),
  pair(0xA7D2, 0xA7D3), pair(0xA7D4, 0xA7D5), pair(0xA7DA, 0xA7DB), pair(0xA7DC, 0x019B),
  ...Array.from({ length: 0x16 }, (_, i) => pair(0x10D50 + i, 0x10D70 + i)),
  ...Array.from({ length: 0x19 }, (_, i) => pair(0x16EA0 + i, 0x16EBB + i)),
]
// Canonical compositions UnicodeData.txt gained from 15.0 to 17.0, as [composite, its decomposition].
const NEWER_COMPOSED: Array<[string, string]> = [
  pair(0x105C9, 0x105D2, 0x0307), pair(0x105E4, 0x105DA, 0x0307), pair(0x11383, 0x11382, 0x113C9), pair(0x11385, 0x11384, 0x113BB),
  pair(0x1138E, 0x1138B, 0x113C2), pair(0x11391, 0x11390, 0x113C9), pair(0x113C5, 0x113C2, 0x113C2), pair(0x113C7, 0x113C2, 0x113B8),
  pair(0x113C8, 0x113C2, 0x113C9), pair(0x16121, 0x1611E, 0x1611E), pair(0x16122, 0x1611E, 0x16129), pair(0x16123, 0x1611E, 0x1611F),
  pair(0x16124, 0x16129, 0x1611F), pair(0x16125, 0x1611E, 0x16120), pair(0x16126, 0x16121, 0x1611F), pair(0x16127, 0x16122, 0x1611F),
  pair(0x16128, 0x16121, 0x16120), pair(0x16D68, 0x16D67, 0x16D67), pair(0x16D69, 0x16D63, 0x16D67), pair(0x16D6A, 0x16D69, 0x16D67),
]
const SIGMA = 'Σ'

test('diskKey folds what a disk folds and keeps apart what it keeps apart', () => {
  for (const [a, b] of SAME) assert.equal(diskKey(a), diskKey(b), `${a} / ${b}`)
  for (const [a, b] of APART) assert.notEqual(diskKey(a), diskKey(b), `${a} / ${b}`)
})

test('どの macOS でも同じファイルになる名前は、アプリやサーバーの Unicode が古くても同じ鍵になる', () => {
  for (const [capital, small] of NEWER_PAIRS) {
    assert.equal(diskKey(`docs/${capital}.md`), `docs/${small}.md`, `U+${capital.codePointAt(0)!.toString(16)}`)
    assert.equal(diskKey(`docs/${small}.md`), `docs/${small}.md`, `U+${small.codePointAt(0)!.toString(16)}`)
    // JavaScript picks final sigma from the letters around it, which depends on the runtime's Unicode.
    assert.equal(diskKey(`A${SIGMA}${capital}`), diskKey(`a${SIGMA.toLowerCase()}${small}`), `sigma before U+${capital.codePointAt(0)!.toString(16)}`)
  }
  for (const [composed, parts] of NEWER_COMPOSED) {
    assert.equal(diskKey(`docs/${composed}.md`), diskKey(`docs/${parts}.md`), `U+${composed.codePointAt(0)!.toString(16)}`)
  }
})

test('lookalikeKey is wider, for protected names only', () => {
  for (const name of ['.ｃｌａｕｄｅ', '.cl\u200Daude', '.clauﬀ'.replace('ﬀ', 'de')]) assert.equal(lookalikeKey(name), '.claude')
})

/** What the disk showed for a name and one case partner of it. */
interface PartnerSeen {
  sameKey: boolean
  /** The partner's spelling finds the file made under the first name. */
  found: boolean
  /** Asked only when not found and the key says one: does the disk take the partner as a name at all. */
  creatable?: boolean
}

/**
 * Wrong when the key and the disk disagree in a way a member can meet: the disk
 * makes them one file and the key says two (under-folding), or the disk keeps
 * two files the key calls one (over-folding). A key calling one file what this
 * macOS refuses to name at all (a letter newer than its Unicode) is the safe side.
 */
function partnerWrong(seen: PartnerSeen): boolean {
  if (seen.found) return !seen.sameKey
  return seen.sameKey && seen.creatable !== false
}

test('ディスクとの照合: 新しい macOS だけが知る文字を古い macOS が名前として受け付けないなら、同じ鍵でよい', () => {
  // macOS 15 (CI, 2026-12-18): U+A7D3 (small double thorn) is a file, U+A7D2 (its capital, Unicode 17) is refused as a name.
  assert.equal(partnerWrong({ sameKey: true, found: false, creatable: false }), false)
  // A macOS that keeps two files apart while the key says one: over-folding.
  assert.equal(partnerWrong({ sameKey: true, found: false, creatable: true }), true)
  // A macOS that makes them one file while the key says two: under-folding.
  assert.equal(partnerWrong({ sameKey: false, found: true }), true)
  assert.equal(partnerWrong({ sameKey: true, found: true }), false)
  assert.equal(partnerWrong({ sameKey: false, found: false }), false)
})

test('on this Mac: every cased character lands where diskKey says', { skip: process.platform !== 'darwin' }, () => {
  const dir = makeTempDir('acb-disk-key-')
  // False only when APFS refuses the name itself (EILSEQ: a code point its Unicode leaves
  // unassigned); any other failure (full disk, permissions) fails the test.
  const creatable = (name: string): boolean => {
    const file = path.join(dir, name)
    try {
      fs.writeFileSync(file, '')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EILSEQ') return false
      throw err
    }
    fs.rmSync(file)
    return true
  }
  // Partners the runtime's own case mapping may not know (a runtime older than this Mac).
  const newerPartner = new Map<string, string>(NEWER_PAIRS.flatMap(([a, b]) => [[a, b], [b, a]] as Array<[string, string]>))
  try {
    const wrong: string[] = []
    for (let cp = 0x80; cp <= 0x1FFFF; cp++) {
      if (cp >= 0xD800 && cp <= 0xDFFF) continue
      const c = String.fromCodePoint(cp)
      const key = diskKey(c)
      if (key.includes('/')) continue
      const file = path.join(dir, `x${c}`)
      // APFS refuses code points its Unicode leaves unassigned: no file, nothing to compare.
      try { fs.writeFileSync(file, '') } catch { continue }
      // Said to fold: the disk must agree. Case partners: diskKey must agree with the disk.
      if (key !== c.normalize('NFC') && !fs.existsSync(path.join(dir, `x${key}`))) wrong.push(`U+${cp.toString(16)} ${c} -> ${key}`)
      for (const other of new Set([c.toUpperCase(), c.toLowerCase(), newerPartner.get(c) ?? c])) {
        if (other === c) continue
        const sameKey = diskKey(other) === key
        const found = fs.existsSync(path.join(dir, `x${other}`))
        const seen: PartnerSeen = { sameKey, found, creatable: !found && sameKey ? creatable(`y${other}`) : undefined }
        if (partnerWrong(seen)) wrong.push(`U+${cp.toString(16)} ${c} / ${other}`)
      }
      fs.rmSync(file)
    }
    assert.deepEqual(wrong, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
