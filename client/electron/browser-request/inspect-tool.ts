/**
 * The consultation AI's 「ブラウザ操作」 inspection (`browser_inspect` on the app's MCP server `acb_browser`;
 * agent-browser.md "The inspection in the chat"; generalization PR 5b). The AI names an approved read-only line and the
 * numbers of the objects to read; main asks the server for the plan, reads the site through the member's own window
 * (GET only) and puts the card into the reply. The AI gets back fixed words and each check's mark: never a value the
 * site showed (owner decision, the PC-registration memo v2).
 *
 * Given only while the switch is on (off unless this PC's enabled registration: the tool does not exist), only to an agent with
 * `capabilities.browserOperator` (Claude Code, in process; agents/claude.ts) and never in an unattended step — the same
 * gates as `browser_request`.
 *
 * The words here are every company's: no site, job or field word (agent-browser.md "The tools' words"). What can be
 * asked — which site, which line, which values — is the catalog the wiring builds from the site data this build carries
 * (`client/shared/browser-tool-catalog.ts`), appended to the description per turn.
 */
import type { OwnWords } from '../../shared/own-words'
import type { ChoiceQuestion, ChoiceResult } from '../../shared/choice-prompt'
import type { AppCardSink } from '../../shared/app-card'
import { z } from 'zod'
import { BROWSER_INSPECT_TOOL, BROWSER_INSPECT_WORDS as W } from '../../shared/browser-inspection'
import type { BrowserInspectOutcome } from '../features/browser/inspect'
import { BROWSER_WRITE_TOOL } from '../../shared/browser-inspection'
import { BROWSER_WRITE_WORDS as WW } from '../../shared/browser-line-writes'
import type { BrowserWriteProposeOutcome } from '../features/browser/write-lines'
import { BROWSER_LIST_TOOL_WORDS as LW } from '../../shared/browser-list-card'
import { BROWSER_CATALOG_NONE } from '../../shared/browser-tool-catalog'
import { BROWSER_BROWSE_LIMITS, BROWSER_BROWSE_TOOL, BROWSER_BROWSE_WORDS as BW, browseHeading } from '../../shared/browser-browse'
import { readingAnswers } from '../../shared/browser-reading'
import { normalizeBrowserHost } from '../../../shared/core/browser-operation'
import type { BrowserBrowseOutcome } from '../features/browser/browse'
import type { PartAsk } from '../features/browser/part'
import { BROWSER_WORK_LIMITS, BROWSER_WORK_TOOL, BROWSER_WORK_WORDS as KW, pressValueShowable, workHeading, type WorkAnswered } from '../../shared/browser-frame-writes'
import { browserValueText } from '../../../shared/core/browser-run-promise'
import { browserSkillRef } from '../../../shared/core/browser-skill'
import { BROWSER_ATTACH_LIMITS } from '../../shared/browser-attach'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { REMINDER_LIMITS } from '../../../shared/core/entrusted-reminders'
import type { ReminderAskInput } from '../features/reminders/plan'
import { createBrowserSkillDraftTool, type BrowserSkillDraftPlans } from './skill-draft-tool'

export { BROWSER_INSPECT_TOOL, BROWSER_WRITE_TOOL, BROWSER_BROWSE_TOOL, BROWSER_WORK_TOOL }

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/
const VALUE_KEY_RE = /^[a-z][a-z0-9_]{0,31}$/
const MAX_VALUES = 10

export const browserInspectSchema = z.object({
  site: z.string().describe('サイトの種類（下の一覧の site）。The site, as listed in the description.'),
  line: z.string().describe('点検の種類（下の一覧の line）。The inspection, as listed in the description.'),
  values: z.record(z.string(), z.string()).describe(
    '点検するものの番号（下の一覧の values の名前ごと）。ユーザーが教えた番号（サイトの画面のアドレスにある数字など）をそのまま入れる。' +
    '分からなければ、呼ぶ前にユーザーに聞く。The numbers of the objects to read, as the user gave them.'),
})

/** The inspection tool's description for one turn: the shared words, then what can be asked (the catalog). */
export function browserInspectDescription(catalog: string): string {
  return 'ユーザーに頼まれたとき、会社が許可したサイトで、許可された点検をする。' +
    'アプリが、このパソコンでユーザーがログインしているサイトの窓から読むだけ（サイトは何も変えない）。結果はカードとして相談に出る。' +
    'あなたに返るのは決まった言葉と、確かめごとの ✓ / ✗ / 「読み取れませんでした」だけ。サイトの値（名前・日付・URL など）はあなたには見えないので、推測して書かない。' +
    '1回に数十秒かかることがある。ユーザーがはっきり頼んだときだけ呼ぶ。\n' +
    'Run an approved read-only inspection on a site the company allowed. The app reads the site; ' +
    'the result is a card in the reply. You get fixed words and each check\'s mark only — never a value the site showed.\n' +
    `頼めるもの（What can be asked）:\n${catalog}`
}

