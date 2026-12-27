/**
 * A company Skill's browser declaration (`browser.yaml`, redesign step ⑥; agent-browser.md "A Skill's browser
 * declaration and its approval"). The FDE turns a recording into a company Skill; the core reads only this small file:
 * the domain the Skill operates, the write targets it may use with how many times each, the addresses that must never be
 * read (a GET that changes something), the addresses read again after writing, and an optional account marker. The
 * shape is the core's; every value is the company's. **This module knows no site.**
 *
 * Pure (shared-core.md): parsed with the core's strict YAML subset (`yaml-lite.ts`: no anchors, aliases, tags or block
 * scalars), then checked strictly — every object exactly its keys, every list and string within its limit. The server
 * reads the file from the company's own data (never from the app) and builds the write frames from it
 * (`browserSkillFrames`); the domain must be one the company registered (`browserSkillDomainProblem`).
 *
 * Path patterns share the recording's placeholders (`browser-recording.ts`): `{n}` a number, `{x}` any one segment; an
 * after-read address may also use `{created}` (what a write of this run created). A literal segment is plain ASCII
 * (`A–Z a–z 0–9 . _ ~ -`, never `.` or `..`), so an address cannot hide an encoded slash, a dot segment or a query.
 *
 * **An exact query** (agent-browser.md "A write with an exact query"): a write target may carry `query`, the raw query
 * string its address must carry **exactly** (`key` or `key=value` plain words joined by `&`, in the declared order, each key
 * once, never a method override or a login / CSRF / session name). Without it, an address with any query fits nothing.
 * A value may be `{n}` or `{x}` (agent-browser.md "A query value not fixed"): one sent value of that kind, never empty.
 *
 * **What this run made** (agent-browser.md "Writes only to what this run made"): a write target may carry an `id`, and a
 * later target's path one `{made:<id>}` segment — that segment then fits only an id the named target's own write returned
 * in this same run (the server records it from the run's PC's report; `browser-frame-match.ts` asks it). An id named before
 * its target is declared, by the target itself or not declared at all is refused here. The parsed (and the server's
 * frames') path carries the target's place instead: `{made:2}` = the second write target, so the frames need no id.
 *
 * **A write the person sends from ACB** (`confirm: person`, browser design 12-22 §2): the page's write to such a target is
 * held and sent only after the person presses 「申請する」 in ACB for that one held write. Such a target must declare
 * `body`, and every field it names must be explained to the person: bound to a promised value (`bind`), shown under a
 * heading the approver chose (`show`), or fixed (`fields`); the frameworks' anti-forgery fields are the only others. So
 * a held write with a field nobody can explain is refused, never asked (`browserConfirmUnexplained`). A target the person
 * sends and one they do not may never address the same thing (`confirm-overlap`): which kind a write is never depends on
 * which frame it was matched to. An older app does not know the key and refuses the file, so it never runs such a Skill.
 */
import { normalizeBrowserHost } from './browser-operation'
import { isSensitiveFieldName } from './browser-recording'
import { isValidFolderName, isValidSkillName } from './names'
import { isYamlMap, parseYamlLite, type YamlValue } from './yaml-lite'

/** The file's name inside the Skill's folder. */
export const BROWSER_SKILL_FILE = 'browser.yaml'

/**
 * Where a company Skill with a browser declaration may stand, and its identity (agent-browser.md "A Skill's browser
 * declaration and its approval", "Department Skills"): the company's `.claude/skills/<name>`, or a department's
 * `<department folder>/.claude/skills/<name>` — exactly the places Claude Code reads Skills from for a consultation
 * (its working folder is the company folder or a department's, `settingSources: ['project']` reads `.claude/skills/`
 * there and in its parents) and where the Skill shelf places a department's Skill (`shelfTargets`). Deeper folders and
 * a private folder (its own repository) are not places of a browser Skill. Two departments may each have a Skill of
 * one name: the path, never the name alone, tells them apart.
 */
export interface BrowserSkillPlace {
  /** The department's folder (NFC, as stored), or null for the company's. */
  department: string | null
  name: string
  /** `.claude/skills/<name>` or `<department>/.claude/skills/<name>`. */
  path: string
}

const SKILL_PLACE_RE = /^(?:([^/]+)\/)?\.claude\/skills\/([^/]+)$/
/** A Skill path's longest spelling (a folder name ≤ 255 bytes, a Skill name ≤ 64 characters). */
export const BROWSER_SKILL_PATH_MAX = 400

/** The path of a Skill at a place (`department` null: the company's). */
export function browserSkillPathOf(department: string | null, name: string): string {
  return department === null ? `.claude/skills/${name}` : `${department}/.claude/skills/${name}`
}

/**
 * A Skill path as `browserSkillPathOf` spells it, or null: NFC, at most one department folder (a valid department folder
 * name: never hidden, no slash), a valid Skill name. Nothing else — a deeper folder, `..`, a trailing slash — is one.
 */
export function parseBrowserSkillPath(path: unknown): BrowserSkillPlace | null {
  if (typeof path !== 'string' || path.length === 0 || path.length > BROWSER_SKILL_PATH_MAX || path.normalize('NFC') !== path) return null
  const m = SKILL_PLACE_RE.exec(path)
  if (!m) return null
  const department = m[1] ?? null
  const name = m[2]
  if (!isValidSkillName(name) || (department !== null && !isValidFolderName(department))) return null
  return { department, name, path }
}

/** Where a Skill belongs, in the words the admin page and the notices say: 「全社」 or 「部署「<folder>」」. */
export function browserSkillPlaceWords(department: string | null): string {
  return department === null ? '全社' : `部署「${department}」`
}

/**
 * A Skill as the AI names it: its name (`order-copy`) or its path (`営業/.claude/skills/order-copy`, in NFC) — or null.
 * Which Skill a name means is the server's to say (only when exactly one is there for the member).
 */
export function browserSkillRef(skill: unknown): string | null {
  if (typeof skill !== 'string' || skill.length === 0 || skill.length > BROWSER_SKILL_PATH_MAX) return null
  if (isValidSkillName(skill)) return skill
  return parseBrowserSkillPath(skill.normalize('NFC'))?.path ?? null
}

export const BROWSER_SKILL_LIMITS = Object.freeze({
  /** The file's size in UTF-8 bytes. */
  bytes: 8 * 1024,
  writes: 16,
  /** A write target's most uses in one run. */
  max: 20,
  neverRead: 32,
  afterRead: 16,
  /** Fixed fields of one write target. */
  fields: 8,
  path: 200,
  segments: 16,
  queryParts: 5,
  /** A write target's exact query (its raw string, without the `?`). */
  writeQuery: 100,
  fieldName: 64,
  fieldValue: 100,
  marker: 64,
  /** The body fields a write target lists as free to carry (`body`; agent-browser.md "The run's promise"). */
  body: 32,
  /** The body fields bound to a promised value (`bind`) and each value's label. */
  bind: 8,
  bindLabel: 40,
  /** The body fields shown to the person under a heading before they send (`show`) and each heading's length. */
  show: 16,
  showLabel: 40,
  /** The words on the button the person presses to send a `confirm: person` write (`button`; default 「申請する」). */
  button: 8,
  /** The file fields of a `confirm: person` write (`files`; one file each, from the company folder, shown on the card). */
  files: 4,
  /** A receipt's heading and its shape (`receipt`). */
  receiptLabel: 20,
  receiptNumber: 40,
})

