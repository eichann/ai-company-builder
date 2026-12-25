/**
 * A draft of a company Skill's `browser.yaml`, made from a person's own recordings (agent-browser.md "A Skill's draft from a
 * recording"). Pure (shared-core.md); **knows no site** — every word it writes comes from the recordings, which hold no
 * value (browser-recording.ts).
 *
 * Two rules, one copy for the server and the app:
 *
 * - `browserSkillDraftFrom(recordings)`: the write targets the person really sent, as a declaration the core's parser reads.
 *   Only writes the site took (2xx: a redirect may be an expired session sent to the login page) count; a write with the
 *   method DELETE (or `_method=DELETE`), one whose address begins with a placeholder (it could be any path), one holding a
 *   `{x}` that does not become `{made}` (it would fit any segment: a word the recording masked or the person hid), one whose
 *   method override the declaration cannot say are left out, each with a fixed reason. `max` is the most a write was sent in
 *   one recording (what one run did), never the sum over recordings. **A query is named only when the recording says it was
 *   sent exactly as kept** (format 2's
 *   `bareQuery`: names only, plain words, once — `?return`); a query sent with values (`bareQuery` false) is named with a
 *   value placeholder per name (`?return={x}`, marked `query-value-open`: the kept form drops values, so a fixed value would
 *   be a guess — incident 2026-11-27), and one a format-1 recording cannot vouch for leaves its write out (`query-values`).
 *   `bareQuery` is the app's word, as the whole recording is (made by the app's window from the person's own actions; an AI cannot make or send one): a draft stays its author's until an
 *   owner / admin approves it. `{made:<id>}` is put where a path's one placeholder most likely
 *   holds what one earlier create of the same recording made (its answer carried `id` / `data.id`, the ids the app
 *   reports): it then fits only an id the site handed this run, never any number — whether that endpoint really mints its
 *   ids is the reviewer's check at 「Skill の承認」, as for every `{made}`. Each write carries marks for the person and the
 *   reviewer: it changes something that already exists (`updates-existing`), its body names an id field not taken from an
 *   earlier answer (`id-in-body`: fixing its value for a create keeps it from changing an existing one), its address says
 *   delete / remove in a word (`may-delete`: only the method DELETE is left out; a POST can delete too), no `body` could be
 *   drafted, its own note says why (`body`: `none` no field sent, `unread` a body not read or a masked name, `many` more
 *   fields than a body holds — a run of the draft asks the person each field, and cannot send more than a body holds). The same recordings
 *   always give the same text, and that text always parses.
 * - **A write the app stopped before it left** (format 3's `held`: the person pressed, the site never saw it) is a target
 *   too, and always one the person sends (`confirm: person`, `show: all`: every field it will carry on the card, also one
 *   the example did not send): so is every other target that may
 *   address the same thing (`writesMayMeet`), or what was stopped could go out through its neighbour unasked. One the
 *   card could show nothing of (no field, and nothing sent before it), whose body was never read, or whose file fields cannot be declared, is not in
 *   the draft (`heldOut`), and neither is such a neighbour. Pressed again and again in one recording it counts once. Nothing is guessed about its answer (no `receipt`,
 *   no `{made}` from it): its note says `held` — taken by the site or not, nobody has seen.
 * - `browserSkillDraftCoveredProblem(draft, base)`: a change of a draft's declaration is taken only when it is no wider
 *   than what was made from the recordings (`base`): each write fits one base write — the same method and method override,
 *   the same query or one whose open values (`{n}` / `{x}`) are written out as values the base's query takes (all of them:
 *   a run of a draft refuses a query value still open, so the person's value is written into the draft and shown), a path the same or narrower at every segment, a `{made}` still made by a write within the base's own maker
 *   (or, for a base `{n}` / `{x}`, within a plain create of the base), every fixed field of the base kept —, the uses of the draft
 *   writes a base write covers together at most its recorded count (one target split into many literal ones keeps one
 *   budget), its recorded `body` kept (fewer fields only), its `confirm: person` kept, never a
 *   delete, never a path beginning with a placeholder, the same domain. Reads (`never_read`, `after_read`) and the account
 *   marker may be added: they only narrow.
 */
import { browserRecordingProblem, isSensitiveFieldName, type BrowserRecordedSend, type BrowserRecordingContent } from './browser-recording'
import { browserMadeSegmentPlace, browserPromiseFieldName, browserSkillQueryFits, browserSkillQueryHasPlaceholder, browserSkillQueryProblem, BROWSER_SKILL_LIMITS, isBrowserSkillPath, parseBrowserSkillDeclaration, writesMayMeet, type BrowserSkillDeclaration, type BrowserSkillTarget, type BrowserSkillWrite } from './browser-skill'
import { browserPromiseImplicitField } from './browser-run-promise'

export const BROWSER_SKILL_DRAFT_LIMITS = Object.freeze({
  /** Recordings one draft is made from (the person's own, of one domain). */
  recordings: 5,
})