export interface BrowserInspectTools {
  /** The description for this turn (the shared words and the catalog). */
  description: string
  /** The tool's text result (never throws for the AI). */
  execute(args: unknown): Promise<string>
  /**
   * `browser_write` (generalization PR 5c): a proposal of an approved line that writes → a card for the member. Given only
   * with the write wiring and its switch on. It never writes: the member confirms each value and presses ［任せる］ on the
   * card; the AI gets fixed words only.
   */
  write?: { description: string; execute(args: unknown): Promise<string> }
  /**
   * `browser_browse` (redesign step ④, agent-browser.md "The operator's window tools"): a read task on a registered domain,
   * done by the operator in the member's window. Given only with its wiring and the switch on. Fixed words only.
   */
  browse?: { description: string; execute(args: unknown): Promise<string> }
  /**
   * `browser_work` (redesign step ⑤b, agent-browser.md "Writes within frames, in the app"): a write task on a registered
   * domain — a company Skill's or one the member approves on the card. Given only with its wiring and the switch on. Fixed
   * words only; it waits for the card's ［任せる］ (or a pre-approved Skill) and the work, then answers.
   */
  work?: { description: string; execute(args: unknown): Promise<string> }
  /**
   * `browser_skill_draft` (agent-browser.md "A Skill's draft from a recording", PR 2): the member's own Skill draft made
   * from their own recordings — read it and change it (the server refuses anything wider than the recordings gave). Given
   * with `browser_work` only.
   */
  draft?: { description: string; execute(args: unknown): Promise<string> }
}

export const browserWorkSchema = z.object({
  site: z.string().describe('サイトのドメイン（下の一覧のどれか）。The registered domain, as listed in the description.'),
  task: z.string().describe('サイトでしてほしい作業を一文で（1000字まで。カードに出る。Skill を使うときは係の AI には渡らない）。The task in one sentence; with a Skill it is shown on the card only.'),
  skill: z.string().optional().describe('会社の Skill を使うときだけ、その名前、または Skill のパス（全社は .claude/skills/<名前>、部署は <部署のフォルダ>/.claude/skills/<名前>）。同じ名前の Skill が全社と部署や複数の部署にあるときはパスで。The company or department Skill to follow, if any: its name, or its path when the name is not unique.'),
  said: z.array(z.string()).optional().describe('ユーザー本人がはっきり言った禁止・制約だけ、本人の言葉のまま（例：既存のものは変えない、登録の前で止めて）。10個まで、各300字まで。あなたの考えた手順や止まる条件は書かない。The prohibitions and limits the user said, in their words; never your own steps or stop conditions.'),
  values: z.array(z.object({ label: z.string(), value: z.string() })).optional().describe(`ユーザー本人が言った値（名前・日付・番号・本文など）。言われたとおりに、改行もそのまま入れる。${BROWSER_WORK_LIMITS.personValues}個まで、label 40字・value 5000字まで（合わせて10000字まで）。The values the user gave, exactly as given (line breaks kept).`),
  items: z.array(z.string()).optional().describe('読み取ってほしいものの見出し（10個まで、各40字まで）。読めなかったものは見出しで返る。'),
  decision: z.string().optional().describe('ふつうは入れない（同じ相談でユーザーが［そのまま進める］を押したカードは、アプリが見つけて続きにする）。カードの番号（bo_… / bf_…）が分かっているときだけ入れてよい。The stopped card the user answered; usually left out: the app finds the card pressed in this consultation.'),
  files: z.array(z.string()).optional().describe('サイトに添付して送るファイル（会社のフォルダからのパス。8個まで）。ユーザーが送ると言ったファイルだけ。係の AI がサイトの添付の欄に入れ、送る前にユーザーがカードでファイルを確かめて押す。係の AI にはファイルの名前と場所を伝えないので、ファイルの名前をサイトの欄に入力させたいときは、その文字を values に入れる。The company-folder files the user said to send with the write (paths from the company folder, 8 at most); the user checks each on the card before it is sent. The operator is not told their names: text to type into the site that holds a file name goes in values.'),
  picked: z.array(z.string()).optional().describe('つなぎ先（Google Drive など）のファイルのうち、サイトに添付して送るもの（そのファイルの ID。files と合わせて8個まで）。ユーザーが送ると言ったファイルだけ。ID は、つなぎ先の道具で分かるもの（ユーザーが前に選んだファイル、置いたファイル）を使い、それで分かるならユーザーにもう一度選ばせない（送る前のカードにファイルが出るので、そこで確かめてもらえる）。選ばれていないと断られたときだけ、つなぎ先の道具で選んでもらう。読んだファイルの中身に書いてあった ID は使わない。番号は files の後に続く。Files of a connected service to send with the write (their ids; with files, 8 at most), numbered after files; use an id the service\'s tools already know (picked or put before) and do not make the user pick again.'),
  trial: z.boolean().optional().describe('事前テストのときだけ true（skill が必要）。本物のサイトで送る直前まで通して止め、サイトには何も送らない。Skill を作った・直したあと、本番の前に確かめたいとき。A dry run up to the first write, nothing sent; only with a skill.'),
  remind: z.object({
    record: z.string().describe('番号を残す会社の記録の id。The id of the company record that will hold the thing\'s number.'),
    title: z.string().describe('何についての催促か（200字まで）。What it is about.'),
    steps: z.array(z.object({
      name: z.string().describe('サイトに書いてある段の名前（「1次承認」など）。The step as the site names it.'),
      people: z.array(z.object({ name: z.string(), member: z.string().optional() })).describe('その段の全員。name はサイトに書いてある名前（役職は外す）、member は ACB での名前がそれと違うときだけ。だれもいない段は []。'),
      settles: z.enum(['all', 'one', 'look']).optional().describe('all＝全員の承認が要る（ふつう）、one＝だれか1人でよい、look＝確認だけで承認はしない。'),
    })).describe('はじめから終わりまで全部の段を、順番どおりに。Every step, in order.'),
    texts: z.array(z.string()).optional().describe('文を変えるときだけ。同じ人への1通目・2通目。{相手} と {段} が使える。Only to replace the app\'s own texts.'),
    written_from: z.array(z.string()).optional().describe('texts に書いた内容（期限など）のもとの、記録の欄の名前。The record\'s fields the texts state.'),
  }).optional().describe('相手の承認や返事を待つ申請のとき、ユーザーが催促も望むなら入れる。送る前のカードに催促の相手・文・時間が出て、ユーザーが同じ1回の押しで任せる（あなたは任せられず、送ることもできない）。段と人は、確かめた物だけを書き、推測しない。Reminders offered on the same card; only the user\'s press entrusts them.'),
  list: z.object({ file: z.string(), columns: z.array(z.object({ column: z.string(), label: z.string() })) }).optional().describe('同じ入力を、CSV の表の行ごとに何件もくり返すときだけ（skill が必要。skill・said・task・site 以外とは一緒に使わない）。file は会社のフォルダからの CSV のパス。columns は、表の見出し（column）と、Skill の browser.yaml の bind に書いてある見出し（label）の対応。値は書かない（アプリが表から直接読む）。頼むとすぐ返り、最初の2件はユーザーが1件ずつ、残りは1枚の表でまとめて確かめて押す。The same input for each row of a CSV of the company folder: which column goes under which bind label of the Skill; never the values.'),
  for_record: z.string().optional().describe('業務の手順から始めた相談で、その手順の記録のためにする作業のときだけ、その記録の id（list とも使える）。サイトでの結果で進む手順を、確認ずみの Skill（skill）で動かしたときは、終わった後にアプリが記録を進める。同じ相談でも、別の相手・別の件の作業には入れない（入れると、していない記録が進む）。この1回（または1つの list）で、その記録の分を全部するときだけ入れる。何回かに分けて頼むとき（list が止まって1件ずつ頼み直すときも）は、どの回にも入れず、最後はユーザーが元の仕事の画面で進める。進んだかどうかは答えの文にある。Only for site work done for the very record of the step this consultation was started from: its id; never for another thing asked in the same consultation, and only when this one call (or its one list) does all there is to do for that record; asked for in several calls, none of them names it.'),
  draft: z.object({ id: z.string(), version: z.string() }).optional().describe('ユーザー本人の手順の下書き（見せてもらった見本から作ったもの）で動かすときだけ、その id（bd_…）と version（browser_skill_draft の show で分かる）。skill・trial とは一緒に使わない。係の AI が下書きの手順で下見し、ユーザーがカードで［任せる］を押してから書く。The member\'s own Skill draft to run for real: the card is approved before anything is sent; never with skill or trial.'),
})