export type BrowserSkillMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export const BROWSER_SKILL_METHODS: readonly BrowserSkillMethod[] = ['POST', 'PUT', 'PATCH', 'DELETE']
/** What a body's `_method` may say (I4: only on a POST, and only when the frame names it). */
const OVERRIDE_METHODS = ['PUT', 'PATCH', 'DELETE'] as const
/**
 * The method a `_method` names, however it is cased (frameworks write `put` and `PUT` alike); anything else as it is, so it
 * is compared, refused and shown as what it says. A declared one is kept in this spelling: `delete` is a delete everywhere.
 */
export const browserOverrideMethod = (v: string): string => OVERRIDE_METHODS.find(m => m === v.toUpperCase()) ?? v

/**
 * One write target: the method, the path pattern, the exact query (null: the address carries none), at most `max` uses, and
 * body fields that must hold exactly these values. `query` is required in the type, so no copy of a frame can drop it (a
 * frame that lost its query would let the same path through without it).
 */
export interface BrowserSkillWrite {
  method: BrowserSkillMethod
  path: string
  query: string | null
  max: number
  fields: Readonly<Record<string, string>>
  /**
   * The run's promise (agent-browser.md "The run's promise"): the other body fields a write of this target may carry
   * (`body`: besides its fixed fields, its `bind` fields, `_method` and login / CSRF / session fields). Absent: not declared,
   * so no field is "outside the promise" (a Skill written before keeps working as it did).
   */
  body?: readonly string[]
  /**
   * The body fields that must hold the value the run promised under a label (`bind: { title: 名前 }`): the person's own
   * value of that name, or one they approved on a card. Absent: none.
   */
  bind?: Readonly<Record<string, string>>
  /**
   * `person`: a write of this target is sent only when the person pressed 「申請する」 in ACB for that held write. Absent:
   * the run's usual rules (the plan card, the promise).
   */
  confirm?: 'person'
  /**
   * Body fields shown to the person on the card before they send, under the heading the approver chose (`show: { route:
   * 承認経路 }`). Only on a `confirm: person` target. Absent: none.
   */
  show?: Readonly<Record<string, string>>
  /**
   * `show: all`: the card shows **every** field the write carries, by the page's own heading or the site's name, whatever
   * they are, so nothing goes unseen and no field stops it (a form showing its send whole needs no list of its fields: an
   * unchecked box, a row more). Only on a `confirm: person` target, instead of `body` / `bind` / `show` / `money`.
   */
  showAll?: true
  /**
   * The words on the button the person presses to send it (`button: 注文する`), one clean line of 1–8 characters. Only on a
   * `confirm: person` target. Absent: 「申請する」.
   */
  button?: string
  /**
   * The `bind` / `show` fields whose value is an amount in yen (`money: [price]`): the card shows a whole number as
   * 「1,200 円」 (the value sent is unchanged). Only on a `confirm: person` target. Absent: none.
   */
  money?: readonly string[]
  /**
   * The multipart fields that carry a file, each under the heading the card shows it with (`files: { contract: 契約書 }`;
   * design 「ブラウザの添付」 12-23): one file each, of the company folder, that the person sees on the card before they
   * press — the app itself assembles what goes out from its own copy of that file. Only on a `confirm: person` target.
   * Absent: no file is ever sent to it (a file in its write is refused, as before).
   */
  files?: Readonly<Record<string, string>>
  /**
   * The number the site answers for what this write made (`receipt: { label: 受付番号, number: R-{n} }`; 12/23 run-through,
   * gap 20): the app finds it in the site's answer to the write by the approved shape alone — the literal characters as
   * written, `{n}` 1–12 digits, `{x}` 1–24 letters or digits — so nothing else of the page can pass, and hands that one
   * value, under the label, to the consultation AI and the card. Absent: none.
   */
  receipt?: BrowserSkillReceipt
}

/** A write's receipt: the heading it is told under and its shape (`BrowserSkillWrite.receipt`). */
export interface BrowserSkillReceipt { label: string; number: string }

/** The button's words when a `confirm: person` target names none. */
export const BROWSER_CONFIRM_BUTTON_DEFAULT = '申請する'

/** The values `confirm` may take: only the person, today. */
export const BROWSER_SKILL_CONFIRMS = ['person'] as const

/** Whether one press may ever stand for many of this write (「まとめて押せるようにする」): a person's own send, never one with a file nor one that deletes (nothing takes it back). */
export const browserSendMarkable = (w: BrowserSkillWrite): boolean =>
  w.confirm === 'person' && w.files === undefined
  && w.method !== 'DELETE' && !Object.entries(w.fields).some(([k, v]) => k.toLowerCase() === '_method' && v.toLowerCase() === 'delete')

export interface BrowserSkillDeclaration {
  domain: string
  writes: readonly BrowserSkillWrite[]
  neverRead: readonly string[]
  afterRead: readonly string[]
  /** A generic account marker: the content of `<meta name="…">` on the site's pages. */
  accountMarker: { meta: string } | null
  /** Only `none` today (design memo §7-3: the optional safe patterns come later). */
  safePattern: 'none'
}

/** The frames the server builds from an approved declaration (what step ⑤'s permit checks a write against). */
export type BrowserSkillFrames = BrowserSkillDeclaration

/** Why a declaration is refused: fixed words (never a piece of the file). */
export type BrowserSkillProblem =
  | 'too-large'
  | 'not-yaml'
  | 'not-object'
  | 'unknown-key'
  | 'missing-key'
  | 'bad-domain'
  | 'bad-writes'
  | 'bad-method'
  | 'bad-path'
  | 'bad-max'
  | 'bad-fields'
  | 'bad-query'
  | 'bad-override'
  | 'bad-body'
  | 'bad-bind'
  | 'bad-confirm'
  | 'bad-show'
  | 'bad-button'
  | 'bad-money'
  | 'bad-files'
  | 'bad-receipt'
  | 'confirm-overlap'
  | 'duplicate-write'
  | 'bad-write-id'
  | 'bad-made'
  | 'bad-maker'
  | 'made-covered'
  | 'bad-never-read'
  | 'bad-after-read'
  | 'bad-account-marker'
  | 'bad-safe-pattern'
  | 'not-registered'

