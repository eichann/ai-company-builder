/**
 * Path normalisation and comparison — the one implementation the server, the
 * desktop app (main process and renderer) and the admin console share.
 *
 * Repository paths are company-relative, '/'-separated, Unicode NFC, without
 * leading or trailing slashes; '' is the company root. Two paths name the
 * same thing when their KEYS are equal: NFC with ASCII A–Z folded to a–z and
 * nothing else (not full-width Ａ, not É, not Σ) — the default macOS and
 * Windows file systems check "Sales/x" out into an existing "sales/", and
 * git's own `core.ignorecase` folds ASCII only.
 *
 * Relationship with the push checker (server/src/lib/push-check/rules.ts
 * foldAsciiCase): it folds the same A–Z range, but over git's raw bytes read
 * as latin1 under LC_ALL=C and without NFC (git hands it the bytes as
 * pushed). UTF-8 multi-byte sequences never contain 0x41–0x5A, so on NFC
 * input both give the same key; it stays a separate copy on purpose
 * (bytewise, locale-independent; client/tests/rule-parity-names.test.ts pins
 * the equivalence and the NFD difference).
 *
 * That key is for naming a place in rules and rows. Two wider keys answer what
 * a file system or a tool may make of a spelling, for refusing what would land
 * somewhere else: diskKey (the Unicode case folding of APFS / NTFS) and
 * lookalikeKey (also compatibility forms, for names that are protected).
 *
 * Pure: no Node, Electron, React, Hono, database or git.
 */

/** A–Z → a–z only. */
export function foldAsciiCase(s: string): string {
  return s.replace(/[A-Z]+/g, m => m.toLowerCase())
}

/**
 * Normalise a repo-relative path: NFC, '\\' → '/', no empty segments (so no
 * leading, trailing or repeated slashes). null when a '.' / '..' segment is
 * left (the path escapes or is ambiguous). '' is the company root.
 */
export function normalizeRepoPath(raw: string): string | null {
  const segments = raw.normalize('NFC').replace(/\\/g, '/').split('/').filter(s => s.length > 0)
  if (segments.some(s => s === '.' || s === '..')) return null
  return segments.join('/')
}

/**
 * Comparison key of a path as git spells it: '/'-separated segments, empty
 * ones dropped, NFC, A–Z folded. A backslash is an ordinary character here
 * (git never produces one as a separator); '.' / '..' are kept.
 */
export function pathKey(path: string): string {
  return foldAsciiCase(path.normalize('NFC').split('/').filter(s => s.length > 0).join('/'))
}

const DEFAULT_IGNORABLE_RE = /\p{Default_Ignorable_Code_Point}/gu

/**
 * Case pairs Unicode added after 15.0 (CaseFolding.txt 15.0 → 17.0), as
 * [first capital, last capital, offset to its small letter]. JavaScript's case
 * mapping comes from the runtime's ICU: Node 20.0 (engines: >=20) knows
 * Unicode 15.0, Node 22.20 16.0, Electron 45 and node:20-slim 20.20.2 17.0.
 * Without this table diskKey would depend on the runtime that runs it, and a
 * runtime older than the newest macOS would call U+A7D2 / U+A7D3 (double thorn) two files
 * while macOS 26 makes them one. An older macOS that does not know a capital
 * refuses it as a file name (macOS 15: U+A7D2, U+A7D4), so folding it is the
 * safe side there. Add the next Unicode version's pairs when a runtime moves.
 */
const NEWER_CASE_PAIRS: ReadonlyArray<readonly [number, number, number]> = [
  [0x1C89, 0x1C89, 1], // Cyrillic TJE (16.0)
  [0xA7CB, 0xA7CB, 0x0264 - 0xA7CB], // Latin capital ramshorn → \u0264 (16.0)
  [0xA7CC, 0xA7CC, 1], // Latin S with diagonal stroke (16.0)
  [0xA7CE, 0xA7CE, 1], // Latin pharyngeal voiced fricative (17.0)
  [0xA7D2, 0xA7D2, 1], // Latin double thorn (17.0)
  [0xA7D4, 0xA7D4, 1], // Latin double wynn (17.0)
  [0xA7DA, 0xA7DA, 1], // Latin lambda (16.0)
  [0xA7DC, 0xA7DC, 0x019B - 0xA7DC], // Latin lambda with stroke → \u019B (16.0)
  [0x10D50, 0x10D65, 0x20], // Garay (16.0)
  [0x16EA0, 0x16EB8, 0x1B], // Beria Erfe (17.0)
]
const NEWER_CAPITAL_RE = /[\u1C89\uA7CB\uA7CC\uA7CE\uA7D2\uA7D4\uA7DA\uA7DC\u{10D50}-\u{10D65}\u{16EA0}-\u{16EB8}]/gu

function foldNewerCapital(c: string): string {
  const cp = c.codePointAt(0)!
  const pair = NEWER_CASE_PAIRS.find(([from, to]) => cp >= from && cp <= to)
  return pair ? String.fromCodePoint(cp + pair[2]) : c
}

/**
 * Canonical compositions Unicode added after 15.0 (UnicodeData.txt 15.0 → 17.0,
 * all in 16.0: Todhri, Tulu-Tigalari, Gurung Khema, Kirat Rai), each with its
 * full decomposition. NFC composes them only on a runtime that knows 16.0, and
 * APFS (macOS 26) treats both spellings as one name, so the key spells them
 * decomposed on every runtime. Only keys are compared; no name is written so.
 */
