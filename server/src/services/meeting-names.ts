import { foldAsciiCase } from '../../shared/core/paths'

/**
 * Whether a meeting's title says a name — a company's or a まとまり's — and not a longer one that begins or ends with it
 * (「NTTデータ 定例」 does not say 「NTT」, 「日立製作所様」 does not say 「日立」). Japanese puts no space between words, so what
 * stands right beside the name must be the text's end, a separator, or one of the words titles put there.
 */
const SEPARATOR_RE = /[\s()（）「」【】[\]〔〕『』、。,:;/|×_]/
/** Dropped too, but a name may hold them (「NTT-ME」): no word's end. */
const JOINER_RE = /[・.&\-–—]/
const AFTER = [
  '様', 'さま', 'さん', '殿', '御中', '社', '株式会社', '有限会社', '合同会社', '株',
  'と', 'の', 'へ', 'に', 'は', 'が', 'を', 'も', 'や', 'ほか', 'より',
  '定例', '打合', '打ち合', '会議', '商談', '研修', '面談', '面会', '訪問', '往訪', '来訪', '提案', '相談', '説明', '契約', '導入', '案件', '報告', '共有', '確認',
  '初回', '次回', '第', '月', '年', '週', 'ミーティング', 'キックオフ', 'オンライン', 'ヒアリング', 'デモ', 'レビュー', 'フォロー', 'プロジェクト', 'セミナー', 'mtg', 'web会議',
]
const BEFORE = [
  '株式会社', '有限会社', '合同会社', '株', 'と', 'の', 'へ', 'に', 'は', 'から', '様', 'さま', '社',
  '定例', '打合せ', '打ち合わせ', '会議', '商談', '面談', '訪問', '相談', '初回', '次回', '回', '月', '日', '時', 'ミーティング', 'オンライン', 'mtg',
]

/** Comparison form: width and A–Z folded, separators dropped but remembered (`cuts`: a separator stood before this place). */
function said(text: string): { text: string; cuts: ReadonlySet<number> } {
  let out = ''
  const cuts = new Set<number>()
  for (const c of foldAsciiCase(text.normalize('NFKC'))) {
    if (SEPARATOR_RE.test(c)) cuts.add(out.length)
    else if (!JOINER_RE.test(c)) out += c
  }
  return { text: out, cuts }
}

const DIGIT_RE = /\d/

function saysPart(title: ReturnType<typeof said>, name: string): boolean {
  for (let at = title.text.indexOf(name); at >= 0; at = title.text.indexOf(name, at + 1)) {
    const end = at + name.length
    const before = title.text.slice(0, at)
    const after = title.text.slice(end)
    const opens = at === 0 || title.cuts.has(at) || BEFORE.some(w => before.endsWith(w)) || (DIGIT_RE.test(before[at - 1]) && !DIGIT_RE.test(name[0]))
    const closes = after === '' || title.cuts.has(end) || AFTER.some(w => after.startsWith(w)) || (DIGIT_RE.test(after[0]) && !DIGIT_RE.test(name[name.length - 1]))
    if (opens && closes) return true
  }
  return false
}

/** What stands in brackets at the start or the end of a title (「…（架空ラーニング株式会社）」, 「【A社】…」). */
const BRACKETED_RE = /^\s*[(（【［[]([^()（）【】［］[\]]+)[)）】］\]]|[(（【［[]([^()（）【】［］[\]]+)[)）】］\]]\s*$/g
/** What is left must be this long (in comparison form) to be told by: 「研修」 or 「定例」 alone is in every title. */
const REST_MIN = 4
/** Words that say what kind of meeting, not which: a rest made only of them (and digits) tells no まとまり from another. */
const KIND_WORDS = [...new Set([...AFTER, ...BEFORE, '期'])].map(w => said(w).text).sort((a, b) => b.length - a.length)

/** Whether `text` is nothing but the words of a kind of meeting and digits (「研修2期」, 「定例会議」). */
function onlyKindWords(text: string): boolean {
  let rest = text
  while (rest !== '') {
    const digits = /^\d+/.exec(rest)
    const word = digits ? digits[0] : KIND_WORDS.find(w => rest.startsWith(w))
    if (!word) return false
    rest = rest.slice(word.length)
  }
  return true
}

/**
 * Does the meeting's title say the まとまり's name, or the まとまり's name the meeting's title? A まとまり's name that ends (or
 * starts) with its company in brackets is said too by the meeting saying the rest — 「生成AI研修 2期のお打ち合わせ」 says
 * 「生成AI研修 2期（架空ラーニング株式会社）」 — when that rest is telling: long enough, and not only words of a kind of
 * meeting. Only a company is left out: written with its form (株式会社, （株）…), or one of `companies` (the まとまり's own);
 * any other bracket (「（2期）」「（上級編）」「（大阪）」) may be what tells it from another, and stays.
 */