/** Plain Japanese for each problem (the admin's 「Skill の承認」 and refusals). */
export const BROWSER_SKILL_PROBLEM_WORDS: Readonly<Record<BrowserSkillProblem, string>> = Object.freeze({
  'too-large': '宣言のファイルが大きすぎます（8KB まで）。',
  'not-yaml': '宣言のファイルを読めません（書き方が決まりに合っていません）。',
  'not-object': '宣言のファイルの形が決まりに合っていません。',
  'unknown-key': '宣言に、決まりにない項目があります。',
  'missing-key': '宣言に、必要な項目（domain・writes）がありません。',
  'bad-domain': '宣言のドメインの書き方が決まりに合っていません。',
  'bad-writes': '書き込み先の一覧の書き方が決まりに合っていません。',
  'bad-method': '書き込み先の方法は POST・PUT・PATCH・DELETE のどれかにしてください。',
  'bad-path': '書き込み先のアドレスの書き方が決まりに合っていません。',
  'bad-max': '書き込み先の回数は 1〜20 にしてください。',
  'bad-fields': '書き込み先の決まった項目の書き方が決まりに合っていません。',
  'bad-query': '書き込み先のアドレスの後ろ（?のあと、query）は、「名前」か「名前=値」（英数字と . _ ~ - だけ。決まっていない値は {n}（数字）か {x}）を & でつないだもの（5つまで、同じ名前は1回）にしてください。method やログイン・合言葉にかかわる名前は書けません。',
  'bad-override': '_method は POST の書き込み先にだけ、PUT・PATCH・DELETE のどれかで書けます。',
  'bad-body': '書き込み先の body（ほかに送ってよい項目の名前の一覧）は、英字で始まる項目の名前を 32 個まで、重ねずに書いてください。決まった項目・_method・ログインや合言葉にかかわる名前は書けません。',
  'bad-bind': '書き込み先の bind（約束した値を入れる項目）は、「項目の名前: 値の呼び名（40文字まで）」を 8 個まで書いてください。決まった項目・_method・ログインや合言葉にかかわる項目は書けず、body を書いたときは body にある項目だけです。',
  'bad-confirm': '書き込み先の confirm は person だけが書けます。confirm: person の書き込み先には body を書き、body のどの項目も bind（約束した値）か show（見せる見出し）のどちらかに入れてください（送る前に、送る中身を全部見せるためです）。body を書かずに show: all とすると、送る欄を全部、名前と値のまま見せます。',
  'bad-show': '書き込み先の show（送る前に見せる項目）は、confirm: person の書き込み先にだけ、「項目の名前: 見出し（40文字まで）」を 16 個まで書けます。body にある項目だけで、決まった項目・bind の項目・ログインや合言葉にかかわる項目は書けません。',
  'bad-button': '書き込み先の button（人が押すボタンの言葉）は、confirm: person の書き込み先にだけ、8文字までの1行で書けます（例: 注文する）。',
  'bad-money': '書き込み先の money（金額として「1,200 円」と見せる項目）は、confirm: person の書き込み先にだけ、bind か show にある項目の名前を並べて書けます。',
  'bad-files': '書き込み先の files（添付するファイルの欄）は、confirm: person の書き込み先にだけ、「欄の名前: 見出し（40文字まで）」を 4 個まで書けます。決まった項目・body・bind・show の項目、ログインや合言葉にかかわる名前は書けません。',
  'bad-receipt': '書き込み先の receipt（サイトが答える受付番号など）は、body を書いた書き込み先にだけ、「label: 見出し（20文字まで）」と「number: 番号の形」を書いてください。番号の形は英数字・_・- と、{n}（数字）か {x}（英数字）を1つ以上つないだもの（40文字まで。例: R-{n}）で、{n}・{x} のすぐ後ろは - か _ か終わりにしてください。',
  'confirm-overlap': 'ACB で人が押してから送る書き込み先（confirm: person）と、押さずに送る書き込み先が、同じところに書ける形になっています。どちらか一方にしてください。',
  'duplicate-write': '同じ書き込み先が2回書かれています。',
  'bad-write-id': '書き込み先の名前（id）は、英小文字で始まる英小文字・数字・ハイフン（32文字まで）で、ほかと重ならないようにしてください。',
  'bad-made': '「この作業で作ったもの」の指定（{made:名前}）は、それより前に書いた書き込み先の名前を1つだけ指してください。',
  'bad-maker': '名前（id）をつけられるのは、新しく作る書き込み先（_method のない POST）だけです。',
  'made-covered': '「この作業で作ったもの」にだけ書く書き込み先と同じ方法で、ほかのものにも書ける広い書き込み先があります。',
  'bad-never-read': '読んではいけないアドレスの書き方が決まりに合っていません。',
  'bad-after-read': '書いたあとに読むアドレスの書き方が決まりに合っていません。',
  'bad-account-marker': 'アカウントの目印の書き方が決まりに合っていません。',
  'bad-safe-pattern': '安全な型は、いまは none だけです。',
  'not-registered': '宣言のドメインが、この会社のブラウザ操作に登録されていません。',
})

export type BrowserSkillParse = { ok: true; declaration: BrowserSkillDeclaration } | { ok: false; problem: BrowserSkillProblem }

const TOP_KEYS = ['domain', 'writes', 'never_read', 'after_read', 'account_marker', 'safe_pattern'] as const
const WRITE_KEYS = ['id', 'method', 'path', 'query', 'max', 'fields', 'body', 'bind', 'confirm', 'show', 'button', 'money', 'files', 'receipt'] as const
/** A write target's name (`id`), what a later target's `{made:<id>}` refers to. */
export const BROWSER_SKILL_WRITE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/
const MADE_BY_ID_RE = /^\{made:([a-z][a-z0-9-]{0,31})\}$/
const MADE_BY_PLACE_RE = /^\{made:([1-9][0-9]?)\}$/

/**
 * The write target whose own write's id a frame path's `{made:<n>}` segment stands for (1-based, the parsed form), or
 * null when the path has none. Every `{made:…}` path holds exactly one such segment (the parser's rule).
 */
export function browserMadeFrom(path: string): number | null {
  for (const seg of path.split('?')[0].split('/')) {
    const m = MADE_BY_PLACE_RE.exec(seg)
    if (m) return Number(m[1])
  }
  return null
}

/** The `{made:<n>}` segment of the parsed form (`browser-frame-match.ts` reads it). */
export const browserMadeSegmentPlace = (segment: string): number | null => {
  const m = MADE_BY_PLACE_RE.exec(segment)
  return m ? Number(m[1]) : null
}

const isMap = (v: unknown): v is Record<string, YamlValue> => isYamlMap(v as YamlValue | undefined)
const onlyKeys = (o: Record<string, unknown>, allowed: readonly string[]) => Object.keys(o).every(k => allowed.includes(k))