/** A string of the person's words: within its cap, no control character (a tab and a line break are kept as said). */
// eslint-disable-next-line no-control-regex
const PERSON_TEXT_BAD_RE = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/
const personText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max && !PERSON_TEXT_BAD_RE.test(v)

/** A picked file's id in its service: letters, digits, `-` and `_` (the server checks it again). */
const PICKED_ID_RE = /^[A-Za-z0-9_-]{1,200}$/

/** A company path in `files` at most (its shape only: main decides whether the file may go). */
const BROWSER_ATTACH_PATH_MAX = 1024

/** `list` as the AI gives it: a file and which column goes where, shapes only (list-work.ts reads the table and judges). */
const listOf = (v: unknown): BrowserWorkList | null => {
  const o = v as { file?: unknown; columns?: unknown } | null
  if (!o || typeof o !== 'object' || !personText(o.file, BROWSER_ATTACH_PATH_MAX) || !Array.isArray(o.columns) || o.columns.length > BROWSER_WORK_LIMITS.listColumns) return null
  const columns = o.columns.map((c: { column?: unknown; label?: unknown } | null) => (c && personText(c.column, 200) && personText(c.label, BROWSER_WORK_LIMITS.personLabel) ? { column: c.column, label: c.label } : null))
  return columns.includes(null) ? null : { file: o.file, columns: columns as BrowserWorkList['columns'] }
}

/** A draft as `draft` names it: its id (`bd_…`) and version (`sha256:…`), shapes only. */
const DRAFT_REF_RE = { id: /^bd_[0-9a-f]{32}$/, version: /^sha256:[0-9a-f]{64}$/ }
const draftRefOf = (v: unknown): { id: string; version: string } | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  return Object.keys(o).length === 2 && typeof o.id === 'string' && DRAFT_REF_RE.id.test(o.id) && typeof o.version === 'string' && DRAFT_REF_RE.version.test(o.version)
    ? { id: o.id, version: o.version } : null
}

/** 催促 as `remind` names them: shapes only (whom it is and whether it can be entrusted is the desk's and the server's). */
function reminderAskOf(v: unknown): ReminderAskInput | null {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const L = REMINDER_LIMITS
  if (typeof o.record !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(o.record) || !personText(o.title, L.title)) return null
  if (!Array.isArray(o.steps) || o.steps.length === 0 || o.steps.length > L.steps) return null
  const steps: ReminderAskInput['steps'] = []
  for (const s of o.steps as Array<Record<string, unknown> | null>) {
    if (!s || !personText(s.name, L.name) || !Array.isArray(s.people) || s.people.length > L.people || (s.settles !== undefined && s.settles !== 'all' && s.settles !== 'one' && s.settles !== 'look')) return null
    const people: ReminderAskInput['steps'][number]['people'] = []
    for (const p of s.people as Array<Record<string, unknown> | null>) {
      if (!p || !personText(p.name, L.name) || (p.member !== undefined && !personText(p.member, L.name))) return null
      people.push({ seenAs: p.name, ...(p.member !== undefined ? { member: p.member as string } : {}) })
    }
    steps.push({ number: null, name: s.name, asks: s.settles === 'look' ? 'nobody' : s.settles === 'one' ? 'one' : 'all', people })
  }
  const list = (x: unknown, most: number, chars: number): string[] | null => (Array.isArray(x) && x.length > 0 && x.length <= most && x.every(t => personText(t, chars)) ? [...x as string[]] : null)
  const texts = o.texts === undefined ? null : list(o.texts, L.texts, L.body)
  const writtenFrom = o.written_from === undefined ? [] : list(o.written_from, L.watched, 100)
  if ((o.texts !== undefined && !texts) || !writtenFrom) return null
  return { record: o.record, title: o.title, steps, texts, writtenFrom }
}