/** Why a recorded write is not in the draft: fixed words. */
export type BrowserSkillDraftLeftOut = 'no-answer' | 'not-taken' | 'deletes' | 'wide-path' | 'bad-path' | 'query' | 'query-values' | 'override' | 'any-segment'
/** What the person and the reviewer are told about a write of the draft: fixed words. */
export type BrowserSkillDraftMark = 'updates-existing' | 'id-in-body' | 'may-delete' | 'query-value-open'
/**
 * Why no `body` could be drafted for a write: no field sent, a body not read (or a masked name), more fields than a body
 * holds. Kept apart from the marks: a released app prints every mark by its words and has none for these.
 */
export type BrowserSkillDraftBodyNote = 'none' | 'unread' | 'many'
/**
 * A write the person would have to send from the card (stopped before it left, or going where a stopped one may go) that no
 * card can show whole: not in the draft. Its own list, not `leftOut`: a released app prints every reason there by its words.
 */
export interface BrowserSkillDraftHeldOut { recording: number; step: number; reason: BrowserSkillDraftBodyNote }
/** Why no draft is made. */
export type BrowserSkillDraftRefusal = 'not-a-recording' | 'domains' | 'too-many-recordings' | 'no-writes' | 'too-many-writes'

export interface BrowserSkillDraftWriteNote {
  /** The write's place in the declaration (1-based, as `{made:<n>}` counts). */
  write: number
  marks: readonly BrowserSkillDraftMark[]
  /** Why no `body` was drafted; absent when one was. */
  body?: BrowserSkillDraftBodyNote
  /** The app stopped a send of it before it left: whether the site takes it, and the page after it, nobody has seen. */
  held?: true
  /** The body fields `id-in-body` names (the recording's kept names). */
  idFields: readonly string[]
  /** Where it was seen: the recording (0-based) and the step id. */
  seen: ReadonlyArray<{ recording: number; step: number }>
}

export interface BrowserSkillDraft {
  /** The declaration's text (`browser.yaml`), in one fixed spelling. */
  text: string
  declaration: BrowserSkillDeclaration
  writes: readonly BrowserSkillDraftWriteNote[]
  leftOut: ReadonlyArray<{ recording: number; step: number; reason: BrowserSkillDraftLeftOut }>
  heldOut: readonly BrowserSkillDraftHeldOut[]
}

/** `heldOut` of a refusal: what the recordings held but no card could show (else the refusal alone would not say why). */
export type BrowserSkillDraftResult = { ok: true; draft: BrowserSkillDraft } | { ok: false; refusal: BrowserSkillDraftRefusal; heldOut?: readonly BrowserSkillDraftHeldOut[] }

export const BROWSER_SKILL_DRAFT_WORDS = Object.freeze({
  marks: Object.freeze({
    'updates-existing': 'すでにあるものを変える書き込みです。',
    'id-in-body': '送る中身に番号らしい欄があります。新しく作るときの値を決めておくと、すでにあるものを変えられなくなります。',
    'may-delete': 'アドレスに「消す」にあたる言葉があります。消す書き込みかもしれません。',
    'query-value-open': 'アドレスの ? のあとの値は記録に残していないので、（何かの値）としています。どんな値でも合います。決まった値なら、その値に直してください。',
  } satisfies Record<BrowserSkillDraftMark, string>),
  body: Object.freeze({
    none: '記録では送る欄がありませんでした。送る欄があれば、送る前に1つずつ聞きます。',
    unread: '送る欄の名前を記録から読み取れませんでした。送る前に1つずつ聞きます。',
    many: '送る欄が多すぎて、AI には送れないことがあります。送れなかったときは、ご本人がサイトで行ってください。',
  } satisfies Record<BrowserSkillDraftBodyNote, string>),
  held: 'やって見せたときに、送る前に止めた送信があります。そのときは、サイトが受け付けるかを確かめておらず、送った後の画面も見ていません。',
  heldOut: Object.freeze({
    none: '送る前に止めた書き込みに送る欄が無く、その前に送った中身も記録に無かったので、ご本人がカードで確かめられる物がありません。下書きには入れていません。',
    unread: '送る前に止めた書き込み（同じところへの書き込みも）は、送る中身を記録から読み取れなかったか、ファイルを送る欄の名前を決まりの形で書けないので、下書きには入れていません。',
    many: '送る前に止めた書き込み（同じところへの書き込みも）の、ファイルを送る欄が多すぎるので、下書きには入れていません。',
  } satisfies Record<BrowserSkillDraftBodyNote, string>),
  leftOut: Object.freeze({
    'no-answer': 'サイトから答えがなかった書き込みは入れていません。',
    'not-taken': 'サイトが受け付けなかった書き込みは入れていません。',
    deletes: '消す書き込みは、下書きには入れていません。',
    'wide-path': 'どこにでも書ける形のアドレスは入れていません。',
    'bad-path': '決まりで書けない形のアドレスは入れていません。',
    query: 'アドレスの ? のあとが決まりで書けない形の書き込みは入れていません。',
    'query-values': 'アドレスの ? のあとをどう送ったか記録から分からない（前の形の記録の）書き込みは入れていません。',
    override: '決まりで書けない方法の書き込みは入れていません。',
    'any-segment': 'アドレスに、どんな言葉にも合ってしまう段（記録で伏せた言葉など）がある書き込みは入れていません。',
  } satisfies Record<BrowserSkillDraftLeftOut, string>),
  refusals: Object.freeze({
    'not-a-recording': '記録の形が決まりに合っていません。',
    domains: '同じサイトの記録だけから下書きを作れます。',
    'too-many-recordings': `下書きは記録${BROWSER_SKILL_DRAFT_LIMITS.recordings}つまでから作れます。`,
    'no-writes': '記録に、下書きにできる書き込みがありません。',
    'too-many-writes': `書き込み先が多すぎます（${BROWSER_SKILL_LIMITS.writes}まで）。`,
  } satisfies Record<BrowserSkillDraftRefusal, string>),
})