/** UTF-8 length without a package or a Node built-in. */
function utf8Length(text: string): number {
  let n = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
  }
  return n
}

const LITERAL_SEGMENT_RE = /^[A-Za-z0-9._~-]+$/
const QUERY_WORD_RE = /^[A-Za-z0-9._~-]+$/

/**
 * A declared query value that is not fixed (agent-browser.md "A query value not fixed"): `{n}` (digits) or `{x}` (one plain
 * word), always the whole value of a `key=` part.
 */
export const BROWSER_SKILL_QUERY_PLACEHOLDERS = ['{n}', '{x}'] as const
export const isBrowserSkillQueryPlaceholder = (v: string): boolean => (BROWSER_SKILL_QUERY_PLACEHOLDERS as readonly string[]).includes(v)
/** What a value placeholder fits in a sent address: never empty, never encoded (no `%`, `+`, `;`, `#`, `=`), ≤ 64. */
const QUERY_PLACEHOLDER_FITS: Readonly<Record<string, RegExp>> = Object.freeze({ '{n}': /^[0-9]{1,64}$/, '{x}': /^[A-Za-z0-9._~-]{1,64}$/ })

/**
 * Does a sent raw query (everything after the first `?`) fit a declared one (the grammar's: `browserSkillQueryProblem`)?
 * Without a placeholder: the identical string, byte for byte. With one: the same number of `&` parts in the same order,
 * each name byte for byte, an `=` exactly where the declaration has one, a literal value byte for byte and a placeholder
 * value as `QUERY_PLACEHOLDER_FITS` says — so another order, an extra / missing / repeated key, an empty or encoded value,
 * `;`, `+`, `#` or a second `=` never fit. No shortcut on equal strings: a sent `page={n}` is not a number (Codex review).
 */
export function browserSkillQueryFits(declared: string, sent: string): boolean {
  const want = declared.split('&')
  const got = sent.split('&')
  if (want.length !== got.length) return false
  return want.every((w, i) => {
    const g = got[i]
    const wa = w.indexOf('=')
    const ga = g.indexOf('=')
    if (wa === -1 || ga === -1) return w === g
    if (w.slice(0, wa) !== g.slice(0, ga)) return false
    const wv = w.slice(wa + 1)
    const fits = isBrowserSkillQueryPlaceholder(wv) ? QUERY_PLACEHOLDER_FITS[wv] : null
    return fits === null ? wv === g.slice(ga + 1) : fits.test(g.slice(ga + 1))
  })
}

/** True when a declared query has a value placeholder (`key={n}` / `key={x}`). */
export const browserSkillQueryHasPlaceholder = (query: string): boolean =>
  query.split('&').some(p => p.includes('=') && isBrowserSkillQueryPlaceholder(p.slice(p.indexOf('=') + 1)))

/** A declared query in plain words for a card: a placeholder value said as （何かの数字） / （何かの値）, never a guess. */
export function browserSkillQueryWords(query: string): string {
  return query.split('&').map((part) => {
    const at = part.indexOf('=')
    if (at === -1) return part
    const v = part.slice(at + 1)
    return `${part.slice(0, at + 1)}${v === '{n}' ? '（何かの数字）' : v === '{x}' ? '（何かの値）' : v}`
  }).join('&')
}

/**
 * A path pattern: `/` + segments, each a plain literal (not `.` / `..`) or a placeholder (`{n}`, `{x}`, and `{created}`
 * only where allowed); a trailing `/` is kept; a query only where allowed (`key` or `key=value`, plain words).
 */
export function isBrowserSkillPath(s: unknown, allow: { query?: boolean; created?: boolean; made?: boolean } = {}): s is string {
  if (typeof s !== 'string' || s.length === 0 || s.length > BROWSER_SKILL_LIMITS.path || !s.startsWith('/')) return false
  const q = s.indexOf('?')
  const path = q === -1 ? s : s.slice(0, q)
  const segments = path.split('/').slice(1)
  if (segments.length > BROWSER_SKILL_LIMITS.segments) return false
  const ok = segments.every((seg, i) => {
    if (seg === '') return i === segments.length - 1 // `/` alone, or a trailing slash
    if (seg === '{n}' || seg === '{x}') return true
    if (seg === '{created}') return allow.created === true
    if (MADE_BY_ID_RE.test(seg)) return allow.made === true
    return LITERAL_SEGMENT_RE.test(seg) && seg !== '.' && seg !== '..'
  })
  if (!ok) return false
  if (q === -1) return true
  if (!allow.query) return false
  const parts = s.slice(q + 1).split('&')
  if (parts.length > BROWSER_SKILL_LIMITS.queryParts) return false
  return parts.every((p) => {
    const [k, v, ...rest] = p.split('=')
    return rest.length === 0 && QUERY_WORD_RE.test(k) && (v === undefined || QUERY_WORD_RE.test(v))
  })
}

/**
 * A write target's exact query: the one canonical spelling, so the match can compare the held address's raw query byte for
 * byte (agent-browser.md "A write with an exact query"). 1–5 parts joined by `&`; a part is `key` or `key=value`, each a
 * plain word (`A–Z a–z 0–9 . _ ~ -`: no `%`, `+`, `;`, `#`, `?`, space or empty part, so no encoding has two spellings); a key
 * once (A–Z folded: a site may read `Return` and `return` alike); `key=` (an empty value) is refused — a bare `key` is the
 * only way to say "present without a value", so the two can never be confused; **no key naming a method** (`_method`,
 * `X-HTTP-Method-Override`, `method`… anything containing `method`, A–Z folded: an override never rides in the address)
 * and no login, CSRF or session name (`isSensitiveFieldName`). **A value may be a placeholder** (agent-browser.md "A query
 * value not fixed"): `{n}` or `{x}`, the whole value — never part of one, never a name. Null when it is one.
 */
export function browserSkillQueryProblem(q: unknown): 'bad-query' | null {
  if (typeof q !== 'string' || q.length === 0 || q.length > BROWSER_SKILL_LIMITS.writeQuery) return 'bad-query'
  const parts = q.split('&')
  if (parts.length > BROWSER_SKILL_LIMITS.queryParts) return 'bad-query'
  const keys = new Set<string>()
  for (const part of parts) {
    const at = part.indexOf('=')
    const key = at === -1 ? part : part.slice(0, at)
    const value = at === -1 ? null : part.slice(at + 1)
    if (!QUERY_WORD_RE.test(key) || (value !== null && !QUERY_WORD_RE.test(value) && !isBrowserSkillQueryPlaceholder(value))) return 'bad-query'
    const folded = key.replace(/[A-Z]/g, c => c.toLowerCase())
    if (keys.has(folded) || folded.includes('method') || isSensitiveFieldName(key)) return 'bad-query'
    keys.add(folded)
  }
  return null
}

const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.[\]-]*$/
const FIELD_VALUE_RE = /^[A-Za-z0-9_.:-]+$/