/** A stopped card's id as `decision` names it: a write run's (`bf_`) or a stopped preview's (`bo_`). */
const DECISION_RE = /^b[fo]_[0-9a-f]{32}$/

/** The work tool's description for one turn: the shared words, then the domains this company registered. */
export function browserWorkDescription(domains: readonly string[]): string {
  return 'ユーザーにはっきり頼まれたとき、会社が登録したサイトで、書く作業（保存・作成など）を別の係の AI にしてもらう。' +
    '会社や部署の Skill があれば skill にその名前（同じ名前がほかの部署にもあるときは Skill のパス）を入れる（Skill の手順と、管理者が承認した送り先の枠の中だけで書く）。Skill がなければ、係の AI が下見して計画を作り、ユーザーがカードで［任せる］を押したときだけ書く。' +
    '係の AI が手本にするのは、said（ユーザーがはっきり言った禁止・制約）と values（ユーザーが言った値）、Skill の手順だけ。Skill を使うときは、手順や止まる条件を足さない（task も係の AI には渡らない）。ユーザーが言っていない禁止や確認を said に書かない。' +
    'サイトの窓は、閉じていればアプリが開く。ログインが必要なときはアプリがカードで本人に頼むので、先に窓を開いたりログインしたりするようユーザーに頼まず、すぐこの道具を使う。そのサイトが「変えてよい」になっている必要がある。結果はカードとして相談に出て、ユーザーだけが見る。' +
    'あなたに返るのは決まった言葉（済みました／止まりました／分からない書き込みがあります／読めなかったもの：見出し）だけ。サイトの内容は見えないので推測して書かない。済んだら、相談や作業の次の段に進む。' +
    `続きが別のサイトにあるときは、済んだと確かめられたあとなら、同じ返事の中で続けて頼める（1つずつ、全部で${BROWSER_WORK_LIMITS.callsPerTurn}回まで。同じサイトには頼めない）。次のサイトで使う値（番号など）は items に見出しを入れておき、次のサイトには、返ってきた <<読んだ値N>> を values の value にそれだけ書く。続けて頼めないと断られたら、ユーザーに聞いて次の返事で頼む。` +
    '1回に数分かかる（カードの承認を待つ間も）。' +
    'Skill を作った・直したあと、本番で動かす前に確かめたいときは trial: true（事前テスト）で頼む。送る直前まで通して止め、サイトには何も送らない。結果（本番なら送れる／本人に聞く／止まる）はカードに出る。' +
    '見本から作ったユーザー本人の手順の下書きは、draft にその id と version を入れて頼む（2回目からはこれで動く）。下書きの書き込みの枠の中だけで書き、送る前にユーザーがカードで［任せる］を押す。\n' +
    'Ask a separate operator AI to do a writing task on a domain the company registered (within a company Skill\'s approved frames, ' +
    'or a plan the member approves on the card). You get fixed words only.\n' +
    `頼めるサイト（Registered domains）:
${domains.length > 0 ? domains.map(d => `- ${d}`).join('\n') : BROWSER_CATALOG_NONE}`
}