/** What a draft's `SKILL.md` says while one of its writes was only ever stopped (`browserSkillDraftStepsWithHeld`). */
const HELD_STEPS = '送信のうち、やって見せたときに送る前に止めたものは、サイトが受け付けるかをまだ確かめていません。送った後の画面も見ていません。送った後は、画面に出たことをそのまま伝え、受け付けられたと決めつけないでください。'
/**
 * The steps with that said, once, at their end (as they are when it is already there, or when nothing is written yet). Put
 * in by the app, not asked of the AI that writes the steps: whoever reads them later must not take the send for tried.
 */
export const browserSkillDraftStepsWithHeld = (steps: string): string =>
  steps.trim() === '' || steps.includes(HELD_STEPS) ? steps : `${steps.trimEnd()}\n\n## まだ確かめていないこと\n\n${HELD_STEPS}\n`

const isPlaceholder = (seg: string) => seg.startsWith('{')
const ANSWER_ID_KEYS = ['id', 'data.id']

interface DraftTarget {
  method: BrowserSkillWrite['method']
  override: 'PUT' | 'PATCH' | null
  path: string
  query: string | null
  seen: Array<{ recording: number; step: number }>
  /** How often it was sent in each recording (its `max` is the most in one: what one run of the work did). */
  perRecording: Map<number, number>
  idFields: Set<string>
  /** The first time it was seen, in the order of the recordings and their steps. */
  first: number
  /** Its first create's answer named an id (`id` / `data.id`). */
  answersId: boolean
  recording: number
  /**
   * The body fields every recorded send of it carried (agent-browser.md "The run's promise": the draft's `body`), or null when
   * a send's body could not be read or a name cannot be written as a promise field (a masked name, `{n}` in it): then no
   * `body` is drafted and no field is "outside the promise" for it.
   */
  bodyNames: Set<string> | null
  /** The names a file was sent under, as recorded (one that cannot be declared too). */
  fileNames: Set<string>
  /** The recordings a send of it was stopped in before it left (once each, however often the person pressed). */
  heldIn: Set<number>
  /** Some recording read what it carried (`fields` not null). */
  read: boolean
  /** The writes the site took right before a send of it, that carried something the card can tell again. */
  before: Set<DraftTarget>
}

/** A recorded send as a write target, or why it is left out. */
function targetOf(s: BrowserRecordedSend): { method: DraftTarget['method']; override: DraftTarget['override']; path: string; query: string | null } | BrowserSkillDraftLeftOut {
  if (s.held !== true) {
    if (s.status === null) return 'no-answer'
    // Only a 2xx: a redirect may be the site sending an expired session to its login page, having done nothing (review).
    if (s.status < 200 || s.status > 299) return 'not-taken'
  }
  if (s.method === 'DELETE' || s.override === 'DELETE') return 'deletes'
  if (s.method !== 'POST' && s.method !== 'PUT' && s.method !== 'PATCH') return 'override'
  if (s.override !== null && (s.method !== 'POST' || (s.override !== 'PUT' && s.override !== 'PATCH'))) return 'override'
  const at = s.address.indexOf('?')
  const path = at === -1 ? s.address : s.address.slice(0, at)
  const first = path.split('/')[1] ?? ''
  if (first === '' || isPlaceholder(first)) return 'wide-path'
  if (!isBrowserSkillPath(path)) return 'bad-path'
  let query: string | null = null
  if (at !== -1) {
    // A format-1 recording cannot say how the query was sent: left out. Format 2 says it (`bareQuery`): sent exactly as kept
    // (names only) → as it is; with values (`false`) → each name with a value placeholder, `key={x}`: the recording keeps no
    // value, so none is guessed (incident 2026-11-27: `?return=<a value>`).
    if (s.bareQuery !== true && s.bareQuery !== false) return 'query-values'
    const kept = s.address.slice(at + 1)
    // A masked name (`{x}`, `{k}`) is never a name the grammar takes: left out as `query` below.
    query = s.bareQuery ? kept : kept.split('&').map(k => `${k}={x}`).join('&')
    if (browserSkillQueryProblem(query)) return 'query'
  }
  return { method: s.method, override: s.override as DraftTarget['override'], path, query }
}