function fieldsOf(v: unknown): Record<string, string> | null {
  if (v === undefined) return {}
  if (!isMap(v)) return null
  const keys = Object.keys(v)
  if (keys.length > BROWSER_SKILL_LIMITS.fields) return null
  const out: Record<string, string> = {}
  for (const k of keys) {
    if (k.length > BROWSER_SKILL_LIMITS.fieldName || !FIELD_NAME_RE.test(k)) return null
    // A login, CSRF or session value never belongs in a company file (the page puts it in; the core never sees it).
    if (isSensitiveFieldName(k)) return null
    const raw = v[k]
    const value = typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? String(raw) : raw
    if (typeof value !== 'string' || value.length > BROWSER_SKILL_LIMITS.fieldValue || !FIELD_VALUE_RE.test(value)) return null
    out[k] = value
  }
  return out
}

/** A write target as written: its own `id` (or null) beside the write; the path may still name `{made:<id>}`. */
function writeOf(v: unknown): { id: string | null; write: BrowserSkillWrite } | BrowserSkillProblem {
  if (!isMap(v) || !onlyKeys(v, WRITE_KEYS)) return 'bad-writes'
  if (v.method === undefined || v.path === undefined || v.max === undefined) return 'bad-writes'
  if (v.id !== undefined && (typeof v.id !== 'string' || !BROWSER_SKILL_WRITE_ID_RE.test(v.id))) return 'bad-write-id'
  if (typeof v.method !== 'string' || !(BROWSER_SKILL_METHODS as readonly string[]).includes(v.method)) return 'bad-method'
  if (!isBrowserSkillPath(v.path, { made: true })) return 'bad-path'
  if (v.query !== undefined && browserSkillQueryProblem(v.query)) return 'bad-query'
  if (typeof v.max !== 'number' || !Number.isSafeInteger(v.max) || v.max < 1 || v.max > BROWSER_SKILL_LIMITS.max) return 'bad-max'
  const fields = fieldsOf(v.fields)
  if (!fields) return 'bad-fields'
  const method = v.method as BrowserSkillMethod
  if ('_method' in fields) {
    fields._method = browserOverrideMethod(fields._method)
    if (method !== 'POST' || !(OVERRIDE_METHODS as readonly string[]).includes(fields._method)) return 'bad-override'
  }
  // Only a create names what it made: a write that changes something that already exists (another method, an override)
  // would hand on an id the run did not make (independent review).
  if (v.id !== undefined && (method !== 'POST' || '_method' in fields)) return 'bad-maker'
  const query = (v.query as string | undefined) ?? null
  const body = bodyOf(v.body, fields)
  if (body === false) return 'bad-body'
  const bind = bindOf(v.bind, fields, body)
  if (bind === false) return 'bad-bind'
  if (v.confirm !== undefined && !(BROWSER_SKILL_CONFIRMS as readonly unknown[]).includes(v.confirm)) return 'bad-confirm'
  const confirm = v.confirm === 'person'
  const showAll = v.show === 'all'
  if (showAll && (!confirm || body !== undefined || bind !== undefined || v.money !== undefined)) return 'bad-show'
  const show = showAll ? undefined : showOf(v.show, fields, body, bind)
  if (show === false || (show !== undefined && !confirm)) return 'bad-show'
  if (v.button !== undefined && (!confirm || !isCleanLabel(v.button, BROWSER_SKILL_LIMITS.button))) return 'bad-button'
  const money = moneyOf(v.money, bind, show)
  if (money === false || (money !== undefined && !confirm)) return 'bad-money'
  const files = filesOf(v.files, fields, body, bind, show)
  if (files === false || (files !== undefined && !confirm)) return 'bad-files'
  const receipt = v.receipt === undefined ? undefined : receiptOf(v.receipt)
  // Kept with the write's promise (body / bind / show: all), so only a write that declares one.
  if (receipt === null || (receipt !== undefined && body === undefined && !showAll)) return 'bad-receipt'
  // A write the person sends: every field it may carry is explained on the card (bound, shown or fixed).
  if (confirm && !showAll && (body === undefined || body.some(k => !Object.prototype.hasOwnProperty.call(bind ?? {}, k) && !Object.prototype.hasOwnProperty.call(show ?? {}, k)))) {
    return 'bad-confirm'
  }
  return {
    id: (v.id as string | undefined) ?? null,
    write: {
      method, path: v.path, query, max: v.max, fields: Object.freeze(fields),
      ...(body ? { body: Object.freeze(body) } : {}), ...(bind ? { bind: Object.freeze(bind) } : {}),
      ...(confirm ? { confirm: 'person' as const } : {}), ...(show ? { show: Object.freeze(show) } : {}), ...(showAll ? { showAll: true as const } : {}),
      ...(v.button !== undefined ? { button: v.button as string } : {}), ...(money ? { money: Object.freeze(money) } : {}),
      ...(files ? { files: Object.freeze(files) } : {}), ...(receipt ? { receipt } : {}),
    },
  }
}

/** A receipt's shape: literal `[A-Za-z0-9_-]` and `{n}` / `{x}`, at least one of those. */
const RECEIPT_NUMBER_RE = /^(?:[A-Za-z0-9_-]|\{n\}|\{x\})+$/
const RECEIPT_KEYS = ['label', 'number'] as const

function receiptOf(v: unknown): BrowserSkillReceipt | null {
  if (!isMap(v) || !onlyKeys(v, RECEIPT_KEYS)) return null
  if (!isCleanLabel(v.label, BROWSER_SKILL_LIMITS.receiptLabel)) return null
  const n = v.number
  if (typeof n !== 'string' || n.length > BROWSER_SKILL_LIMITS.receiptNumber || !RECEIPT_NUMBER_RE.test(n) || !/\{[nx]\}/.test(n)) return null
  // A placeholder ends the shape or is followed by - or _ (never a letter, a digit or another placeholder): where each one
  // ends is then fixed by the next character, so finding it in a long answer takes linear time (Codex review: no backtracking).
  if (/\{[nx]\}(?![-_]|$)/.test(n)) return null
  return Object.freeze({ label: v.label, number: n })
}

/** Is this a receipt as a declaration may write it (the server's view and the app's copy are read with it too). */
export function isBrowserSkillReceipt(v: unknown): v is BrowserSkillReceipt {
  const r = receiptOf(v)
  return r !== null && r.label === (v as BrowserSkillReceipt).label && r.number === (v as BrowserSkillReceipt).number
}

/**
 * The one number of the receipt's shape in the site's answer to the write (its body as text), standing on its own (no
 * letter, digit, `_` or `-` right before or after it); null when there is none, or when the answer holds two different ones:
 * which of them this write made cannot be told, and the first would be a guess (an earlier application's number listed
 * above it went into the record). The same number written twice is one. Only that value ever leaves this function.
 */