const NEWER_COMPOSITES: Readonly<Record<string, string>> = {
  '\u{105C9}': '\u{105D2}\u0307',
  '\u{105E4}': '\u{105DA}\u0307',
  '\u{11383}': '\u{11382}\u{113C9}',
  '\u{11385}': '\u{11384}\u{113BB}',
  '\u{1138E}': '\u{1138B}\u{113C2}',
  '\u{11391}': '\u{11390}\u{113C9}',
  '\u{113C5}': '\u{113C2}\u{113C2}',
  '\u{113C7}': '\u{113C2}\u{113B8}',
  '\u{113C8}': '\u{113C2}\u{113C9}',
  '\u{16121}': '\u{1611E}\u{1611E}',
  '\u{16122}': '\u{1611E}\u{16129}',
  '\u{16123}': '\u{1611E}\u{1611F}',
  '\u{16124}': '\u{16129}\u{1611F}',
  '\u{16125}': '\u{1611E}\u{16120}',
  '\u{16126}': '\u{1611E}\u{1611E}\u{1611F}',
  '\u{16127}': '\u{1611E}\u{16129}\u{1611F}',
  '\u{16128}': '\u{1611E}\u{1611E}\u{16120}',
  '\u{16D68}': '\u{16D67}\u{16D67}',
  '\u{16D69}': '\u{16D63}\u{16D67}',
  '\u{16D6A}': '\u{16D63}\u{16D67}\u{16D67}',
}
const NEWER_COMPOSITE_RE = new RegExp(`[${Object.keys(NEWER_COMPOSITES).join('')}]`, 'gu')

/**
 * Where a spelling lands on a case-insensitive disk: pathKey, then Unicode full
 * case folding (ſ → s, K (Kelvin) → k, ß and ẞ → ss, É → é, ﬁ → fi).
 * `.claude/ſkills/x` is `.claude/skills/x` on a Mac, though git and pathKey see
 * two paths. Held to what APFS does (client/tests/disk-key.test.ts walks every
 * cased character on the Mac runners): `（1）` and `(1)`, half-width kana, ı and
 * i, and spellings that differ by a variation selector or joiner (⭐️ / ⭐,
 * 葛󠄀城 / 葛城) stay two files. Over-folding refuses ordinary names.
 *
 * Across macOS versions the key is on the safe side: two spellings that ANY
 * supported macOS (13 and later) makes one file get one key, whatever Unicode
 * the runtime knows (NEWER_CASE_PAIRS, NEWER_COMPOSITES). Where an older macOS
 * keeps them apart it is because it refuses the newer letter as a name at all
 * (macOS 15: U+A7D2). Final sigma ς is spelled σ: JavaScript picks ς from the
 * letters around it, and whether a newer letter counts as one depends on the
 * runtime (sigma before U+A7D2 / U+A7D3); the disk folds both to σ.
 */
export function diskKey(path: string): string {
  // Each piece on its own: JavaScript upper-cases ı to I, a disk does not.
  return pathKey(path)
    .split('ı')
    .map(s => s.toLowerCase().toUpperCase().toLowerCase()
      .replace(NEWER_CAPITAL_RE, foldNewerCapital)
      .replace(/\u03C2/g, '\u03C3')
      .normalize('NFC')
      .replace(NEWER_COMPOSITE_RE, c => NEWER_COMPOSITES[c]))
    .join('ı')
}

/**
 * For testing a path against names that are protected, where a false refusal
 * of `.ｃｌａｕｄｅ/` costs nothing: diskKey over compatibility forms (NFKC:
 * full-width letters, ligatures) and without default-ignorable characters
 * (HFS+ and tools skip them). Not for telling two files apart.
 */
export function lookalikeKey(path: string): string {
  return diskKey(withoutIgnorable(path.normalize('NFKC')))
}

/** Without the code points that are drawn as nothing (Unicode `Default_Ignorable_Code_Point`). */
export function withoutIgnorable(text: string): string {
  return text.replace(DEFAULT_IGNORABLE_RE, '')
}

/**
 * Comparison key of a string that is already a clean path (or one name):
 * NFC + A–Z folded, nothing else touched.
 */
export function nameKey(s: string): string {
  return foldAsciiCase(s.normalize('NFC'))
}

/**
 * The paths/check contract's key (shared/types/private-folders.ts): like
 * pathKey, but '\\' is a separator too (a path typed on Windows).
 */
export function normalizeReservedPath(path: string): string {
  return path
    .normalize('NFC')
    .split(/[/\\]/)
    .filter(s => s.length > 0)
    .map(foldAsciiCase)
    .join('/')
}

/** True when `ancestor` is `path` itself or one of its parent folders ('' is everyone's ancestor). */
export function isSameOrAncestorPath(ancestor: string, path: string): boolean {
  if (ancestor === '') return true
  return path === ancestor || path.startsWith(`${ancestor}/`)
}

/** Parents before children, siblings by name (UTF-16 code unit order). */
export function compareScopePaths(a: string, b: string): number {
  const as = a === '' ? [] : a.split('/')
  const bs = b === '' ? [] : b.split('/')
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    if (as[i] !== bs[i]) return as[i] < bs[i] ? -1 : 1
  }
  return as.length - bs.length
}