/** A path segment or query name that says delete / remove (`bulk-delete`, `remove_item`): a POST may delete too. */
const DELETE_WORD_RE = /(^|[-_])(delete|remove|destroy|trash|erase|purge|discard)([-_]|$)/i
const saysDelete = (path: string, query: string | null) =>
  [...path.split('/'), ...(query === null ? [] : query.split(/[&=]/))].some(w => DELETE_WORD_RE.test(w))

/** The draft's `body` of a target: the names its sends carried, or null when none can be declared (none, unread, masked, too many). */
const bodyOf = (g: DraftTarget): string[] | null =>
  g.bodyNames && g.bodyNames.size > 0 && g.bodyNames.size <= BROWSER_SKILL_LIMITS.body ? [...g.bodyNames].sort() : null

/** Why `bodyOf` gives none. */
const bodyNoteOf = (g: DraftTarget): BrowserSkillDraftBodyNote => (g.bodyNames === null ? 'unread' : g.bodyNames.size === 0 ? 'none' : 'many')

/**
 * What a target the person sends declares beside `show: all`: the fields a file goes in (nothing but a declared one may
 * carry a file), each under its own name. Else why the draft cannot hold it.
 */
function personFilesOf(g: DraftTarget): string[] | BrowserSkillDraftBodyNote {
  const files = [...g.fileNames].sort()
  if (!g.read || !files.every(n => browserPromiseFieldName(n) && !isSensitiveFieldName(n))) return 'unread'
  return files.length > BROWSER_SKILL_LIMITS.files ? 'many' : files
}
/** Recorded without a field, at an address that names no record: its card has only what was sent before it to show. */
const saysNothing = (g: DraftTarget) => g.bodyNames !== null && g.bodyNames.size === 0 && g.fileNames.size === 0 && !g.path.split('/').some(isPlaceholder)

const whereOf = (t: { method: string; override: string | null; path: string }): BrowserSkillTarget =>
  ({ method: t.method, path: t.path, fields: t.override === null ? {} : { _method: t.override } })

/**
 * Where the writes a recording says the app stopped would have gone, whether a draft could hold them or not. The one reading
 * of "stopped" for the draft made from it and for a one-off plan of its author's: such a place is the person's to send.
 * A POST whose body was never read may have carried a `_method` nobody saw: it counts for each of them too.
 */
export const browserStoppedTargets = (r: BrowserRecordingContent): BrowserSkillTarget[] =>
  r.steps.flatMap((s) => {
    if (s.kind !== 'send' || s.held !== true) return []
    const overrides = s.method === 'POST' && s.fields === null && s.override === null ? [null, 'PUT', 'PATCH', 'DELETE'] : [s.override]
    return overrides.map(override => whereOf({ method: s.method, override, path: s.address.split('?')[0] }))
  })

/** The targets the person sends: any that may address what a stopped write does, or what another of these does. */
function personTargets(list: readonly DraftTarget[], stopped: readonly BrowserSkillTarget[]): Set<DraftTarget> {
  const person = new Set<DraftTarget>()
  const asked = [...stopped]
  for (let i = 0; i < asked.length; i++) {
    for (const g of list) {
      if (person.has(g) || !writesMayMeet(asked[i], whereOf(g))) continue
      person.add(g)
      asked.push(whereOf(g))
    }
  }
  return person
}

/** A body field's last word ends with `id` (`aid`, `group_id`, `items[{n}][id]`): it may name an existing thing. */
const namesAnId = (name: string) => /id$/i.test(name.split(/[.[\]]+/).filter(Boolean).pop() ?? '')

/** The declaration's one spelling: flow mappings, every string double-quoted (the words hold no `"` or `\`). */
function declarationText(domain: string, writes: ReadonlyArray<{ id: string | null; method: string; path: string; query: string | null; max: number; override: string | null; body: readonly string[] | null; personFiles: readonly string[] | null }>): string {
  const lines = [`domain: ${domain}`, 'writes:']
  for (const w of writes) {
    const parts = [
      ...(w.id ? [`id: ${w.id}`] : []),
      `method: ${w.method}`,
      `path: "${w.path}"`,
      ...(w.query !== null ? [`query: "${w.query}"`] : []),
      `max: ${w.max}`,
      ...(w.override ? [`fields: { _method: ${w.override} }`] : []),
      ...(w.body && w.body.length > 0 ? [`body: [${w.body.map(n => `"${n}"`).join(', ')}]`] : []),
      ...(w.personFiles ? ['confirm: person', 'show: all', ...(w.personFiles.length > 0 ? [`files: { ${w.personFiles.map(n => `"${n}": "${n.slice(-BROWSER_SKILL_LIMITS.showLabel)}"`).join(', ')} }`] : [])] : []),
    ]
    lines.push(`  - { ${parts.join(', ')} }`)
  }
  lines.push('safe_pattern: none', '')
  return lines.join('\n')
}

/**
 * The draft of `browser.yaml` made from a person's own recordings (1–5, one domain, in the order they were made), or why
 * none is made. Each recording must be one the server's rule accepts (`browserRecordingProblem`).
 */