export function browserReceiptIn(receipt: BrowserSkillReceipt, answer: string): string | null {
  if (!isBrowserSkillReceipt(receipt) || typeof answer !== 'string') return null
  const source = receipt.number.split(/(\{[nx]\})/).filter(p => p !== '')
    .map(p => (p === '{n}' ? '[0-9]{1,12}' : p === '{x}' ? '[A-Za-z0-9]{1,24}' : p.replace(/-/g, '\\-'))).join('')
  let found: string | null = null
  for (const m of answer.slice(0, 512 * 1024).matchAll(new RegExp(`(?<![A-Za-z0-9_-])(${source})(?![A-Za-z0-9_-])`, 'g'))) {
    if (found !== null && m[1] !== found) return null
    found = m[1]
  }
  return found
}

/**
 * `files`: 1–4 file fields, each a field name no other key names (fixed, `body`, `bind`, `show`: a file part is never a
 * text field) and never a login / CSRF / session one, under a clean heading. Absent → undefined; anything else → false.
 */
function filesOf(
  v: unknown, fixed: Readonly<Record<string, string>>, body: readonly string[] | undefined,
  bind: Readonly<Record<string, string>> | undefined, show: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined | false {
  if (v === undefined) return undefined
  if (!isMap(v)) return false
  const keys = Object.keys(v)
  if (keys.length === 0 || keys.length > BROWSER_SKILL_LIMITS.files) return false
  const has = (o: Readonly<Record<string, string>> | undefined, k: string) => o !== undefined && Object.prototype.hasOwnProperty.call(o, k)
  const out: Record<string, string> = {}
  for (const k of keys) {
    if (!bindFieldName(k) || has(fixed, k) || has(bind, k) || has(show, k) || (body ?? []).includes(k)) return false
    if (!isCleanLabel(v[k], BROWSER_SKILL_LIMITS.showLabel)) return false
    out[k] = v[k] as string
  }
  return out
}

/** `money`: 1–16 distinct field names, each a `bind` or `show` field. Absent → undefined; anything else → false. */
function moneyOf(v: unknown, bind: Readonly<Record<string, string>> | undefined, show: Readonly<Record<string, string>> | undefined): string[] | undefined | false {
  if (v === undefined) return undefined
  if (!Array.isArray(v) || v.length === 0 || v.length > BROWSER_SKILL_LIMITS.show || new Set(v).size !== v.length) return false
  const has = (o: Readonly<Record<string, string>> | undefined, k: string) => o !== undefined && Object.prototype.hasOwnProperty.call(o, k)
  return v.every(k => typeof k === 'string' && (has(bind, k) || has(show, k))) ? [...v as string[]] : false
}

/** A heading `bind` or `show` gives a field: one clean line of 1–`max` characters in NFC. */
const isCleanLabel = (label: unknown, max: number): label is string =>
  typeof label === 'string' && label.length > 0 && label.length <= max && label.trim() === label
  && label.normalize('NFC') === label && !LABEL_BAD_RE.test(label)

/**
 * `show`: 1–16 `field: heading`; a field listed in `body` (so `body` must be declared), never fixed, never bound, never a
 * login / CSRF / session one. Absent → undefined; anything else → false.
 */
function showOf(v: unknown, fixed: Readonly<Record<string, string>>, body: readonly string[] | undefined, bind: Readonly<Record<string, string>> | undefined): Record<string, string> | undefined | false {
  if (v === undefined) return undefined
  if (!isMap(v) || body === undefined) return false
  const keys = Object.keys(v)
  if (keys.length === 0 || keys.length > BROWSER_SKILL_LIMITS.show) return false
  const out: Record<string, string> = {}
  for (const k of keys) {
    if (!bindFieldName(k) || Object.prototype.hasOwnProperty.call(fixed, k) || Object.prototype.hasOwnProperty.call(bind ?? {}, k) || !body.includes(k)) return false
    if (!isCleanLabel(v[k], BROWSER_SKILL_LIMITS.showLabel)) return false
    out[k] = v[k] as string
  }
  return out
}

/**
 * The fields of a held write to a `confirm: person` target that nobody could explain to the person (sorted): every name
 * that is not fixed, bound, shown or one of the frameworks' anti-forgery fields. Such a write is refused, never asked
 * (browser design 12-22 §2-2). A target without `confirm`: none (its rules are the run's promise); one with `showAll`: none
 * either, since its card shows every field the write carries, by the site's own name when there is no better one.
 */
export function browserConfirmUnexplained(
  frame: Pick<BrowserSkillWrite, 'fields' | 'bind' | 'show' | 'confirm'> & { showAll?: true },
  fieldNames: readonly string[],
  isImplicit: (name: string) => boolean,
): string[] {
  if (frame.confirm !== 'person' || frame.showAll) return []
  const has = (o: Readonly<Record<string, string>> | undefined, k: string) => o !== undefined && Object.prototype.hasOwnProperty.call(o, k)
  return [...new Set(fieldNames)].filter(k => !has(frame.fields, k) && !has(frame.bind, k) && !has(frame.show, k) && !isImplicit(k)).sort()
}

/**
 * A body field `body` may name: a plain field name, never `_method`. A name that only looks like a login field (`author`,
 * `session_title`) may be listed: `body` holds names, never a value (independent review of #907: they were left unchecked).
 */
export const browserPromiseFieldName = (k: unknown): k is string =>
  typeof k === 'string' && k.length <= BROWSER_SKILL_LIMITS.fieldName && FIELD_NAME_RE.test(k) && k !== '_method'
/** A field `bind` may name: as `body`, and never a login / CSRF / session one (a bound field holds the person's value). */
const bindFieldName = (k: unknown): k is string => browserPromiseFieldName(k) && !isSensitiveFieldName(k)
/** What a label may not hold: control, bidirectional and zero-width characters. */
// eslint-disable-next-line no-control-regex
const LABEL_BAD_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/

/** `body`: 1–32 distinct field names, none of them fixed; absent → undefined; anything else → false. */
function bodyOf(v: unknown, fixed: Readonly<Record<string, string>>): string[] | undefined | false {
  if (v === undefined) return undefined
  if (!Array.isArray(v) || v.length === 0 || v.length > BROWSER_SKILL_LIMITS.body) return false
  if (!v.every(browserPromiseFieldName) || new Set(v).size !== v.length) return false
  if (v.some(k => Object.prototype.hasOwnProperty.call(fixed, k))) return false
  return [...v]
}

/**
 * `bind`: 1–8 `field: label`; a field never fixed, never `_method` or a login / CSRF / session one, and listed in `body`
 * when that is declared; a label one clean line of 1–40 characters in NFC. Absent → undefined; anything else → false.
 */
function bindOf(v: unknown, fixed: Readonly<Record<string, string>>, body: readonly string[] | undefined): Record<string, string> | undefined | false {
  if (v === undefined) return undefined
  if (!isMap(v)) return false
  const keys = Object.keys(v)
  if (keys.length === 0 || keys.length > BROWSER_SKILL_LIMITS.bind) return false
  const out: Record<string, string> = {}
  for (const k of keys) {
    if (!bindFieldName(k) || Object.prototype.hasOwnProperty.call(fixed, k) || (body !== undefined && !body.includes(k))) return false
    const label = v[k]
    if (!isCleanLabel(label, BROWSER_SKILL_LIMITS.bindLabel)) return false
    out[k] = label
  }
  return out
}

/**
 * The path with its `{made:<id>}` segment turned into the place of the target that id names (`{made:2}`), or `bad-made`:
 * more than one such segment, or an id no **earlier** target carries (`earlier`: id → 1-based place).
 */
function placeMade(path: string, earlier: ReadonlyMap<string, number>): string | 'bad-made' {
  let found = 0
  const out = path.split('/').map((seg) => {
    const m = MADE_BY_ID_RE.exec(seg)
    if (!m) return seg
    found++
    const place = earlier.get(m[1])
    return place === undefined ? null : `{made:${place}}`
  })
  if (found === 0) return path
  if (found > 1 || out.some(seg => seg === null)) return 'bad-made'
  return out.join('/')
}

function pathList(v: unknown, allow: { query?: boolean; created?: boolean }, limit: number): string[] | null {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > limit) return null
  if (!v.every(p => isBrowserSkillPath(p, allow))) return null
  if (new Set(v).size !== v.length) return null
  return [...(v as string[])]
}