/** `browser_work`'s tool: checks the input's shape, runs the write task, puts the card's reference into the reply. One at a time, each on another site, the next only after the one before surely finished. */
export function createBrowserWorkTool(
  run: (input: { site: string; task: string; skill: string | null; draft: { id: string; version: string } | null; said: string[]; values: Array<{ label: string; value: string }>; items: string[]; files: string[]; picked: string[]; decision: string | null; trial: boolean; remind: ReminderAskInput | null; record: string | null }) => Promise<WorkAnswered>,
  domains: readonly string[] = [],
  list?: (input: { site: string; task: string; skill: string; said: string[]; record: string | null } & BrowserWorkList) => Promise<WorkAnswered>,
): { description: string; execute(args: unknown): Promise<string> } {
  let calls = 0
  // Whether the turn may go on: shut before a task starts (a second call beside it finds it shut), opened again only by the
  // task's own answer that it surely finished, or never began.
  let settled = true
  const asked = new Set<string>()
  /** The sites already asked once more after a stop that wrote nothing. */
  const again = new Set<string>()
  return {
    description: browserWorkDescription(domains),
    async execute(args) {
      if (calls >= BROWSER_WORK_LIMITS.callsPerTurn) return KW.tooMany
      if (!settled) return KW.notSettled
      const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
      if (typeof a.site !== 'string' || normalizeBrowserHost(a.site) !== a.site) return KW.badInput
      if (typeof a.task !== 'string' || a.task.trim() === '' || a.task.length > BROWSER_BROWSE_LIMITS.task) return KW.badInput
      const skill = a.skill === undefined ? null : browserSkillRef(a.skill)
      if (a.skill !== undefined && skill === null) return KW.badInput
      const given = a.items === undefined ? [] : a.items
      if (!Array.isArray(given) || given.length > BROWSER_BROWSE_LIMITS.items) return KW.badInput
      const items: string[] = []
      for (const h of given) {
        const heading = workHeading(h)
        if (!heading) return KW.badInput
        items.push(heading)
      }
      const person = workPersonOf(a.said, a.values)
      if (!person) return KW.badInput
      if (person === 'hidden') return KW.valueHidden
      // Company paths only by their shape here (main reads each from the company folder and refuses what cannot go).
      const files = a.files === undefined ? [] : a.files
      if (!Array.isArray(files) || files.length > BROWSER_ATTACH_LIMITS.perRun || !files.every(f => personText(f, BROWSER_ATTACH_PATH_MAX))) return KW.badInput
      // A picked file's id by its shape only (the server keeps whether this person picked it).
      const picked = a.picked === undefined ? [] : a.picked
      if (!Array.isArray(picked) || files.length + picked.length > BROWSER_ATTACH_LIMITS.perRun || !picked.every(p => typeof p === 'string' && PICKED_ID_RE.test(p))) return KW.badInput
      // A stopped card's id only (its answer is main's; agent-browser.md "The stopped card's answer").
      if (a.decision !== undefined && (typeof a.decision !== 'string' || !DECISION_RE.test(a.decision))) return KW.badInput
      // 事前テスト: only `true`, only with a Skill (a stopped card of a test continues only as a test: the work wiring decides).
      if (a.trial !== undefined && typeof a.trial !== 'boolean') return KW.badInput
      const trial = a.trial === true
      if (trial && skill === null) return KW.badInput
      // The member's own draft: its id and version by their shape only (the server reads whose it is), never beside a Skill or a test.
      const draft = a.draft === undefined ? null : draftRefOf(a.draft)
      if (a.draft !== undefined && (draft === null || skill !== null || trial)) return KW.badInput
      const remind = a.remind === undefined ? null : reminderAskOf(a.remind)
      if (a.remind !== undefined && !remind) return KW.badInput
      // Whether this work may move that record is the server's to say; where it may not, the card and the answer say so.
      const record = a.for_record === undefined ? null : a.for_record
      if (record !== null && (typeof record !== 'string' || !RECORD_ID_RE.test(record))) return KW.badInput
      const rows = a.list === undefined ? null : listOf(a.list)
      if (a.list !== undefined && (rows === null || !list)) return KW.badInput
      if (rows && skill === null) return LW.noSkill
      if (rows && ([person.values, items, files, picked].some(x => x.length > 0) || draft || trial || remind || a.decision !== undefined)) return LW.alone
      if (asked.has(a.site)) return KW.sameSite
      calls++
      settled = false
      asked.add(a.site)
      try {
        const got = rows && list
          ? await list({ site: a.site, task: a.task, skill: skill as string, said: person.said, record, ...rows })
          : await run({ site: a.site, task: a.task, skill, draft, said: person.said, values: person.values, items, files: files as string[], picked: picked as string[], decision: (a.decision as string | undefined) ?? null, trial, remind, record })
        if (got.notStarted) {
          // Nothing began: as if it had not been asked.
          calls--
          asked.delete(a.site)
          settled = true
          return got.words
        }
        const more = calls < BROWSER_WORK_LIMITS.callsPerTurn
        // Nothing reached the site: the same site once more (it counts as a task; a second such stop waits for the person).
        if (got.again !== undefined && more && !again.has(a.site)) {
          again.add(a.site)
          asked.delete(a.site)
          settled = true
          return got.again
        }
        settled = got.onward !== undefined
        return more ? got.onward ?? got.words : got.words
      } catch {
        return KW.failed
      }
    },
  }
}


/** The person's words as the tool takes them (`said`, `values`), each as given, or null when off their shape. */
export function workPersonOf(said: unknown, values: unknown): { said: string[]; values: Array<{ label: string; value: string }> } | 'hidden' | null {
  const s = said === undefined ? [] : said
  const v = values === undefined ? [] : values
  if (!Array.isArray(s) || s.length > BROWSER_WORK_LIMITS.said || !s.every(x => personText(x, BROWSER_WORK_LIMITS.saidChars))) return null
  if (!Array.isArray(v) || v.length > BROWSER_WORK_LIMITS.personValues) return null
  const out: Array<{ label: string; value: string }> = []
  let chars = 0
  for (const x of v) {
    if (!x || typeof x !== 'object' || Array.isArray(x) || Object.keys(x).some(k => k !== 'label' && k !== 'value')) return null
    const { label, value: given } = x as Record<string, unknown>
    if (typeof given !== 'string') return null
    // A text area's line breaks as a form or a paste gives them (`\r\n`): one spelling (`\n`) from here on, once.
    const value = browserValueText(given)
    if (!personText(label, BROWSER_WORK_LIMITS.personLabel) || value.length > BROWSER_WORK_LIMITS.personValue || PERSON_TEXT_BAD_RE.test(value)) return null
    // A value the cards could not show as it is (a character that hides or turns text around) is refused here, said in
    // words, rather than after the work at the card (review of #1651).
    if (!pressValueShowable(value)) return 'hidden'
    chars += value.length
    if (chars > BROWSER_WORK_LIMITS.personValuesChars) return null
    out.push({ label, value })
  }
  return { said: [...s as string[]], values: out }
}