export function browserSkillDraftFrom(recordings: readonly BrowserRecordingContent[]): BrowserSkillDraftResult {
  if (!Array.isArray(recordings) || recordings.length === 0) return { ok: false, refusal: 'not-a-recording' }
  if (recordings.length > BROWSER_SKILL_DRAFT_LIMITS.recordings) return { ok: false, refusal: 'too-many-recordings' }
  const domain = recordings[0]?.domain
  for (const r of recordings) {
    if (typeof r !== 'object' || r === null || typeof r.domain !== 'string' || browserRecordingProblem(r, r.domain) !== null) return { ok: false, refusal: 'not-a-recording' }
    if (r.domain !== domain) return { ok: false, refusal: 'domains' }
  }

  const groups = new Map<string, DraftTarget>()
  const leftOut: Array<{ recording: number; step: number; reason: BrowserSkillDraftLeftOut }> = []
  let order = 0
  recordings.forEach((r, recording) => {
    /** The last write that left (a stopped one never did), when the site took it and it said something. */
    let sentBefore: DraftTarget | null = null
    for (const s of r.steps) {
      if (s.kind !== 'send' || s.method === 'GET' || s.method === 'HEAD' || s.method === 'OPTIONS') continue
      order++
      const t = targetOf(s)
      if (typeof t === 'string') {
        leftOut.push({ recording, step: s.id, reason: t })
        if (s.held !== true) sentBefore = null
        continue
      }
      const key = JSON.stringify([t.method, t.override, t.path, t.query])
      let g = groups.get(key)
      if (!g) {
        g = { ...t, seen: [], perRecording: new Map(), idFields: new Set(), first: order, answersId: false, recording, bodyNames: new Set(), fileNames: new Set(), heldIn: new Set(), read: false, before: new Set() }
        groups.set(key, g)
        g.answersId = t.method === 'POST' && t.override === null && (s.answerKeys ?? []).some((k: string) => ANSWER_ID_KEYS.includes(k))
      }
      g.seen.push({ recording, step: s.id })
      // A stopped write is pressed again and again (nothing happened on the page): once in a recording, however often.
      if (s.held !== true || !g.heldIn.has(recording)) g.perRecording.set(recording, (g.perRecording.get(recording) ?? 0) + 1)
      if (s.fields !== null) g.read = true
      if (sentBefore) g.before.add(sentBefore)
      if (s.held === true) g.heldIn.add(recording)
      else sentBefore = s.fields?.some((f: { name: string }) => !browserPromiseImplicitField(f.name)) ? g : null
      for (const f of s.fields ?? []) if (f.value === 'file') g.fileNames.add(f.name)
      for (const f of s.fields ?? []) if (f.from === null && f.value !== 'empty' && namesAnId(f.name)) g.idFields.add(f.name)
      // The draft's `body`: every name the sends carried (never `_method` or a login / CSRF / session one); one the promise
      // cannot name, or a body not read, leaves it undeclared.
      if (g.bodyNames !== null) {
        if (s.fields === null) g.bodyNames = null
        else for (const f of s.fields) {
          if (browserPromiseImplicitField(f.name)) continue
          if (!browserPromiseFieldName(f.name)) { g.bodyNames = null; break }
          g.bodyNames.add(f.name)
        }
      }
    }
  })

  const all = [...groups.values()].sort((a, b) => a.first - b.first)
  /** The targets the person sends, each with its file fields. */
  const person = new Map<DraftTarget, readonly string[]>()
  const heldOut: BrowserSkillDraftHeldOut[] = []
  const list: DraftTarget[] = []
  const asked = personTargets(all, recordings.flatMap(browserStoppedTargets))
  const filesOf = new Map(all.filter(g => asked.has(g)).map(g => [g, personFilesOf(g)] as const))
  for (const g of all) {
    // What was sent before it counts only while the draft holds that write too: a run makes it, and the card tells it again.
    const told = !saysNothing(g) || [...g.before].some(b => typeof filesOf.get(b) !== 'string')
    const form = !asked.has(g) ? null : told ? filesOf.get(g) ?? null : 'none'
    if (typeof form === 'string') {
      for (const at of g.seen) heldOut.push({ ...at, reason: form })
      continue
    }
    if (form) person.set(g, form)
    list.push(g)
  }
  heldOut.sort((a, b) => a.recording - b.recording || a.step - b.step)
  const noWrites: BrowserSkillDraftResult = { ok: false, refusal: 'no-writes', ...(heldOut.length > 0 ? { heldOut } : {}) }

  // `{made}`: a path with exactly one placeholder, and exactly one earlier create of the same recording whose answer named an
  // id — counted over every write recorded, so one left out of the draft never makes another look like the only one.
  const madeBy = new Map<DraftTarget, DraftTarget>()
  for (const g of list) {
    const segs = g.path.split('/')
    if (segs.filter(isPlaceholder).length !== 1) continue
    const makers = all.filter(m => m !== g && m.first < g.first && m.recording === g.recording && m.answersId && !m.path.split('/').some(isPlaceholder))
    if (makers.length === 1 && list.includes(makers[0])) madeBy.set(g, makers[0])
  }

  /**
   * The targets kept with these links: a `{x}` left as it is would fit any segment (a word the recording masked — `v2`,
   * `save.php`, camelCase — or one the person hid), so its write is left out unless the `{x}` became `{made}` (review).
   */
  const keptWith = (links: ReadonlyMap<DraftTarget, DraftTarget>) => list.filter(g => links.has(g) || !g.path.split('/').includes('{x}'))
  const build = (links: ReadonlyMap<DraftTarget, DraftTarget>, kept: readonly DraftTarget[]) => {
    const ids = new Map<DraftTarget, string>()
    for (const maker of links.values()) if (!ids.has(maker)) ids.set(maker, `w${kept.indexOf(maker) + 1}`)
    return declarationText(domain, kept.map(g => {
      const maker = links.get(g)
      const path = maker ? g.path.split('/').map(seg => (isPlaceholder(seg) ? `{made:${ids.get(maker)}}` : seg)).join('/') : g.path
      // What one run of the work did: the most it was sent in one recording, never the sum over recordings (review).
      const max = Math.min(Math.max(...g.perRecording.values()), BROWSER_SKILL_LIMITS.max)
      const personFiles = person.get(g) ?? null
      return { id: ids.get(g) ?? null, method: g.method, path, query: g.query, max, override: g.override, body: personFiles ? null : bodyOf(g), personFiles }
    }))
  }

  let links: ReadonlyMap<DraftTarget, DraftTarget> = madeBy
  let kept = keptWith(links)
  if (kept.length === 0) return noWrites
  if (kept.length > BROWSER_SKILL_LIMITS.writes) return { ok: false, refusal: 'too-many-writes' }
  let text = build(links, kept)
  let parsed = parseBrowserSkillDeclaration(text)
  // A broader target of the same method beside a `{made}` one (`made-covered`): keep the placeholders instead.
  if (!parsed.ok && links.size > 0) {
    links = new Map()
    kept = keptWith(links)
    if (kept.length === 0) return noWrites
    text = build(links, kept)
    parsed = parseBrowserSkillDeclaration(text)
  }
  // The one spelling never fails to parse (every piece was checked above); if it ever does, no draft rather than a guess.
  if (!parsed.ok) return noWrites
  for (const g of list) if (!kept.includes(g)) for (const s of g.seen) leftOut.push({ ...s, reason: 'any-segment' })
  leftOut.sort((a, b) => a.recording - b.recording || a.step - b.step)

  const writes = kept.map((g, i): BrowserSkillDraftWriteNote => {
    const linked = links.has(g)
    // A query name saying id with a value left open (`?item_id={x}`) may point at any existing thing (independent review).
    const openIdInQuery = g.query !== null && g.query.split('&').some(p => p.endsWith('={x}') && namesAnId(p.slice(0, p.indexOf('='))))
    const changesExisting = openIdInQuery || (!linked && (g.method !== 'POST' || g.override !== null || g.path.split('/').some(isPlaceholder)))
    const creates = g.method === 'POST' && g.override === null
    const idFields = creates ? [...g.idFields].sort() : []
    const marks: BrowserSkillDraftMark[] = []
    if (changesExisting) marks.push('updates-existing')
    if (idFields.length > 0) marks.push('id-in-body')
    if (saysDelete(g.path, g.query)) marks.push('may-delete')
    if (g.query !== null && browserSkillQueryHasPlaceholder(g.query)) marks.push('query-value-open')
    // No `body` drafted: a run asks the person each field. Why, in the person's words: no field sent, a body not read or a
    // masked name, or more fields than a body holds.
    const body: BrowserSkillDraftBodyNote | null = person.has(g) || bodyOf(g) !== null ? null : bodyNoteOf(g)
    return { write: i + 1, marks, ...(body ? { body } : {}), ...(g.heldIn.size > 0 ? { held: true as const } : {}), idFields, seen: g.seen }
  })
  return { ok: true, draft: { text, declaration: parsed.declaration, writes, leftOut, heldOut } }
}