const MARKER_RE = /^[a-z][a-z0-9_.:-]*$/

/** The parsed value checked strictly; null problem = the declaration. */
export function browserSkillDeclarationFrom(value: unknown): BrowserSkillParse {
  if (!isMap(value)) return { ok: false, problem: 'not-object' }
  if (!onlyKeys(value, TOP_KEYS)) return { ok: false, problem: 'unknown-key' }
  if (value.domain === undefined || value.writes === undefined) return { ok: false, problem: 'missing-key' }
  const domain = value.domain
  if (typeof domain !== 'string' || normalizeBrowserHost(domain) !== domain) return { ok: false, problem: 'bad-domain' }
  if (!Array.isArray(value.writes) || value.writes.length === 0 || value.writes.length > BROWSER_SKILL_LIMITS.writes) {
    return { ok: false, problem: 'bad-writes' }
  }
  const writes: BrowserSkillWrite[] = []
  const seen = new Set<string>()
  /** The ids declared so far → their place (a `{made:<id>}` may name only one of these: never itself or a later one). */
  const ids = new Map<string, number>()
  for (const w of value.writes) {
    const parsed = writeOf(w)
    if (typeof parsed === 'string') return { ok: false, problem: parsed }
    const path = placeMade(parsed.write.path, ids)
    if (path === 'bad-made') return { ok: false, problem: 'bad-made' }
    const write: BrowserSkillWrite = { ...parsed.write, path }
    if (parsed.id !== null) {
      if (ids.has(parsed.id)) return { ok: false, problem: 'bad-write-id' }
      ids.set(parsed.id, writes.length + 1)
    }
    const key = JSON.stringify([write.method, write.path, write.query, Object.entries(write.fields).sort(([a], [b]) => (a < b ? -1 : 1))])
    if (seen.has(key)) return { ok: false, problem: 'duplicate-write' }
    seen.add(key)
    writes.push(Object.freeze(write))
  }
  // A `{made}` target means "only what this run made" only when no other target of the same method fits those addresses
  // too (`/a/{x}/items` beside `/a/{made:1}/items` would take any id): refused (independent review).
  for (const w of writes) {
    if (browserMadeFrom(w.path) === null) continue
    if (writes.some(o => o !== w && o.method === w.method && patternCovers(o.path, w.path))) return { ok: false, problem: 'made-covered' }
  }
  // Whether the person presses before a write is sent is the target's, never the match's: a target they send and one they do
  // not may never address one thing (the safe side: `writesMayMeet`, wider than the same target).
  for (const w of writes) {
    if (w.confirm !== 'person') continue
    if (writes.some(o => o.confirm !== 'person' && writesMayMeet(o, w))) return { ok: false, problem: 'confirm-overlap' }
  }
  const neverRead = pathList(value.never_read, { query: true }, BROWSER_SKILL_LIMITS.neverRead)
  if (!neverRead) return { ok: false, problem: 'bad-never-read' }
  const afterRead = pathList(value.after_read, { created: true }, BROWSER_SKILL_LIMITS.afterRead)
  if (!afterRead) return { ok: false, problem: 'bad-after-read' }
  let accountMarker: { meta: string } | null = null
  if (value.account_marker !== undefined) {
    const m = value.account_marker
    if (!isMap(m) || !onlyKeys(m, ['meta']) || typeof m.meta !== 'string' || m.meta.length > BROWSER_SKILL_LIMITS.marker || !MARKER_RE.test(m.meta)) {
      return { ok: false, problem: 'bad-account-marker' }
    }
    accountMarker = Object.freeze({ meta: m.meta })
  }
  if (value.safe_pattern !== undefined && value.safe_pattern !== 'none') return { ok: false, problem: 'bad-safe-pattern' }
  return {
    ok: true,
    declaration: Object.freeze({
      domain,
      writes: Object.freeze(writes),
      neverRead: Object.freeze(neverRead),
      afterRead: Object.freeze(afterRead),
      accountMarker,
      safePattern: 'none' as const,
    }),
  }
}

/**
 * Whether every address `made` (a `{made:<n>}` pattern) fits could also fit `other`: the same number of segments, and at
 * each one the same text, `{x}` (any segment), or `{n}` / another `{made}` where `made` has a placeholder (an id may be
 * digits). On the safe side: overlap is enough.
 */
function patternCovers(other: string, made: string): boolean {
  const o = other.split('/')
  const m = made.split('/')
  if (o.length !== m.length) return false
  return o.every((seg, i) => {
    if (seg === m[i] || seg === '{x}') return true
    const placeholder = m[i].startsWith('{')
    return placeholder && (seg === '{n}' || browserMadeSegmentPlace(seg) !== null)
  })
}

/** What says where a write goes (`_method` among its fixed fields, when there is one). */
export type BrowserSkillTarget = { method: string; path: string; fields: { readonly _method?: string } }

/**
 * Could two write targets address one thing? The same method the site acts on (`_method` when there is one), and paths of
 * as many segments (A–Z folded, a trailing `/` dropped) that agree wherever both are literal (any placeholder meets
 * anything); the query is not looked at. Wider than
 * `browserFramesMayMeet` on purpose (the safe side, and no import of the match from here).
 */