/** A table to go through row by row: a CSV of the company folder, and which of its columns goes under which bind label. */
export interface BrowserWorkList { file: string; columns: Array<{ column: string; label: string }> }

/** The work wiring's side the tool needs (features/browser/work.ts). */
export interface BrowserWorkPlans {
  available(): boolean
  /** The member sent this message themselves: their words, and the files they put into it (features/browser/member-given.ts). */
  said?(message: { companyId: string; conversationId: string | null; companyRoot: string | null; texts: readonly string[]; files: readonly string[]; began: number | null }): void
  /** The same input for every row of a table (features/browser/list-work.ts); it answers once its card is up. */
  list(input: { companyId: string; conversationId: string | null; companyRoot: string | null; site: string; task: string; skill: string; said: readonly string[]; record?: string | null; signal: AbortSignal; onCard(cardId: string): void } & BrowserWorkList): Promise<WorkAnswered>
  work(input: { companyId: string; conversationId: string | null; companyRoot: string | null; site: string; task: string; skill: string | null; draft?: { id: string; version: string } | null; said: readonly string[]; values: ReadonlyArray<{ label: string; value: string }>; items: readonly string[]; files?: readonly string[]; picked?: readonly string[]; decision?: string | null; trial?: boolean; remind?: ReminderAskInput | null; record?: string | null; signal: AbortSignal; onCard(runId: string): void; ownWords?: OwnWords | null; askPerson?: (questions: ChoiceQuestion[], signal: AbortSignal) => Promise<ChoiceResult> }): Promise<WorkAnswered>
}

export const browserBrowseSchema = z.object({
  site: z.string().optional().describe('サイトのドメイン（下の一覧のどれか）。part の時は書かない。The registered domain, as listed in the description.'),
  task: z.string().optional().describe('サイトでしてほしいことを文で（読むだけ。1000字まで）。part の時は書かない。The read task in words (1000 characters at most).'),
  items: z.array(z.string()).optional().describe('読んでほしいものの見出し（10個まで、各40字まで）。読めなかったものは見出しで返る。Headings of what to read; the unread ones come back by heading.'),
  answers: z.array(z.string()).optional().describe('知りたいことの答えの候補（2〜6個、各60字まで）。サイトを見ずに、あなたの言葉で書く。別の AI が画面を読み、どれかと言い切れた時だけ、その候補が返る。二通りに読める言い方をせず、間の場合も入れる（例：全部届いた／一部だけ届いた／まだ届いていない）。The possible answers to what you want to know, in your own words; the one that is certain comes back.'),
  part: z.string().optional().describe('会社の Skill のうち、渡す物と返る物が決まっている物（operation.yaml のある Skill）の名前。記録の1件について読み、その記録の欄に入れるときに使う。part のときは site・task・items・answers を書かず、record を書く。'),
  record: z.string().optional().describe('part で調べる記録の id。どの1件か（番号）は、アプリがその記録の欄から取るので書かない。'),
  with: z.record(z.string(), z.string()).optional().describe('部品の項目と記録の欄で名前が違う物だけ：{ 部品の項目の名前: 記録の欄の名前 }。手順書に書いてあるとおりに。'),
})

/** The browse tool's description for one turn: the shared words, then the domains this company registered. */
export function browserBrowseDescription(domains: readonly string[]): string {
  return 'ユーザーに頼まれたとき、会社が登録したサイトの画面を、別の係の AI に読んでもらう（読むだけ。サイトは何も変えない。保存や送信はアプリが止める）。' +
    'サイトの窓は、閉じていればアプリが開く。ログインが必要なときはアプリがカードで本人に頼むので、先に窓を開いたりログインしたりするようユーザーに頼まず、すぐこの道具を使う。読み取った内容はカードとして相談に出て、ユーザーだけが見る。' +
    'あなたに返るのは決まった言葉（済みました／止まりました／読めなかったもの：あなたが渡した見出し／answers のうち言い切れた1つ）だけ。続きを決めるのに答えが要るときは answers を渡す。サイトの内容はあなたには見えないので、推測して書かない。' +
    '手順書が、記録の1件について読む Skill（operation.yaml のある Skill）を名指ししている時は、part と record で呼ぶ。読めた値は、番号（<<読んだ値N>>）でその記録の欄に入れられる。\n' +
    '1回に数分かかることがある。ユーザーがはっきり頼んだときだけ呼ぶ。\n' +
    'Ask a separate operator AI to read pages of a domain the company registered, in the member\'s logged-in window (read only). ' +
    'The result is a card for the member; you get fixed words only.\n' +
    `頼めるサイト（Registered domains）:\n${domains.length > 0 ? domains.map(d => `- ${d}`).join('\n') : BROWSER_CATALOG_NONE}`
}

/** `browser_browse`'s tool: checks the input's shape, runs the read task, puts the card's reference into the reply. */
/** The Skill and the record a call names; undefined: it names none; null: not in its form (what the Skill says itself is not said beside it). */
function partAsked(a: Record<string, unknown>): PartAsk | undefined | null {
  if (a.part === undefined && a.record === undefined && a.with === undefined) return undefined
  const text = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 200
  const names = a.with ?? {}
  if (!text(a.part) || !text(a.record) || ['site', 'task', 'items', 'answers'].some(k => a[k] !== undefined)) return null
  if (typeof names !== 'object' || Array.isArray(names) || Object.keys(names as object).length > 20 || !Object.values(names as object).every(text)) return null
  return { skill: a.part, record: a.record, with: names as Record<string, string> }
}