// ── A change of a draft: never wider than what the recordings gave ─────────────

export type BrowserSkillDraftChangeProblem = 'domain' | 'deletes' | 'wide-path' | 'not-covered' | 'too-many-uses' | 'body' | 'confirm'

/** Both declarations, so a `{made:<n>}` segment can be followed to the write that makes it. */
interface Within { draft: BrowserSkillDeclaration; base: BrowserSkillDeclaration }

/** A write that only creates: a POST without `_method` whose path names no existing thing (no placeholder). */
const plainCreate = (w: BrowserSkillWrite) => w.method === 'POST' && w.fields._method === undefined && !w.path.split('/').some(isPlaceholder)

/**
 * One segment of a draft's path within the base's segment at the same place. A draft `{made:<k>}` is "what this run made
 * with the draft's k-th write", so its maker must be within the base's own maker for that segment (a base `{made:<m>}`), or
 * within a plain create of the base (a base `{n}` / `{x}`) — never a write the draft merely named a maker (independent
 * review: a maker whose path holds `{n}` would update an existing thing and hand its id on).
 */
function segmentWithin(ctx: Within, draft: string, base: string): boolean {
  const madeDraft = browserMadeSegmentPlace(draft)
  const madeBase = browserMadeSegmentPlace(base)
  if (madeDraft !== null) {
    const maker = ctx.draft.writes[madeDraft - 1]
    if (!maker) return false
    if (madeBase !== null) {
      const baseMaker = ctx.base.writes[madeBase - 1]
      return !!baseMaker && writeWithin(ctx, maker, baseMaker)
    }
    if (base !== '{n}' && base !== '{x}') return false
    return ctx.base.writes.some(b => plainCreate(b) && writeWithin(ctx, maker, b))
  }
  // A draft `{made}` was decided above; a base `{made}` never equals anything else.
  if (draft === base) return true
  if (base === '{x}') return draft !== '' && draft !== '{created}'
  if (base === '{n}') return /^[0-9]+$/.test(draft)
  return false
}