export function writesMayMeet(a: BrowserSkillTarget, b: BrowserSkillTarget): boolean {
  // The method the site acts on (a POST with `_method: PUT` is a PUT to it).
  if ((a.fields._method ?? a.method) !== (b.fields._method ?? b.method)) return false
  // A–Z folded and a trailing `/` dropped: a site may read `/Requests/submit/` as `/requests/submit`.
  const segs = (p: string) => p.replace(/\/$/, '').replace(/[A-Z]/g, c => c.toLowerCase()).split('/')
  const x = segs(a.path)
  const y = segs(b.path)
  if (x.length !== y.length) return false
  return x.every((seg, i) => seg === y[i] || (seg.startsWith('{') && y[i] !== '') || (y[i].startsWith('{') && seg !== ''))
}

/**
 * Does `after` stop asking the person for a write `before` asked them for? True when a `confirm: person` target of `before`
 * (its method, `_method`, path and query) is not a `confirm: person` target of `after`. Such a change is never approved by
 * an owner's or admin's own edit: someone approves it in 「Skill の承認」 (owner decision 2026-12-22).
 */
export function browserConfirmDropped(before: BrowserSkillDeclaration, after: BrowserSkillDeclaration): boolean {
  const key = (w: BrowserSkillWrite) => JSON.stringify([w.method, w.fields._method ?? null, w.path, w.query])
  const kept = new Set(after.writes.filter(w => w.confirm === 'person').map(key))
  return before.writes.some(w => w.confirm === 'person' && !kept.has(key(w)))
}

/** The file's text → the declaration (size first, then the strict YAML subset, then the strict shape). */
export function parseBrowserSkillDeclaration(text: string): BrowserSkillParse {
  if (utf8Length(text) > BROWSER_SKILL_LIMITS.bytes) return { ok: false, problem: 'too-large' }
  const parsed = parseYamlLite(text)
  if (!parsed.ok) return { ok: false, problem: 'not-yaml' }
  return browserSkillDeclarationFrom(parsed.value)
}

/** Null when the declaration's domain is exactly one the company registered now, else `not-registered`. */
export function browserSkillDomainProblem(declaration: Pick<BrowserSkillDeclaration, 'domain'>, registeredHosts: readonly string[]): 'not-registered' | null {
  return registeredHosts.includes(declaration.domain) ? null : 'not-registered'
}

/**
 * The frames built from a declaration the server read and checked itself — a deep copy, so nothing a caller holds can
 * change what a later permit compares against.
 */
export function browserSkillFrames(declaration: BrowserSkillDeclaration): BrowserSkillFrames {
  return Object.freeze({
    domain: declaration.domain,
    writes: Object.freeze(declaration.writes.map(w => Object.freeze({
      method: w.method, path: w.path, query: w.query, max: w.max, fields: Object.freeze({ ...w.fields }),
      ...(w.body ? { body: Object.freeze([...w.body]) } : {}), ...(w.bind ? { bind: Object.freeze({ ...w.bind }) } : {}),
      ...(w.confirm ? { confirm: w.confirm } : {}), ...(w.show ? { show: Object.freeze({ ...w.show }) } : {}), ...(w.showAll ? { showAll: true as const } : {}),
      ...(w.button !== undefined ? { button: w.button } : {}), ...(w.money ? { money: Object.freeze([...w.money]) } : {}),
      ...(w.files ? { files: Object.freeze({ ...w.files }) } : {}), ...(w.receipt ? { receipt: Object.freeze({ ...w.receipt }) } : {}),
    }))),
    neverRead: Object.freeze([...declaration.neverRead]),
    afterRead: Object.freeze([...declaration.afterRead]),
    accountMarker: declaration.accountMarker ? Object.freeze({ meta: declaration.accountMarker.meta }) : null,
    safePattern: 'none' as const,
  })
}

const METHOD_WORDS: Readonly<Record<BrowserSkillMethod, string>> = Object.freeze({
  POST: '送る（作る・保存する）',
  PUT: '置き換える',
  PATCH: '一部を変える',
  DELETE: '消す',
})

/** What a write does at the site, in plain words: the method the site acts on (a POST with `_method: DELETE` deletes). */
export const browserSkillWriteDoes = (write: Pick<BrowserSkillWrite, 'method' | 'fields'>): string =>
  METHOD_WORDS[(write.fields._method as BrowserSkillMethod | undefined) ?? write.method]

/**
 * One write target in plain words for the admin's 「Skill の承認」 and the member's card (the path and fields are the
 * company's data). A `{made:<n>}` target says that it writes only to what this run made with the n-th target; a target
 * with a query shows it right after the path and says that the address must end exactly so.
 */
export function browserSkillWriteLine(write: BrowserSkillWrite): string {
  const what = browserSkillWriteDoes(write)
  const fixed = Object.entries(write.fields).map(([k, v]) => `${k}=${v}`)
  const made = browserMadeFrom(write.path)
  const only = made === null ? '' : `（この作業の中で、${made}つ目の書き込み先で作ったものにだけ）`
  const shown = write.query === null ? '' : browserSkillQueryWords(write.query)
  const query = write.query === null ? ''
    : browserSkillQueryHasPlaceholder(write.query) ? `?${shown}（アドレスの ? のあとが「${shown}」の形のときだけ。（何かの…）のところの値は決まっていません）`
      : `?${write.query}（アドレスの ? のあとが「${write.query}」とまったく同じときだけ）`
  const bound = Object.entries(write.bind ?? {}).map(([k, label]) => `${k}＝「${label}」`)
  const showing = Object.entries(write.show ?? {}).map(([k, label]) => `${k}＝「${label}」`)
  const attaching = Object.entries(write.files ?? {}).map(([k, label]) => `${k}＝「${label}」`)
  const person = write.confirm === 'person'
    ? `（送る前に、ACB で人が中身を見て［${write.button ?? BROWSER_CONFIRM_BUTTON_DEFAULT}］を押す形です${write.showAll ? '。送る欄は、書いていないものも全部カードに出します' : ''}${write.money ? `。金額として見せる項目：${write.money.join('、')}` : ''}）` : ''
  return `${write.path}${query} に${what}：${write.max}回まで${only}${person}${fixed.length > 0 ? `（決まった項目：${fixed.join('、')}）` : ''}`
    + `${bound.length > 0 ? `（約束した値を入れる項目：${bound.join('、')}）` : ''}${showing.length > 0 ? `（送る前に見せる項目：${showing.join('、')}）` : ''}`
    + `${write.body ? `（ほかに送ってよい項目：${write.body.join('、')}）` : ''}`
    + `${attaching.length > 0 ? `（添付するファイルの欄：${attaching.join('、')}。会社のフォルダのファイルを1つずつ、人がカードで見てから送ります）` : ''}`
    + `${write.receipt ? `（サイトが答える「${write.receipt.label}」（${write.receipt.number} の形）だけを、AI と記録に渡します）` : ''}`
}