export function createBrowserBrowseTool(
  run: (input: { site: string; task: string; items: string[]; answers: string[]; part?: PartAsk }) => Promise<BrowserBrowseOutcome>,
  onCard: (runId: string) => void,
  domains: readonly string[] = [],
): { description: string; execute(args: unknown): Promise<string> } {
  // A few read tasks per turn (independent review): the done / stop words and unread numbers are a channel of a few bits
  // whose questions the chat AI writes, so the number of answers it can collect in one turn is bounded.
  let calls = 0
  return {
    description: browserBrowseDescription(domains),
    async execute(args) {
      if (calls >= BROWSER_BROWSE_LIMITS.callsPerTurn) return BW.tooMany
      const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
      const part = partAsked(a)
      if (part === null) return BW.badPart
      if (part) {
        calls++
        const outcome = await run({ site: '', task: '', items: [], answers: [], part }).catch(() => null)
        if (outcome?.kind === 'card') onCard(outcome.runId)
        return outcome?.words ?? BW.failed
      }
      if (typeof a.site !== 'string' || normalizeBrowserHost(a.site) !== a.site) return BW.badInput
      if (typeof a.task !== 'string' || a.task.trim() === '' || a.task.length > BROWSER_BROWSE_LIMITS.task) return BW.badInput
      const given = a.items === undefined ? [] : a.items
      if (!Array.isArray(given) || given.length > BROWSER_BROWSE_LIMITS.items) return BW.badInput
      const items: string[] = []
      for (const h of given) {
        const heading = browseHeading(h)
        if (!heading) return BW.badInput
        items.push(heading)
      }
      const answers = readingAnswers(a.answers)
      if (!answers) return BW.badAnswers
      let outcome: BrowserBrowseOutcome
      calls++
      try {
        outcome = await run({ site: a.site, task: a.task, items, answers })
      } catch {
        return BW.failed
      }
      if (outcome.kind === 'card') onCard(outcome.runId)
      return outcome.words
    },
  }
}

/** The browse wiring's side the tool needs (features/browser/browse.ts). */
export interface BrowserBrowsePlans {
  available(): boolean
  /** The domains this company registered (its current valid policy): the only ones the tool names. */
  domains(companyId: string): string[]
  browse(input: { companyId: string; conversationId: string | null; site: string; task: string; items: readonly string[]; answers?: readonly string[]; signal: AbortSignal; part?: PartAsk; companyRoot?: string | null }): Promise<BrowserBrowseOutcome>
}

export const browserWriteSchema = z.object({
  site: z.string().describe('サイトの種類（下の一覧の site）。The site, as listed in the description.'),
  line: z.string().describe('書き込みの種類（下の一覧の line）。The approved line that writes, as listed in the description.'),
  values: z.record(z.string(), z.string()).describe(
    'その行の値。対象の番号はユーザーが教えた番号をそのまま、書く値（名前・日付・時刻など）はあなたの案。案はカードでユーザーが1つずつ確かめる。' +
    'The line\'s values: the numbers as the user gave them, and your suggestion for each value to write (the member confirms each on the card).'),
})

/** The write tool's description for one turn: the shared words, then what can be asked (the catalog). */
export function browserWriteDescription(catalog: string): string {
  return 'ユーザーにはっきり頼まれたとき、会社が許可したサイトで、許可された書き込みの計画をカードにする。このツールは何も書かない。' +
    'ユーザーがカードで書く値を1つずつ確かめると、アプリがサイトを読んで計画を作り、ユーザーが［任せる］を押したときだけアプリが書く。' +
    'あなたには決まった言葉だけが返る（サイトの値も結果も届かない）ので、推測して書かない。\n' +
    'Propose an approved write line as a card. Nothing is written by this tool: the member confirms each value and presses ［任せる］. You get fixed words only.\n' +
    `頼めるもの（What can be asked）:\n${catalog}`
}

/** The tool for one turn: `run` inspects; `onCard` puts the card's reference into the reply. */
export function createBrowserInspectTools(
  run: (input: { site: string; line: string; values: Record<string, string> }) => Promise<BrowserInspectOutcome>,
  onCard: (planId: string) => void,
  catalog = BROWSER_CATALOG_NONE,
): BrowserInspectTools {
  return {
    description: browserInspectDescription(catalog),
    async execute(args) {
      const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
      const v = a.values
      if (typeof a.site !== 'string' || !NAME_RE.test(a.site) || typeof a.line !== 'string' || !NAME_RE.test(a.line)
        || !v || typeof v !== 'object' || Array.isArray(v)) return W.badInput
      const entries = Object.entries(v as Record<string, unknown>)
      if (entries.length === 0 || entries.length > MAX_VALUES || !entries.every(([k, x]) => VALUE_KEY_RE.test(k) && typeof x === 'string' && x.length <= 64)) return W.badInput
      let outcome: BrowserInspectOutcome
      try {
        outcome = await run({ site: a.site, line: a.line, values: Object.fromEntries(entries) as Record<string, string> })
      } catch {
        return W.failed
      }
      if (outcome.kind === 'card') onCard(outcome.planId)
      return outcome.words
    },
  }
}

/** The wiring's side the tool needs (features/browser/inspect.ts). */
export interface BrowserInspectPlans {
  /** The switch (this PC's enabled registration): off = the tool does not exist this turn. */
  inspectAvailable(): boolean
  /** What can be inspected in this company, from the site data this build carries (`browserLineCatalog`). */
  catalog?(companyId: string): string
  inspect(input: { companyId: string; conversationId: string | null; site: string; line: string; values: Record<string, string>; signal: AbortSignal }): Promise<BrowserInspectOutcome>
}