/** A draft's query within the base's: the same, or every open value written out as a value the base's query takes. */
const queryWithin = (draft: string | null, base: string | null): boolean =>
  draft === base || (draft !== null && base !== null && !browserSkillQueryHasPlaceholder(draft) && browserSkillQueryFits(base, draft))

function writeWithin(ctx: Within, draft: BrowserSkillWrite, base: BrowserSkillWrite): boolean {
  if (draft.method !== base.method || !queryWithin(draft.query, base.query)) return false
  if (draft.fields._method !== base.fields._method) return false
  if (!Object.entries(base.fields).every(([k, v]) => draft.fields[k] === v)) return false
  const d = draft.path.split('/')
  const b = base.path.split('/')
  // A maker always stands before what it makes (the parser's rule), so following makers ends.
  return d.length === b.length && d.every((seg, i) => segmentWithin(ctx, seg, b[i]))
}

/**
 * Every body name the draft write may send is one the recording carried (`recorded`, the base's `body` and `files`): its own `body`
 * (required), its fixed `fields` (but `_method`, kept equal to the base's), its `bind` and its `files` — a name added
 * anywhere would send a field the person never sent (review of #1652).
 */
function namesWithinBody(w: BrowserSkillWrite, recorded: readonly string[]): boolean {
  const names = [...(w.body ?? []), ...Object.keys(w.fields).filter(k => k !== '_method'), ...Object.keys(w.bind ?? {}), ...Object.keys(w.files ?? {})]
  return w.body !== undefined && names.every(n => recorded.includes(n))
}

/**
 * The marks each write of `draft` carries (for the person's card): those of every base write that covers it (`notes`: the
 * base's own marks, by its 1-based write number), and `may-delete` when its own path or query says delete. A write no base
 * write covers has only that one (it could not be saved).
 */
export function browserSkillDraftWriteMarks(draft: BrowserSkillDeclaration, base: BrowserSkillDeclaration, notes: ReadonlyArray<{ write: number; marks: readonly BrowserSkillDraftMark[] }>): BrowserSkillDraftMark[][] {
  return draft.writes.map((w) => {
    const marks = new Set<BrowserSkillDraftMark>()
    base.writes.forEach((b, j) => {
      if (!writeWithin({ draft, base }, w, b)) return
      for (const m of notes.find(n => n.write === j + 1)?.marks ?? []) marks.add(m)
    })
    // The draft's own words too: a placeholder written out as `bulk-delete`, a query value `action=remove` (review of #1652).
    if (saysDelete(w.path, w.query)) marks.add('may-delete')
    return [...marks]
  })
}

/** Per write of `draft`: whether a send of it was shown stopped before it left (the notes of the base writes that cover it). */
export function browserSkillDraftWriteHeld(draft: BrowserSkillDeclaration, base: BrowserSkillDeclaration, notes: ReadonlyArray<{ write: number; held?: true }>): boolean[] {
  return draft.writes.map(w => base.writes.some((b, j) => notes.find(n => n.write === j + 1)?.held === true && writeWithin({ draft, base }, w, b)))
}

/**
 * Per write of `draft`: why the recordings gave no `body` for it (the notes of the base writes that cover it), when none
 * of them has one (`browserSkillDraftFieldsUnknown`); else empty.
 */
export function browserSkillDraftWriteBodyNotes(draft: BrowserSkillDeclaration, base: BrowserSkillDeclaration, notes: ReadonlyArray<{ write: number; body?: BrowserSkillDraftBodyNote }>): BrowserSkillDraftBodyNote[][] {
  const unknown = browserSkillDraftFieldsUnknown(draft, base)
  return draft.writes.map((w, i) => {
    if (!unknown[i]) return []
    const out = new Set<BrowserSkillDraftBodyNote>()
    base.writes.forEach((b, j) => {
      const note = notes.find(n => n.write === j + 1)?.body
      if (note && writeWithin({ draft, base }, w, b)) out.add(note)
    })
    return [...out]
  })
}