export function bundleNaming(meetingTitle: string, bundleTitle: string, companies: readonly string[] = []): BundleNaming {
  const m = said(meetingTitle)
  const b = said(bundleTitle)
  const known = new Set(companies.flatMap(c => { const full = said(c).text; return [full, full.replace(COMPANY_FORM_RE, '')] }).filter(n => n.length >= 2))
  const rest = said(bundleTitle.normalize('NFKC').replace(BRACKETED_RE, (whole, start?: string, end?: string) => {
    const inside = start ?? end ?? ''
    const bare = said(inside).text.replace(HONORIFIC_END_RE, '')
    return known.has(bare) || known.has(bare.replace(COMPANY_FORM_RE, '')) || companiesWritten(inside).length > 0 ? '' : whole
  })).text
  const long = m.text.length >= 2 && b.text.length >= 2
  const whole = (long && saysPart(m, b.text)) || (rest !== b.text && rest.length >= REST_MIN && !onlyKindWords(rest) && saysPart(m, rest))
  return { said: whole ? 'whole' : long && saysPart(b, m.text) ? 'part' : null, name: rest }
}

/** `whole`: the title says the まとまり's name; `part`: its name says the title (shorter). `name`: its name without its company. */
export interface BundleNaming { said: 'whole' | 'part' | null; name: string }

/**
 * 「生成AI研修 2期」 goes on from 「生成AI研修」: the longer name begins with the shorter, or holds it anywhere when the shorter is
 * telling (「研修」 is inside most names and says nothing of them).
 */
export const goesOnFrom = (longer: BundleNaming, shorter: BundleNaming): boolean =>
  shorter.name.length >= 2 && longer.name !== shorter.name && (longer.name.startsWith(shorter.name)
    || (shorter.name.length >= REST_MIN && !onlyKindWords(shorter.name) && longer.name.includes(shorter.name)))

/** An honorific after a company's name in brackets (「（架空ラーニング様）」). */
const HONORIFIC_END_RE = /(?:様|さま|殿|御中)$/

const COMPANY_FORM_RE = /^(?:株式会社|有限会社|合同会社|株|有)|(?:株式会社|有限会社|合同会社|株|有)$/g

/**
 * Which of these companies a meeting's title says — as written, or without 「株式会社」 when what is left is telling
 * enough. Of names inside one another (「NTT」 and 「NTT データ」, the title saying the longer), the longer alone. The names
 * are read once, for however many titles.
 */
export function companiesNamed(companies: Iterable<string>): (meetingTitle: string) => ReadonlySet<string> {
  const names = [...new Set(companies)].map(company => {
    const full = said(company).text
    return { company, full, bare: full.replace(COMPANY_FORM_RE, '') }
  })
  return meetingTitle => {
    const m = said(meetingTitle)
    const found = names.filter(n => (n.full.length >= 2 && saysPart(m, n.full)) || (n.bare.length >= 2 && saysPart(m, n.bare)))
    return new Set(found.filter(n => !found.some(o => o.bare !== n.bare && o.bare.includes(n.bare))).map(n => n.company))
  }
}

const FORM = '(?:株式会社|有限会社|合同会社|\\((?:株|有|同)\\))'
const HONORIFICS = ['様', 'さま', '殿', '御中']
const NAME = '[^\\s()「」【】\\[\\]〔〕『』、。,:;/|×_]+'
const WRITTEN_RE = new RegExp(`${FORM}\\s*(${NAME})|(${NAME})${FORM}`, 'g')

/**
 * The companies a meeting's title writes with their form (「架空テクノ株式会社」, 「株式会社架空様」), without it: a company
 * nobody has a record of can still be told by name. A name with no form is not guessed at.
 */
export function companiesWritten(meetingTitle: string): string[] {
  const names = [...meetingTitle.normalize('NFKC').matchAll(WRITTEN_RE)].map(m => {
    if (m[2]) return m[2]
    // Behind the form only an honorific ends a name nobody knows: a word like 「の」 or 「研修」 may be part of it
    // (「株式会社架空の森様」 is not 「架空」), so the longer reading stays, which matches less.
    const ends = HONORIFICS.map(w => m[1].indexOf(w, 2)).filter(at => at > 0)
    return ends.length > 0 ? m[1].slice(0, Math.min(...ends)) : m[1]
  })
  return [...new Set(names.filter(n => n.length >= 2))]
}