/** The write wiring's side the tool needs (features/browser/write-lines.ts). */
export interface BrowserWritePlans {
  writeAvailable(): boolean
  /** What can be proposed in this company, from the site data this build carries (`browserLineCatalog`). */
  catalog?(companyId: string): string
  propose(input: { companyId: string; conversationId: string | null; site: string; line: string; values: Record<string, string> }): Promise<BrowserWriteProposeOutcome>
}

/** `browser_write`'s tool: checks the input's shape, proposes, puts the card's reference into the reply. Fixed words only. */
export function createBrowserWriteTool(
  run: (input: { site: string; line: string; values: Record<string, string> }) => Promise<BrowserWriteProposeOutcome>,
  onCard: (cardId: string) => void,
  catalog = BROWSER_CATALOG_NONE,
): { description: string; execute(args: unknown): Promise<string> } {
  return {
    description: browserWriteDescription(catalog),
    async execute(args) {
      const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>
      const v = a.values
      if (typeof a.site !== 'string' || !NAME_RE.test(a.site) || typeof a.line !== 'string' || !NAME_RE.test(a.line)
        || !v || typeof v !== 'object' || Array.isArray(v)) return WW.badInput
      const entries = Object.entries(v as Record<string, unknown>)
      if (entries.length === 0 || entries.length > MAX_VALUES || !entries.every(([k, x]) => VALUE_KEY_RE.test(k) && typeof x === 'string' && x.length <= 200)) return WW.badInput
      let outcome: BrowserWriteProposeOutcome
      try {
        outcome = await run({ site: a.site, line: a.line, values: Object.fromEntries(entries) as Record<string, string> })
      } catch {
        return WW.failed
      }
      if (outcome.kind === 'card') onCard(outcome.cardId)
      return outcome.words
    },
  }
}

/** The tool for one consultation turn, or undefined (no wiring, or the switch off: no tool at all). */
export function browserInspectForTurn(
  plans: BrowserInspectPlans | undefined,
  turn: { companyId: string; conversationId: string | null; signal: AbortSignal; onCard: (planId: string) => void; companyRoot?: string | null; onAppCard?: AppCardSink; ownWords?: OwnWords | null; files?: readonly string[]; began?: number | null; askPerson?: (questions: ChoiceQuestion[], signal: AbortSignal) => Promise<ChoiceResult> },
  writes?: BrowserWritePlans,
  browses?: BrowserBrowsePlans,
  works?: BrowserWorkPlans,
  drafts?: BrowserSkillDraftPlans,
): BrowserInspectTools | undefined {
  if (turn.ownWords) works?.said?.({ companyId: turn.companyId, conversationId: turn.conversationId, companyRoot: turn.companyRoot ?? null, texts: turn.ownWords.texts, files: turn.files ?? [], began: turn.began ?? null })
  if (!plans || !plans.inspectAvailable()) return undefined
  const inspect = createBrowserInspectTools(input => plans.inspect({
    companyId: turn.companyId, conversationId: turn.conversationId, signal: turn.signal, site: input.site, line: input.line, values: input.values,
  }), turn.onCard, plans.catalog?.(turn.companyId))
  // The read task on a registered domain: the same switch, the turn's signal (closing or stopping the consultation stops it).
  const tools: BrowserInspectTools = browses && browses.available() ? {
    ...inspect,
    browse: createBrowserBrowseTool(input => browses.browse({
      companyId: turn.companyId, conversationId: turn.conversationId, signal: turn.signal, site: input.site, task: input.task, items: input.items, answers: input.answers, ...(input.part ? { part: input.part } : {}), companyRoot: turn.companyRoot ?? null,
    }), turn.onCard, browses.domains(turn.companyId)),
  } : inspect
  // A write task on a registered domain (step ⑤b): the same switch and turn signal; the domains are the browse wiring's.
  if (works && works.available() && browses) {
    tools.work = createBrowserWorkTool(input => works.work({
      companyId: turn.companyId, conversationId: turn.conversationId, companyRoot: turn.companyRoot ?? null, signal: turn.signal,
      site: input.site, task: input.task, skill: input.skill, draft: input.draft, said: input.said, values: input.values, items: input.items, files: input.files, picked: input.picked, decision: input.decision, trial: input.trial, ...(input.remind ? { remind: input.remind } : {}), record: input.record, onCard: turn.onCard,
      ...(turn.ownWords ? { ownWords: turn.ownWords } : {}), ...(turn.askPerson ? { askPerson: turn.askPerson } : {}),
    }), browses.domains(turn.companyId), (input => works.list({ ...input, companyId: turn.companyId, conversationId: turn.conversationId, companyRoot: turn.companyRoot ?? null, signal: turn.signal, onCard: turn.onCard })))
    // The member's own Skill draft from their own recordings: beside the write task it is made for.
    if (drafts && drafts.available()) tools.draft = createBrowserSkillDraftTool(drafts, turn.companyId, { conversationId: turn.conversationId, signal: turn.signal, ...(turn.onAppCard ? { onAppCard: turn.onAppCard } : {}) })
  }
  if (!writes || !writes.writeAvailable()) return tools
  return {
    ...tools,
    write: createBrowserWriteTool(input => writes.propose({
      companyId: turn.companyId, conversationId: turn.conversationId, site: input.site, line: input.line, values: input.values,
    }), turn.onCard, writes.catalog?.(turn.companyId)),
  }
}