/**
 * Does `after` stop asking the person for a write `before` asked them for (review of #1652)? True when a write of `after`
 * that lies within a `confirm: person` write of `before` — or one that write lies within (made wider again) — is not
 * `confirm: person`. On a save (`base`: the unchanged declaration made from the recordings), also judged per base write:
 * where `before` had a `confirm: person` write inside a base write, `after` still has one inside it and none without it.
 * So narrowing it (a value written into `?x={x}`, a field fixed) is fine, but neither dropping it nor adding a neighbour
 * without it — not in one save, nor in two (narrow `/items/{n}` to `/items/5`, then add `/items/6`: the base write
 * `/items/{n}` still holds both). A remake (`base` null: the recordings change, and give `confirm: person` only where a write was stopped) may drop
 * a write no recording names any more, never keep one without it. The drafts' own rule: a company Skill's edit keeps
 * `browserConfirmDropped`.
 */
export function browserSkillDraftConfirmDropped(before: BrowserSkillDeclaration, after: BrowserSkillDeclaration, base: BrowserSkillDeclaration | null): boolean {
  const asked = before.writes.filter(b => b.confirm === 'person')
  if (after.writes.some(w => w.confirm !== 'person' && asked.some(b =>
    writeWithin({ draft: after, base: before }, w, b) || writeWithin({ draft: before, base: after }, b, w)))) return true
  if (base === null) return false
  return base.writes.some(bw => {
    if (!asked.some(b => writeWithin({ draft: before, base }, b, bw))) return false
    const inside = after.writes.filter(w => writeWithin({ draft: after, base }, w, bw))
    // A write without it there is new unless it lies within one `before` already had without it (kept or narrowed).
    const added = (w: BrowserSkillWrite) => !before.writes.some(b => b.confirm !== 'person' && writeWithin({ draft: after, base: before }, w, b))
    return !inside.some(w => w.confirm === 'person') || inside.some(w => w.confirm !== 'person' && added(w))
  })
}

/**
 * Per write of `draft`: the recordings named none of the fields it sends — every base write that covers it has no `body`
 * (its sends carried no field, a body that could not be read, a name the declaration cannot say, or too many). A run of
 * the draft promises none of its fields (`body: []`, no `bind`: the person is asked each field before it is sent; a
 * `confirm: person` write shows them all anyway; review of #1652). A write no base write covers counts as unknown too (it
 * never saves).
 */
export function browserSkillDraftFieldsUnknown(draft: BrowserSkillDeclaration, base: BrowserSkillDeclaration): boolean[] {
  return draft.writes.map(w => !base.writes.some(b => b.body !== undefined && writeWithin({ draft, base }, w, b)))
}

/**
 * Null when `draft` (a parsed declaration) is no wider than `base` (what `browserSkillDraftFrom` made), else the first
 * problem and the draft write it is about (1-based; null for the domain).
 */
export function browserSkillDraftCoveredProblem(draft: BrowserSkillDeclaration, base: BrowserSkillDeclaration): { problem: BrowserSkillDraftChangeProblem; write: number | null } | null {
  if (draft.domain !== base.domain) return { problem: 'domain', write: null }
  /** The uses of the draft writes each base write covers, together. */
  const uses = base.writes.map(() => 0)
  for (const [i, w] of draft.writes.entries()) {
    const write = i + 1
    if (w.method === 'DELETE' || w.fields._method === 'DELETE') return { problem: 'deletes', write }
    const first = w.path.split('/')[1] ?? ''
    if (first === '' || isPlaceholder(first)) return { problem: 'wide-path', write }
    const covering = base.writes.flatMap((b, j) => (writeWithin({ draft, base }, w, b) ? [j] : []))
    if (covering.length === 0) return { problem: 'not-covered', write }
    // One target split into many narrower ones keeps one budget: every base write that covers it counts its uses.
    // The recorded body (the fields the write carried) stays: required, and only fewer fields; a person's send stays theirs.
    for (const j of covering) {
      const b = base.writes[j]
      if (b.body !== undefined && !namesWithinBody(w, [...b.body, ...Object.keys(b.files ?? {})])) return { problem: 'body', write }
      // No recorded body: no field name is known to be one the person sent, so no fixed field is added (a fixed value is
      // sent unasked; Codex review of #1652). The base's own fixed fields stay as they are.
      if (b.body === undefined && Object.keys(w.fields).some(k => !Object.prototype.hasOwnProperty.call(b.fields, k))) return { problem: 'body', write }
      // A `show: all` base names no text field (whatever goes is on the card), but the only fields a file may go in.
      if (b.showAll && !Object.keys(w.files ?? {}).every(k => Object.prototype.hasOwnProperty.call(b.files ?? {}, k))) return { problem: 'body', write }
      if (b.confirm === 'person' && w.confirm !== 'person') return { problem: 'confirm', write }
    }
    // One target split into many narrower ones keeps one budget: every base write that covers it counts its uses, never past
    // the recorded count (more uses come only with the run's own count, shown on its card).
    for (const j of covering) {
      uses[j] += w.max
      if (uses[j] > Math.min(base.writes[j].max, BROWSER_SKILL_LIMITS.max)) return { problem: 'too-many-uses', write }
    }
  }
  return null
}
