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
  ['ı', 'i'], ['⭐️', '⭐'], ['葛\u{E0100}城', '葛城'], ['a​b', 'ab'], ['a­b', 'ab'], ['（1）', '(1)'], ['ｶ', 'カ'], ['～', '〜'],
]
// Case pairs added in Unicode 16.0 / 17.0 (CaseFolding.txt), which macOS 26 folds.
const NEWER_PAIRS: Array<[string, string]> = [
  ['Ᲊ', 'ᲊ'], ['Ɤ', 'ɤ'], ['Ꟍ', 'ꟍ'], ['꟎', '꟏'], ['꟒', 'ꟓ'], ['꟔', 'ꟕ'],
  ['Ꟛ', 'ꟛ'], ['Ƛ', 'ƛ'], ['\u{10D50}', '\u{10D70}'], ['\u{10D65}', '\u{10D85}'], ['\u{16EA0}', '\u{16EBB}'], ['\u{16EB8}', '\u{16ED3}'],
]

test('diskKey folds what a disk folds and keeps apart what it keeps apart', () => {
  for (const [a, b] of SAME) assert.equal(diskKey(a), diskKey(b), `${a} / ${b}`)
  for (const [a, b] of APART) assert.notEqual(diskKey(a), diskKey(b), `${a} / ${b}`)
})

test('どの macOS でも同じファイルになる名前は、アプリやサーバーの Unicode が古くても同じ鍵になる', () => {
  for (const [capital, small] of NEWER_PAIRS) {
    assert.equal(diskKey(`docs/${capital}.md`), `docs/${small}.md`, `U+${capital.codePointAt(0)!.toString(16)}`)
    assert.equal(diskKey(`docs/${small}.md`), `docs/${small}.md`, `U+${small.codePointAt(0)!.toString(16)}`)
  }
})

test('lookalikeKey is wider, for protected names only', () => {
  for (const name of ['.ｃｌａｕｄｅ', '.cl‍aude', '.clauﬀ'.replace('ﬀ', 'de')]) assert.equal(lookalikeKey(name), '.claude')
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
  // macOS 15 (CI, 2026-12-18): ꟓ (U+A7D3) is a file, ꟒ (U+A7D2, Unicode 17) is refused as a name.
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
  const creatable = (name: string): boolean => {
    const file = path.join(dir, name)
    try { fs.writeFileSync(file, '') } catch { return false }
    fs.rmSync(file)
    return true
  }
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
      for (const other of [c.toUpperCase(), c.toLowerCase()]) {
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
