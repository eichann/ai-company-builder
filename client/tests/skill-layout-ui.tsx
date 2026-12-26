/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the main screen (src/app/AppShell.tsx: department tabs,
// skills / files / search / history, the editor and the chat), with the
// preload API faked (no Electron, git, server or AI). Synthetic data only.
// Open /tests/skill-layout-ui.html?theme=…&download=…&keep=…&seed=…
//
//   theme     light (default) | dark
//   download  ok (default) | offline — what 「ダウンロードして同期を開始」 gets
//   keep      1 = keep what the previous load saved (an app restart); otherwise storage starts empty
//   seed      JSON {key: value} written to localStorage before the screen mounts
//             (what an earlier version of the app saved)
//   tasks     1 = records on with a task list: the やること tab shows (tests/ui/tasks-layout.spec.ts)
//             slow = the same list, answered only after window.__acbLayout.answerTasks() (the tab while it loads)
//   check     1 = (with tasks=1) each row offers its ☑ 完了にする, and the opened task's card its ［完了にする］;
//             the press is recorded (actOnTask)
//   work      1 = (with tasks=1) working through the list (tasks-ui.md "Working through a list"): every row's task opens in
//             its card (not only the first), `rows` sets how many rows the list has (default 3), the プロジェクト
//             `project-aaaaaa1` lists them as みんなのやること, and 取り消す is recorded (undoTaskAction)
//   plugin    1 = one business plugin with a left tab (番組): five tabs in the strip
//   kind      none = the company has no shared company folder (folderKind none: a working folder on this PC)
//   personal  1 = (with tasks=1) the opened task is one only the member sees (its card offers 新しいファイル)
//   (a プロジェクト `project-aaaaaa1` whose 責任者 is the member opens in the record card with ［終える］, recorded as actOnTask)
//   features  (「使う機能」) listoff = the task list turned off: 「確かめること」 with an approval, an AI-prepared task,
//             a decision to confirm, an arrived meeting and today's meeting; listoff,meetingsoff = 会議 off too
//   meetings  none = the server keeps meetings but the member has none of late; 1 = the member's recent meetings (arrivals, out of order) for 「会議の記録」 in the destination frame;
//             with features=meetingsoff (without listoff) the company has 会議と議事録 turned off; with records=off,
//             window.__acbLayout.turnRecordsOff() turns records off after the first answers (the arrivals keep theirs)
//   companies 1 | 2 = the member's companies from the server (株式会社デモ, then 別会社); absent = the list cannot be read
//   sync      manual = 「サーバーと同期」 runs until window.__acbLayout.finishSync()
//   inbox     1 = records on with one approval waiting and one notice: the real inbox (I1): its 受け箱・連絡 places; work = two approvals and the real approval card, whose
//             「承認する」 lands (working through the inbox); with slow=1 it answers a second later
//   insights  (with inbox=1) 気づき at the top of 受け箱, the member's switch on: 1 = four insights (three at the head, one
//             folded; one about 見積の下書きを確かめる of tasks=1, one with a mail draft), many = five at the head, offline = 1 off
//             line since 14:05 (only opening offered), one = that one on line, title = as 1 with the nudge's record readable
//             (getRecordCard, recorded), off = the switch off, empty = on with nothing to show, empty-offline = that
//             off line since 14:05, unchecked = on but never checked yet; the presses are recorded (markInsight)
//   decide    (with inbox=1) the new 受け箱 switched on for the company (notifications.md "The new 受け箱"):
//             1 = 決めること with an approval (④), a request to accept (③) and A社 提案書を仕上げる of tasks=1 come back with a
//             draft (⑦); empty = nothing to decide; asks = also 「人に聞いて続ける」 (one asked of the reader, one of their work RECORD_TASK to send, one with a colleague); question = also 「議事録を確認する」 whose meeting asks which 案件 it is of; old = an older server without 決めること (404 NOT_FOUND: today's 受け箱);
//             with 「AI が済ませたもの」 4 (set aside, no reply, bulk, an unknown put-back; presses recorded as actOnTask / markNeedsReply); aidone=old = a
//             server with 決めること but without 「AI が済ませたもの」 (its 404 hides the entry);
//             offline = read once, then off line (what was shown stays, with its time); window.__acbLayout.goOffline();
//             notice = 1 plus 見積書の確認, the record of inbox=1's notice; sets = 1 plus two prepared jobs (one row each,
//             「確かめて送る（N件）」), sets-before = the same answered by a server before sets
//   tostart   (with inbox=1) 1 = お知らせ also has an AI about to start on a 案件 (`aiToStart`) and one that began
//   manual    1 = the user manual's fictional company (client/tests/manual/scenes.ts): 検証A社 (other: 検証B社),
//             山田 太郎 in 営業部 (訪問メモ, 提案書, 下書き), 総務部 not downloaded, three Skills, and one
//             consultation (お礼メールの下書き) in 「AIへの相談」 with a chat server faked for reading it
//             (sending is not answered). The other parameters still apply. With manual=1 also:
//     result    what 「サーバーと同期」 answers: conflict (a file both changed: the server's version kept,
//               this PC's in the backups) | offline (the send failed) | denied (a file in 総務部, which
//               this member only reads: sync stopped) | restored (that file put back, the rest sent) |
//               lost (the private folder 営業部/提案前メモ was taken off this PC: the member may no longer read it);
//               absent = 同期が完了しました. 「変更を確認」 lists two changes, 「バックアップ履歴」 two backups.
//     chat      live = a new consultation whose sent messages get a fixed reply chosen by their words
//               (the manual's chapters 6–9: reading and writing files, an extra instruction while
//               the AI works, a choice question, a command to confirm, a refused write, a review
//               request, a Skill; chapters 18 and 26: a やること the AI makes, the time-job question and its
//               proposal card), and three earlier consultations in the list
//     links     1 = the consultation is about A社 提案書を仕上げる (tasks=1) and linked to 新人研修の見直し too, a second one
//               (見積の相談) is about nothing; pins are kept, 別ウィンドウで開く recorded (tests/ui/frame-parity.spec.ts)
//     kind      none (with manual=1): thank-you-mail came from the company's Skills (「会社の Skill」, chapter 43)
//     tasks     manual = (instead of tasks=1) 山田さん's やること (chapter 17): the tab, today's meeting and the
//               title bar's ［受け箱］ with what waits for him
//     folders   marks = 総務部 downloaded (閲覧のみ), 営業部/過去資料 not downloaded and the private
//               folder 営業部/提案前メモ this member reads; other = the same for someone who does not read it
//     extra     1 = chapters 33–38: 営業部/提案書/提案書_A社向け.html shown by a faked document view (a drawn
//               page where main's view would be; window.__acbDocEvent(e) sends a docView:event),
//               a longer change in 「前の版」, and 「探す」 finding 「納期」 inside the visit notes
//               (with chat=live also: 「Web で調べて」 and 「HTML の資料に」 get their replies)
//     video     business-shape = (with chat=live) for a video, not the manual: the trial Skill 「業務の形」
//               (business-shape, not among the three Skills) asks one plain question at a time about the
//               member's work and ends with its list of holes (BUSINESS_SHAPE below)
//
// 今日のフォルダ: the member belongs to 開発部 (not downloaded) and 営業部, so it is in 営業部;
// `createDirectory` makes folders on the fake disk (recorded).
//
// Departments: 営業部 (downloaded), 開発部 (not downloaded on this computer),
// 総務 (read-only for this member). window.__acbLayout lets the Playwright UI
// tests (tests/ui/skill-layout.spec.ts) act as the AI / a teammate and see
// which calls the screen made.
import { createRoot } from 'react-dom/client'
import { markAgentLogNoticeSeen } from '../src/shared/lib/agentLogNotice'
import '../src/i18n'
import '../src/index.css'
import { useAppStore } from '../src/stores/appStore'
import { useAuthStore } from '../src/stores/authStore'
import { AppShell } from '../src/app/AppShell'
import { emitter, installElectronAPI, type ElectronAPI } from './ui/fixtures/electron-api'
import type { AgentInteractionRequest } from '../shared/agent-interaction'
import type { ToolApprovalRequest } from '../shared/ipc-contract'
import { parseChoiceQuestions } from '../shared/choice-prompt'
import { REVIEW_PART_TYPE } from '../shared/review-request'
import { STEER_PART_TYPE } from '../shared/steer'
import { readOnlyMessage } from '../shared/write-access'
import { JOB_PROPOSAL_PART_TYPE } from '../shared/job-proposals'
import { MANUAL_JOB_CANDIDATE, MANUAL_JOB_DEFINITION, MANUAL_JOB_FINGERPRINT } from './ui/fixtures/manual-job'
import { builtinToolDisplay } from '../shared/tool-display'
import { NO_INSIGHTS, type InsightItem, type InsightMarkInput, type InsightsState } from '../shared/insights'
import { insightWords } from '../../shared/core/insight-words'
import { ACCESS_ID, accessRequest, appliedBy } from './ui/fixtures/browser-access'
import { aiDoneStateOf, DECIDE_NONE, nextDecideState } from '../shared/decide-inbox'
import { askedQuestion, questionsWorld, waitingQuestion } from './ui/fixtures/run-questions'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { recordDetailOf } from '../shared/record-details'
import { summaryView } from '../shared/record-views'
import type { RecordSummary } from '../../shared/types/records'
import { recordSwitchesApi } from './ui/fixtures/record-switches'
import { runCommand } from '../src/shared/commands/commands'

const params = new URLSearchParams(location.search)
const featuresParam = (params.get('features') ?? '').split(',')
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const downloadOffline = params.get('download') === 'offline'
try {
  if (params.get('keep') !== '1') localStorage.clear()
  for (const [key, value] of Object.entries(JSON.parse(params.get('seed') ?? '{}') as Record<string, string>)) localStorage.setItem(key, value)
  // ?decide=…: the new 受け箱 (on by default in the app, newInboxSwitch.ts); without it a page that starts empty keeps
  // today's 受け箱, which the older specs were written for (as 使わない chosen).
  // ?decideswitch=off: the member chose 使わない on this PC (やること off still brings the new 受け箱, 「使う記録」).
  if (params.get('decide') && params.get('decideswitch') !== 'off') localStorage.setItem('newInbox:demo', 'on')
  else if (params.get('keep') !== '1') localStorage.setItem('newInbox:demo', 'off')
} catch { /* preview only */ }
// The one-time AI action log notice only with ?notice=1 (it would cover the chat in the other specs).
if (params.get('notice') !== '1') markAgentLogNoticeSeen('u_me')

const MANUAL = params.get('manual') === '1'
const EXTRA = MANUAL && params.get('extra') === '1'
// ?manual=1&chat=live: 「AIへの相談」 answers what the member sends with a fixed reply (liveChat below).
const LIVE = MANUAL && params.get('chat') === 'live'
// ?manual=1&chat=live&video=business-shape: the 「業務の形」 consultation of the FDE video.
const BUSINESS_SHAPE = LIVE && params.get('video') === 'business-shape'
const ROOT = MANUAL ? '/Users/yamada/AI Company Builder/検証A社' : '/Users/demo/会社'
const COMPANY = 'demo'
// A second company (with no departments of its own on disk) for per-company state.
const OTHER_ROOT = MANUAL ? '/Users/yamada/AI Company Builder/検証B社' : '/Users/demo/別会社'
const COMPANIES: Record<string, { name: string; rootPath: string; folderKind?: 'none' }> = {
  [COMPANY]: { name: MANUAL ? '検証A社' : '株式会社デモ', rootPath: ROOT, ...(params.get('kind') === 'none' ? { folderKind: 'none' as const } : {}) },
  other: { name: MANUAL ? '検証B社' : '別会社', rootPath: OTHER_ROOT },
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

type Entry = { name: string; isDirectory: boolean }
const dir = (name: string): Entry => ({ name, isDirectory: true })
const file = (name: string): Entry => ({ name, isDirectory: false })
// ?manual=1: what the manual's pictures show (fictional; manual/README.md).
const MANUAL_DISK: Record<string, Entry[]> = {
  [ROOT]: [dir('営業部'), file('はじめに.md')],
  [`${ROOT}/営業部`]: [dir('下書き'), dir('提案書'), file('営業の進め方.md'), file('訪問メモ_1120.md'), file('訪問メモ_1123.md')],
  [`${ROOT}/営業部/下書き`]: [file('お礼メール_A社.md')],
  [`${ROOT}/営業部/提案書`]: [file('提案書_A社向け.md'), file('提案書_B社向け.md')],
  [OTHER_ROOT]: [file('議事録.md')],
}
const MANUAL_FILES: Record<string, string> = {
  [`${ROOT}/はじめに.md`]: '# 検証A社の共有フォルダ\n\n部署ごとのフォルダに、仕事のファイルを置きます。',
  [`${ROOT}/営業部/営業の進め方.md`]: '# 営業の進め方\n\n毎週月曜の朝会で、今週の訪問先を共有します。',
  [`${ROOT}/営業部/訪問メモ_1120.md`]: '# 訪問メモ 11/20 B社\n\n- 担当：山田\n- 来年度の研修の相談を受けた',
  [`${ROOT}/営業部/訪問メモ_1123.md`]: [
    '# 訪問メモ 11/23 A社',
    '',
    '- 担当：山田',
    '- 先方：購買部の田村さん',
    '- 提案書の内容におおむね賛成',
    '- 見積を来週までに送る',
    '- 納期は3月末を希望',
  ].join('\n'),
  [`${ROOT}/営業部/提案書/提案書_A社向け.md`]: [
    '# A社向け 提案書',
    '',
    '## ねらい',
    '',
    '受発注の手作業を減らし、商談の時間を増やします。',
    '',
    '## 進め方',
    '',
    '1. 今の手順を一緒に書き出す（12月）',
    '2. 試しに一部の部署で使う（1月）',
    '3. 全社で使い始める（3月）',
  ].join('\n'),
  [`${ROOT}/営業部/提案書/提案書_B社向け.md`]: '# B社向け 提案書\n\n研修の進め方の案です。',
  [`${ROOT}/営業部/下書き/お礼メール_A社.md`]: '# A社 田村様へのお礼（下書き）\n\n田村様\n\n本日はお時間をいただき、ありがとうございました。',
  [`${OTHER_ROOT}/議事録.md`]: '# 議事録\n\n検証B社の定例。',
}
const DISK: Record<string, Entry[]> = MANUAL ? MANUAL_DISK : {
  [ROOT]: [{ name: '営業部', isDirectory: true }, { name: '総務', isDirectory: true }, { name: 'README.md', isDirectory: false }],
  [`${ROOT}/営業部`]: [{ name: '提案書', isDirectory: true }, { name: '顧客', isDirectory: true }, { name: '営業の進め方.md', isDirectory: false }, { name: '売上表.md', isDirectory: false }],
  [`${ROOT}/営業部/提案書`]: [{ name: 'A社_提案.md', isDirectory: false }, { name: 'B社_提案.md', isDirectory: false }],
  [`${ROOT}/営業部/顧客`]: [{ name: '一覧.csv', isDirectory: false }],
  [`${ROOT}/総務`]: [{ name: '規程', isDirectory: true }, { name: '備品.md', isDirectory: false }],
  [`${ROOT}/総務/規程`]: [{ name: '就業規則.md', isDirectory: false }],
  [OTHER_ROOT]: [{ name: '議事録.md', isDirectory: false }],
}
const FILES: Record<string, string> = MANUAL ? MANUAL_FILES : {
  [`${ROOT}/総務/備品.md`]: '# 備品\n\nコピー用紙は総務へ。',
  [`${ROOT}/営業部/営業の進め方.md`]: '# 営業の進め方\n\n毎週月曜に共有します。',
  [`${OTHER_ROOT}/議事録.md`]: '# 議事録\n\n別会社の定例。',
  [`${ROOT}/README.md`]: '# 株式会社デモ\n\n会社の共有フォルダです。',
  [`${ROOT}/営業部/提案書/A社_提案.md`]: '# A社 提案\n\nA社への提案の骨子。',
  [`${ROOT}/営業部/提案書/B社_提案.md`]: '# B社 提案\n\nB社への提案の骨子。',
  [`${ROOT}/総務/規程/就業規則.md`]: '# 就業規則\n\n第1条 目的',
  // Lines wider than the editor (in its source view): they scroll inside the editor, never widen the screen.
  [`${ROOT}/営業部/売上表.md`]: [
    '# 売上表',
    '',
    `| 顧客 | ${Array.from({ length: 12 }, (_, i) => `${i + 1}月の売上と前年同月比のメモ`).join(' | ')} |`,
    `|${' --- |'.repeat(13)}`,
    `| A社 | ${Array.from({ length: 12 }, (_, i) => `${(i + 1) * 100}万円（前年比 ${100 + i}%）`).join(' | ')} |`,
    `| 資料 | ${Array.from({ length: 12 }, (_, i) => `https://example.com/sales/2026/${i + 1}/monthly-report.pdf`).join(' | ')} |`,
    '',
    '```',
    `集計式: ${Array.from({ length: 12 }, (_, i) => `month_${i + 1}_sales * rate_${i + 1}`).join(' + ')}`,
    '```',
  ].join('\n'),
}
const listDir = (dir: string) => (DISK[dir] ?? []).map(e => ({ ...e, path: `${dir}/${e.name}` }))
type TreeNode = { name: string; isDirectory: boolean; path: string; children?: TreeNode[] }
const tree = (dir: string, depth: number, max: number): TreeNode[] =>
  listDir(dir).map(e => (e.isDirectory && depth < max ? { ...e, children: tree(e.path, depth + 1, max) } : e))

const DEPARTMENTS = (MANUAL ? [
  { id: 'd_sales', name: '営業部', folder: '営業部', color: '#0ea5e9' },
  { id: 'd_ga', name: '総務部', folder: '総務部', color: '#f59e0b' },
] : [
  { id: 'd_sales', name: '営業部', folder: '営業部', color: '#0ea5e9' },
  { id: 'd_dev', name: '開発部', folder: '開発部', color: '#22c55e' },
  { id: 'd_ga', name: '総務', folder: '総務', color: '#f59e0b' },
]).map((d, i) => ({ ...d, companyId: COMPANY, parentId: null, nameEn: null, icon: 'folder', description: null, sortOrder: i, isActive: true, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z' }))

let excluded = [MANUAL ? '総務部' : '開発部']
const LIST_DEPARTMENT_IDS = params.get('listdepts') === null ? null : params.get('listdepts') === 'none' ? [] : params.get('listdepts')!.split(',')
/** The file a department brings when it is downloaded (sparseSetExclusions). */
const DOWNLOADED_FILE = MANUAL ? '申請書のひな形.md' : '設計.md'

const skill = (folder: string, name: string, description: string) => ({
  id: `${folder}:${name}`, name, description, departmentId: DEPARTMENTS.find(d => d.folder === folder)?.id ?? 'company',
  // As main groups them (skills:list): 全社, else the department's name.
  group: DEPARTMENTS.find(d => d.folder === folder)?.name ?? '全社',
  skillPath: `${ROOT}/${folder}/.claude/skills/${name}`, files: { skillMd: 'SKILL.md' },
})
const SHELF_VERSION = 'abcd1234'.repeat(8)
/** ?kind=none: weekly-report came from the company; release-note is the member's own beside a company one. */
const SHELF_MARKS: Record<string, { state: 'company' | 'clash' | 'editing'; version: string; newer?: { version: string; at: string } }> = MANUAL ? {
  'thank-you-mail': { state: 'company', version: SHELF_VERSION },
} : {
  'weekly-report': { state: 'company', version: SHELF_VERSION },
  'release-note': {
    state: params.get('shelf') === 'editing' ? 'editing' : 'clash', version: SHELF_VERSION,
    // ?newer=1: the company handed out a newer version since the member started (「会社の版が新しくなっています」).
    ...(params.get('newer') === '1' ? { newer: { version: 'ef567890'.repeat(8), at: new Date(2026, 10, 9, 14, 5).toISOString() } } : {}),
  },
}
/** ?outputs=1: what main finds in the Skill that looks like outputs. */
const SHELF_OUTPUTS = ['output/A社への提案書.md', '見積.xlsx']
/** ?request=pending|declined: the member's latest request to publish (「会社に出してほしいと頼む」). */
const SHELF_REQUEST_LAST = params.get('request') === 'pending'
  ? { name: 'x', departmentFolder: null, state: 'pending' as const, requestedAt: new Date(2026, 10, 9, 9, 30).toISOString(), decidedAt: null, reason: null }
  : params.get('request') === 'declined'
    ? { name: 'x', departmentFolder: null, state: 'declined' as const, requestedAt: new Date(2026, 10, 8, 9, 30).toISOString(), decidedAt: new Date(2026, 10, 9, 10, 0).toISOString(), reason: 'いまは使わないため' }
    : undefined
const SKILLS: Record<string, ReturnType<typeof skill>[]> = MANUAL ? {
  '': [skill('', 'thank-you-mail', '訪問のあとのお礼メールを下書きする'), skill('', 'minutes-summary', '会議のメモを議事録にまとめる')],
  営業部: [skill('営業部', 'proposal-outline', '提案書の骨子を作る')],
  総務部: [],
} : {
  '': [skill('', 'weekly-report', '週報をまとめる')],
  営業部: [skill('営業部', 'proposal', '提案書のたたき台を作る')],
  開発部: [skill('開発部', 'release-note', 'リリースノートを書く')],
  総務: [],
}
// ?extra=1 (chapter 38): a Skill 山田さん made for himself, kept on this PC.
// ?mine=ask|share (a company with the shared folder): 営業部's proposal is kept on this PC only (「自分だけ」); `ask`: the member may
// not share it there (［管理する人に頼む］), `share`: they may. &asked=pending|declined|changed: their request.
const MINE = params.get('mine')
if (MINE && !MANUAL) SKILLS['営業部'] = SKILLS['営業部'].map(s => ({ ...s, isPrivate: true }))
const ASKED = params.get('asked')
const SKILL_ASK = ASKED ? { approvalId: 'approval-ask0001', place: '営業部', name: 'proposal', version: 'f'.repeat(64), state: ASKED === 'declined' ? 'sent_back' as const : 'pending' as const, reason: ASKED === 'declined' ? '個人の名前が入っています' : null, at: '2026-12-12T01:00:00Z' } : null
if (EXTRA) SKILLS['営業部'].push({ ...skill('営業部', 'estimate-outline', '訪問メモから見積の骨子を作る'), isPrivate: true } as ReturnType<typeof skill>)

const COMMITS = MANUAL ? [
  { hash: 'c2'.padEnd(40, '0'), hashShort: 'c2000000', message: '提案書の進め方を直しました', author: '山田 太郎', date: '2026-11-19T17:40:00+09:00' },
  { hash: 'c1'.padEnd(40, '0'), hashShort: 'c1000000', message: '提案書を追加しました', author: '佐藤 花子', date: '2026-11-18T09:10:00+09:00' },
] : [
  { hash: 'c2'.padEnd(40, '0'), hashShort: 'c2000000', message: '提案書を更新', author: '田中 太郎', date: '2026-10-22T09:00:00+09:00' },
  { hash: 'c1'.padEnd(40, '0'), hashShort: 'c1000000', message: '顧客一覧を追加', author: '山田 花子', date: '2026-10-21T09:00:00+09:00' },
]

const RECORD_TASK = { id: 'task-aaaaaa1', type: 'task', typeLabel: 'タスク', kind: 'task' as const, thing: 'task' as const, title: 'A社 提案書を仕上げる', summary: '', stateLabel: '進めている', updatedAt: '2026-10-30T10:00:00Z' }
const RECORD_PROJECT = { id: 'project-aaaaaa1', type: 'project', typeLabel: 'プロジェクト', kind: 'bundle' as const, thing: 'bundle' as const, title: '新人研修の見直し', summary: '', stateLabel: '進めている', updatedAt: '2026-10-30T10:00:00Z' }
const RECORD_DECISION = { id: 'decision-bbbbbb1', type: 'decision', typeLabel: '決めたこと', kind: 'decision' as const, thing: 'decision' as const, title: 'A社には150万円で出す', summary: '', stateLabel: '確かめた', updatedAt: '2026-10-30T10:00:00Z' }

// ?manual=1&tasks=manual: 山田さん's やること (chapter 17; the list's own page has more of them).
const taskItem = (id: string, title: string, turn: 'mine' | 'acceptance' | 'ai' | 'others', extra: Record<string, unknown> = {}) => ({
  id, type: 'task', typeLabel: 'やること', title, turn, state: 'todo', version: 1, due: null as string | null, tags: [] as string[], waitingFor: null as string | null,
  personal: false, own: false, actingFor: null, bundle: null as { id: string; title: string; typeLabel?: string } | null, finishedAt: null, stateLabel: null, ...extra,
})
const MANUAL_TASK_ITEMS = (() => {
  const d = new Date()
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const project = { id: 'project-a00001', title: 'A社 研修導入', typeLabel: 'プロジェクト' }
  return [
    taskItem('task-macc01', 'セキュリティのチェックシートを埋める', 'acceptance', { state: 'awaiting_acceptance', due: '2026-11-25' }),
    taskItem('task-mmine1', 'お礼メールを確かめて送る', 'mine', { due: `${today}T17:00`, tags: ['営業'], bundle: project, check: { action: 'complete' } }),
    taskItem('task-mmine2', 'B社 訪問メモをまとめる', 'mine', { due: '2026-11-23T15:00', tags: ['営業'], own: true, personal: true, check: { action: 'complete' } }),
    taskItem('task-mai001', 'C社 日程の候補を探す', 'ai', { state: 'preparing' }),
    taskItem('task-mask01', 'セキュリティ資料を送る', 'others', { state: 'awaiting_acceptance', waitingFor: '高橋さんに頼んだ・引き受け待ち', askedOfOthers: true, bundle: project }),
  ]
})()
const fileChanges = emitter<Array<{ type: string; path: string }>>()
// A file link clicked in a consultation's own window, after main checked it.
const fileRequests = emitter<{ path: string }>()
// The consultation's AI changed the task (records:changed): its version and linked files grow.
const recordsChanged = emitter<{ companyId: string }>()
const openTasksClicks = emitter<{ companyId: string; recordId?: string; questionId?: string; first?: true }>()
// The consultation AI running one of the app's commands here (shared/app-commands.ts), and the answers.
const appCommandRequests = emitter<{ requestId: string; companyId: string; commandId: string; args: unknown }>()
const appCommandAnswers = new Map<string, unknown>()
let taskVersion = 2
// ?work=1: every row's task has a card; ?rows=N rows in the list.
const WORK = params.get('work') === '1'
const ROWS = Math.max(1, Math.min(9, Number(params.get('rows') ?? 3) || 3))
const WORK_ROW_RE = /^task-row00\d$/
const rowTitle = (id: string) => `やること ${Number(id.slice(-1)) + 1}`
let taskFiles = ['営業部/提案書/A社_提案.md']
let cardReads = 0
let finishSync: (() => void) | null = null
/** ?tasks=slow: the task list reads waiting for `answerTasks()`. */
const taskWaiters: Array<() => void> = []
let tasksAnswered = false
/** ?records=off: `turnRecordsOff()` was called (the task list then answers records off). */
let recordsOffNow = false
const calls: Array<{ name: string; args: unknown[] }> = []
const record = (name: string, args: unknown[]) => { calls.push({ name, args }) }

const api: Partial<ElectronAPI> = {
  // 「使う記録」 (?records=…, tests/ui/fixtures/record-switches.ts); absent: no such API (everything shown).
  ...(recordSwitchesApi(params) as Partial<ElectronAPI>),
  // 「使い方」: main would show the page in a view of its own; here it answers why not, so the pane shows it.
  openManual: async (pageId: string, anchor: string | null) => {
    record('openManual', [pageId, anchor])
    return { ok: false, message: `プレビューでは使い方を表示しません（${pageId}）` }
  },
  exportManual: async () => {
    record('exportManual', [])
    return { ok: true, folder: '/Users/member/Downloads/ACB の使い方' }
  },
  getDepartments: async () => ({ success: true, data: DEPARTMENTS }),
  sparseGetExclusions: async () => ({ success: true, enabled: excluded.length > 0, excluded: [...excluded] }) as never,
  sparseSetExclusions: async (_root: string, next: string[]) => {
    record('sparseSetExclusions', [next])
    await sleep(200)
    if (downloadOffline) return { success: false, offline: true, error: 'offline' } as never
    for (const folder of excluded.filter(e => !next.includes(e))) {
      DISK[ROOT].push({ name: folder, isDirectory: true })
      DISK[`${ROOT}/${folder}`] = [{ name: DOWNLOADED_FILE, isDirectory: false }]
      // The checkout writes the files; the company watcher reports them.
      fileChanges.emit([{ type: 'addDir', path: `${ROOT}/${folder}` }, { type: 'add', path: `${ROOT}/${folder}/${DOWNLOADED_FILE}` }])
    }
    excluded = [...next]
    return { success: true, enabled: next.length > 0, excluded: [...next] } as never
  },
  onSparseProgress: () => () => {},
  exists: async (path: string) => path === ROOT || path === OTHER_ROOT || path in DISK || path in FILES,
  // Opening a company registers its folder (the title bar's switch, features/company/reopen.ts).
  registerAllowedRoot: async (folder: string) => { record('registerAllowedRoot', [folder]); return { success: true } },
  openCompanyFolder: async (companyId: string, folder: string) => { record('openCompanyFolder', [companyId, folder]); return { success: true } },
  // 「ブラウザ操作」 ships switched off: the real screen's inbox must never read the plans (agent-browser.md).
  listBrowserPlans: async (companyId: string) => { record('listBrowserPlans', [companyId]); return { ok: true, inbox: { plans: [], unsure: [] } } },
  getCompanies: async () => {
    record('getCompanies', [])
    const count = Number(params.get('companies'))
    if (!count) return undefined as never
    const info = (id: string) => ({ id, name: COMPANIES[id].name, role: 'member', slug: id, ownerId: 'u_owner', repoPath: null, createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z', ...(COMPANIES[id].folderKind ? { folderKind: COMPANIES[id].folderKind } : {}) })
    return { success: true, data: [COMPANY, 'other'].slice(0, count).map(info) }
  },
  getMyDepartments: async () => ({ success: true, departmentIds: MANUAL ? ['d_sales'] : ['d_dev', 'd_sales'] }),
  createDirectory: async (path: string) => {
    record('createDirectory', [path])
    // mkdir -p: every missing level appears in its parent.
    let dir = ROOT
    for (const name of path.slice(ROOT.length + 1).split('/')) {
      const next = `${dir}/${name}`
      if (!(next in DISK)) { (DISK[dir] ??= []).push({ name, isDirectory: true }); DISK[next] = [] }
      dir = next
    }
    return true
  },
  // A folder of the preview's disk is there (「よく使う場所」 asks); anything else is not.
  getStats: async (path: string) => (DISK[path] ? { success: true, data: { isDirectory: true, isFile: false, size: 0, mtime: '2026-12-01T00:00:00Z', ctime: '2026-12-01T00:00:00Z' } } : { success: false }),
  readDirectoryTree: async (dir: string, max?: number) => { record('readDirectoryTree', [dir]); return tree(dir, 0, max ?? 2) },
  readDirectory: async (dir: string) => { record('readDirectory', [dir]); return listDir(dir) },
  readFile: async (path: string) => FILES[path] ?? null,
  // Saving writes the fake disk (the editor's autosave, a tidy saving first).
  writeFile: async (path: string, content: string) => { record('writeFile', [path, content]); FILES[path] = content; return true },
  onAppCommandRequest: appCommandRequests.subscribe,
  answerAppCommand: async (requestId: string, answer: unknown) => { appCommandAnswers.set(requestId, answer) },
  // 探す ⌘K lists the company's files by name (company paths under the folder).
  gitListFiles: async (_root: string, folder: string) => ({ success: true, files: Object.keys(FILES).filter(p => p.startsWith(`${ROOT}/`)).map(p => p.slice(ROOT.length + 1)).filter(p => !folder || p.startsWith(`${folder}/`)) }),
  readFileBinary: async () => null,
  watchCompany: async () => ({ success: true }),
  unwatchCompany: async () => ({ success: true }),
  onFileChanges: fileChanges.subscribe,
  onFileRequestedFromChatWindow: fileRequests.subscribe,
  onFileChange: () => () => {},
  listSkills: async (_root: string, folder: string, _id: string, _name?: string, options?: { force?: boolean }) => {
    record('listSkills', [folder, !!options?.force])
    return { success: true, ...(params.get('kind') === 'none' && !MANUAL ? { ruleClashes: ['tone'] } : {}), skills: (SKILLS[folder] ?? []).map(s => (params.get('kind') !== 'none' ? s : {
      ...s,
      ...(SHELF_MARKS[s.name] ? { shelf: SHELF_MARKS[s.name] } : {}),
      // ?publish=no: the server says this member may not publish a Skill here (so 頼む is offered on their own).
      shelfPublish: params.get('publish') !== 'no',
      ...(SHELF_MARKS[s.name]?.state === 'company' ? {} : { shelfRequest: { offered: params.get('publish') === 'no', ...(SHELF_REQUEST_LAST ? { last: SHELF_REQUEST_LAST } : {}) } }),
      // ?backup=1: 会社の版に戻す kept a copy of the company Skill.
      ...(SHELF_MARKS[s.name]?.state === 'company' && params.get('backup') === '1' ? { shelfBackup: true } : {}),
    })) }
  },
  getWriteAccess: async () => ({ version: 'v1', role: 'member', all: false, scopes: [{ path: '', write: true }, { path: MANUAL ? '総務部' : '総務', write: false }] }),
  onWriteAccessChanged: () => () => {},
  getMyPrivateFolders: async () => ({ success: true, folders: [] }),
  gitGrep: async (_root: string, query: string, folder: string) => {
    record('gitGrep', [query, folder])
    await sleep(100)
    if (EXTRA && query === '納期') {
      return { success: true, results: [
        { file: '営業部/訪問メモ_1123.md', line: 7, text: '- 納期は3月末を希望', column: 2 },
        { file: '営業部/下書き/お礼メール_A社.md', line: 5, text: '3月末の納期に間に合うよう、進め方もご相談させてください。', column: 3 },
      ] }
    }
    if (query === '提案') {
      return { success: true, results: [
        { file: '営業部/提案書/A社_提案.md', line: 3, text: 'A社への提案の骨子', column: 4 },
        { file: '営業部/提案書/A社_提案.md', line: 9, text: '提案価格', column: 0 },
        { file: '営業部/提案書/B社_提案.md', line: 1, text: '# B社 提案', column: 5 },
      ] }
    }
    if (query === 'の') {
      const results = Array.from({ length: 500 }, (_, i) => ({ file: `営業部/顧客/メモ${Math.floor(i / 20)}.md`, line: (i % 20) + 1, text: `${i}番目のメモ`, column: 0 }))
      return { success: true, results, truncated: true }
    }
    return { success: true, results: [] }
  },
  gitLog: async (_root: string, folder: string) => { record('gitLog', [folder]); return { success: true, commits: [...COMMITS] } },
  gitCommitFileDiff: async () => ({ success: true, diff: EXTRA
    ? '@@ -6,6 +6,6 @@\n \n ## 進め方\n \n-1. 今の手順を書き出す（1月）\n-2. 全社で使い始める（4月）\n+1. 今の手順を一緒に書き出す（12月）\n+2. 試しに一部の部署で使う（1月）\n+3. 全社で使い始める（3月）\n'
    : '@@ -1 +1 @@\n-# 提案\n+# A社 提案\n' }),
  // Records (search, the record card, a file's 「つながっているもの」): what the server would answer.
  searchRecords: async (companyId: string, text: string) => {
    record('searchRecords', [companyId, text])
    return text === '提案'
      ? { success: true, available: true, total: 2, records: [RECORD_TASK, RECORD_DECISION] }
      : { success: true, available: true, total: 0, records: [] }
  },
  // The 探す tab's records: the same two, each with its department.
  findRecords: async (companyId: string, text: string) => {
    record('findRecords', [companyId, text])
    return text === '提案'
      ? { success: true, available: true, total: 2, hubs: [], hits: [
        { record: RECORD_TASK, department: '営業部', mine: true },
        { record: { ...RECORD_DECISION, summary: '提案の金額は150万円' }, department: '営業部', mine: false },
      ] }
      : { success: true, available: true, total: 0, hits: [], hubs: [] }
  },
  getRecordCard: async (_companyId: string, recordId: string) => recordId === RECORD_PROJECT.id
    ? { success: true, card: {
      record: RECORD_PROJECT, version: 2, fields: [], history: [], links: [],
      detail: { kind: 'bundle' as const, purpose: null, owner: null, pendingApprovals: [],
        ...(WORK ? {
          groups: [
            { title: 'あなたの番', tasks: Array.from({ length: ROWS }, (_, i) => ({ id: i === 0 ? RECORD_TASK.id : `task-row00${i}`, title: i === 0 ? RECORD_TASK.title : `やること ${i + 1}`, turn: 'あなたの番', due: null })) },
            { title: '終わったこと', tasks: [{ id: 'task-done01', title: '終わったやること', turn: null, due: null }] },
          ], done: 1, total: ROWS + 1,
        } : { groups: [], done: 0, total: 0 }),
        actions: {
        main: { action: 'finish', title: '終える', ends: true, onlySets: false, noteRequired: false, noteOffered: false, args: [] },
        more: [{ action: 'cancel', title: 'やめる', ends: true, onlySets: false, noteRequired: false, noteOffered: true, args: [] }], people: [],
      } },
    } }
    : recordId === RECORD_TASK.id
    ? { success: true, card: {
      record: RECORD_TASK,
      fields: [{ label: '担当', value: '田中 太郎' }, { label: '期限', value: '2026-11-05' }],
      history: [{ at: '2026-10-30T10:00:00+09:00', text: '山田 花子：作りました', ai: false }],
      links: [{ label: '関係するファイル', path: '営業部/提案書/A社_提案.md' }, { label: '決めたこと', record: RECORD_DECISION }],
    } }
    : { success: false, offline: false, notFound: true, error: '見つかりません。消されたか、見られないものです。' },
  // 「記録の一覧」 (features/records-table): the server's answer for やること, already what this member reads.
  // ?meetings=…: 会議 is a kind too, and asked for it the answer is that kind (its rows here are left as for やること).
  getRecordsTablePage: async (_companyId, query) => ({ success: true, available: true,
    kinds: [{ name: 'task', label: 'やること' }, ...(params.has('meetings') ? [{ name: 'meeting', label: '会議' }] : [])],
    kind: params.has('meetings') && query.kind === 'meeting' ? 'meeting' : 'task',
    columns: [{ field: 'assignee', label: '担当', kind: 'person', shown: true }], total: 1, offset: query.offset,
    rows: [{ id: RECORD_TASK.id, title: RECORD_TASK.title, stateLabel: '進めている', finished: false, updatedAt: RECORD_TASK.updatedAt, cells: { assignee: { text: '田中 太郎', sort: '田中 太郎' } } }] }),
  // A task opens in the task card (features/tasks): the same data, with nothing for this member to press.
  getTaskCard: async (_companyId: string, recordId: string) => recordId === RECORD_TASK.id || (WORK && WORK_ROW_RE.test(recordId))
    ? (cardReads++, await sleep(120), { success: true, card: {
      record: { ...RECORD_TASK, ...(recordId === RECORD_TASK.id ? {} : { id: recordId, title: rowTitle(recordId) }), state: 'in_progress', version: recordId === RECORD_TASK.id ? taskVersion : 1, ...(params.get('personal') === '1' ? { personal: true } : {}) }, due: null, tags: [], purpose: null,
      fields: [{ label: '担当', value: '田中 太郎' }],
      roles: { assignee: false, requester: false, okGiver: false, reviewer: false }, names: { assignee: '田中 太郎', requester: null, reviewer: null }, reviewerId: null, assigneeId: 'u-tanaka', self: { id: 'u-me', name: null }, whenDone: null, bundle: null, canSetBundle: false, teamMode: false, origin: null, review: null, actions: params.get('check') === '1' ? [{ action: 'complete', title: '完了', noteRequired: false, args: [], needsOk: false, startFirst: false }] : [], canSetTags: false, canEdit: { title: false, purpose: false }, okLine: null, prepSummary: null, prepared: [],
      files: taskFiles.map(path => ({ path })), localFiles: [], driveFiles: [],
      links: [{ label: '決めたこと', record: RECORD_DECISION }],
      history: [{ at: '2026-10-30T10:00:00+09:00', text: '山田 花子：作りました', ai: false }],
      runs: [], people: [], wait: null, holidays: [], fromIncoming: false,
    } })
    : { success: false, offline: false, notFound: true, error: '見つかりません。消されたか、見られないものです。' },
  getRecordsForFile: async (_companyId: string, companyPath: string) => {
    record('getRecordsForFile', [companyPath])
    return { success: true, available: true, total: companyPath === '営業部/提案書/A社_提案.md' ? 1 : 0, records: companyPath === '営業部/提案書/A社_提案.md' ? [RECORD_TASK] : [] }
  },
  gitSync: async () => {
    record('gitSync', [])
    if (params.get('sync') === 'manual') await new Promise<void>(resolve => { finishSync = resolve })
    else await sleep(150)
    COMMITS.unshift({ hash: 'c3'.padEnd(40, '0'), hashShort: 'c3000000', message: 'チームの変更を取り込み', author: '高橋 美咲', date: '2026-10-23T09:00:00+09:00' })
    return { success: true, message: '同期しました' }
  },
  // The chat panel on the right: no chat server in this preview.
  getChatServerInfo: async () => null,
  getClaudeCodeStatus: async () => ({ available: true, authenticated: true, cliPath: null, version: null, error: null, checkedAt: 0 }),
  getAuthMode: async () => 'claude-code',
  // ?consultations=1: one stored consultation in 「AIへの相談」 (探す ⌘K finds it by its title).
  getChatSessionSummaries: async () => params.get('consultations') === '1'
    ? [{ id: 's_estimate', companyId: COMPANY, title: '見積の相談', createdAt: '2026-11-01T09:00:00Z', updatedAt: '2026-11-01T09:30:00Z', messageCount: 2, sent: true, preview: '' }]
    : [],
  getAgentInteractions: async () => [],
  signOut: async () => { record('signOut', []); return { success: true } },
  // ?features=listoff: the task list turned off (「使う機能」): the small list 「確かめること」.
  // ?tasks=slow: the first answer waits for window.__acbLayout.answerTasks().
  getTaskList: async () => (params.get('tasks') === 'slow' && !tasksAnswered ? await new Promise<void>(resolve => { taskWaiters.push(resolve) }) : undefined, featuresParam.includes('listoff'))
    ? { success: true, data: { available: true, listDepartmentIds: null, features: { taskList: false, meetings: !featuresParam.includes('meetingsoff'), inbox: true, decisions: true, projects: true, afterMeeting: false },
      decisionsToConfirm: [{ id: 'decision-0000aa', title: '値引きは10%まで' }],
      items: [
        { id: 'approval-0000aa', type: 'approval', typeLabel: '承認のお願い', title: '金額の変更', turn: 'mine' as const, state: 'pending', version: 1, due: null, tags: [], waitingFor: null, personal: false, own: false, actingFor: null, bundle: null, finishedAt: null, stateLabel: null },
        { id: 'task-prep0001', type: 'task', typeLabel: 'やること', title: '見積の下書きを確かめる', turn: 'mine' as const, state: 'todo', version: 1, due: null, tags: [], waitingFor: null, personal: false, own: true, actingFor: null, bundle: null, finishedAt: null, stateLabel: null, aiPrepared: true as const },
        { id: 'task-plain001', type: 'task', typeLabel: 'やること', title: 'ふつうのやること', turn: 'mine' as const, state: 'todo', version: 1, due: null, tags: [], waitingFor: null, personal: false, own: true, actingFor: null, bundle: null, finishedAt: null, stateLabel: null },
      ] } }
    : MANUAL && params.get('tasks') === 'manual'
    ? { success: true, data: { available: true, listDepartmentIds: null, me: 'u_me',
      bundleKinds: { core: { type: 'project', name: 'プロジェクト', source: 'core' as const }, departments: [], kinds: [] },
      members: [{ id: 'u_me', name: '山田' }, { id: 'u_takahashi', name: '高橋' }, { id: 'u_sato', name: '佐藤' }],
      items: MANUAL_TASK_ITEMS } }
    : params.get('tasks') === '1' || params.get('tasks') === 'slow'
    // ?listdepts=none|<id>: the admin's 「どの部署で、やることの一覧を使いますか？」 (no longer read on screen since 2026-12-12).
    ? { success: true, data: { available: true, listDepartmentIds: LIST_DEPARTMENT_IDS, items: Array.from({ length: ROWS }, (_, i) => ({
      id: i === 0 ? RECORD_TASK.id : `task-row00${i}`, type: 'task', typeLabel: 'タスク', title: i === 0 ? RECORD_TASK.title : `やること ${i + 1}`, turn: 'mine' as const, state: 'todo', version: i === 0 ? taskVersion : 1, due: null,
      tags: [], waitingFor: null, personal: false, own: true, actingFor: null, bundle: null, finishedAt: null, stateLabel: null,
      ...(params.get('check') === '1' ? { check: { action: 'complete' as const } } : {}),
    })) } }
    // ?meetings=…: records on (no tasks), so 「会議の記録」 may show; ?records=off turns them off once read.
    : { success: true, data: { available: params.has('meetings') && !(params.get('records') === 'off' && recordsOffNow), listDepartmentIds: null, items: [],
      ...(featuresParam.includes('meetingsoff') ? { features: { taskList: true, meetings: false, inbox: true, decisions: true, projects: true, afterMeeting: false } } : {}) } },
  // ?plugin=1: one plugin's left tab (its screen is not loaded here; only the tab strip is looked at).
  // ?plugin=deal (with manual=1): the manual's 法人営業 plugin and its 「案件」 (chapter 31), as plugin-slots-ui.html declares it.
  getPluginScreens: async () => ({ success: true, screens: params.get('plugin') === '1' ? [{
    plugin: { id: 'tv-program', version: '1.0.0' }, label: '番組づくり', uiApp: 2,
    tab: { label: '番組', icon: 'FilmSlate', entry: 'index.html' }, peek: null, recordSections: [], fileActions: [],
  }] : MANUAL && params.get('plugin') === 'deal' ? [{
    plugin: { id: 'corporate-sales', version: '0.1.0' }, label: '法人営業', uiApp: 2,
    tab: { label: '案件', icon: 'Briefcase', entry: 'ui/index.html' }, peek: null, recordSections: [], fileActions: [],
  }] : [] }) as never,
  // ?check=1: the ☑ on a row (the list reads again; this fake's list does not change).
  actOnTask: async (companyId: string, recordId: string, input: unknown) => {
    record('actOnTask', [companyId, recordId, input])
    return { success: true, recordId }
  },
  // ?work=1: 取り消す after an item was done with (the list and the card's ［完了にする］).
  undoTaskAction: async (companyId: string, recordId: string, version: number, expected: number) => {
    record('undoTaskAction', [companyId, recordId, version, expected])
    return { success: true, recordId }
  },
  onPluginsChanged: () => () => {},
  // A company without the shared folder (?kind=none): ?shelf=refused = the server says no;
  // ?outputs=1 = the Skill holds what looks like outputs (main stops until 外して出す).
  publishSkillToCompany: async (_root: string, skillPath: string, expectedVersion: string | null, leaveOutOutputs: boolean) => {
    record('publishSkillToCompany', [skillPath.split('/').pop(), expectedVersion, leaveOutOutputs])
    if (params.get('outputs') === '1' && !leaveOutOutputs) return { success: false as const, outputs: SHELF_OUTPUTS }
    return params.get('shelf') === 'refused' ? { success: false as const, error: 'この Skill・指示を変えられるのは、決められた人だけです。' } : { success: true as const, ...(leaveOutOutputs ? { keptAside: 'all' as const } : {}) }
  },
  editCompanySkillLocally: async (_root: string, skillPath: string) => {
    record('editCompanySkillLocally', [skillPath.split('/').pop()])
    return { success: true }
  },
  // ?restore=later: the company's version was not received just now (offline).
  restoreCompanySkill: async (_root: string, skillPath: string) => {
    record('restoreCompanySkill', [skillPath.split('/').pop()])
    return { success: true as const, companyVersion: params.get('restore') === 'later' ? 'later' as const : 'back' as const }
  },
  requestCompanySkill: async (_root: string, skillPath: string, leaveOutOutputs: boolean) => {
    record('requestCompanySkill', [skillPath.split('/').pop(), leaveOutOutputs])
    if (params.get('outputs') === '1' && !leaveOutOutputs) return { success: false as const, outputs: SHELF_OUTPUTS }
    return { success: true as const, ...(leaveOutOutputs ? { keptAside: 'all' as const } : {}) }
  },
  skillAskState: async () => ({ success: true as const, mayShare: MINE === 'share', place: '営業部', name: 'proposal', ask: SKILL_ASK, changedSince: ASKED === 'changed', askRefusal: params.get('unshown') === '1' ? '文字でないファイル（画像やプログラムなど）が入っているため、確かめる人が画面で中身を読めません（logo.png）。外してから頼むか、Skill を直せる人に置いてもらってください。' : null }),
  askManagerForSkill: async (_root: string, skillPath: string) => {
    record('askManagerForSkill', [skillPath.split('/').pop()])
    return { success: true as const }
  },
  openCompanySkillBackup: async (_root: string, skillPath: string) => {
    record('openCompanySkillBackup', [skillPath.split('/').pop()])
    return { success: true }
  },
  onSkillShelfChanged: () => () => {},
  onNotificationsChanged: () => () => {},
  onRecordsChanged: recordsChanged.subscribe,
  onNotificationsOpenTasks: openTasksClicks.subscribe,
  getCalendarToday: async () => ({ success: true, data: { date: '2026-11-02', timeZone: 'Asia/Tokyo', reason: null, events: featuresParam.includes('listoff')
    ? [{ id: 'ev1', title: '朝会', start: '2026-11-02T00:00:00Z', end: '2026-11-02T00:30:00Z', allDay: false, online: true, hasExternalAttendees: false, attendeeCount: 3 }] : [] } }) as never,
  // Answered even with 会議 off (the server would answer none): the screen must not show them by itself.
  getMeetingArrivals: async () => featuresParam.includes('listoff')
    ? { available: true, items: [{ recordId: 'meeting-0000cc', title: 'A社 定例', version: 2, meetingAt: '2026-11-02T01:00:00Z', status: 'arrived' as const, attendeeCount: 2, by: null, byYou: false, series: false, autoSeries: false, made: null }] }
    : params.get('meetings') === '1'
    ? { available: true, items: [
      { recordId: 'meeting-0000a1', title: '朝会', version: 1, meetingAt: '2026-11-02T00:00:00Z', status: 'read' as const, attendeeCount: 3, by: null, byYou: false, series: true, autoSeries: false, made: { decisions: 1, proposals: 2 } },
      { recordId: 'meeting-0000a2', title: 'A社 定例', version: 1, meetingAt: '2026-11-02T05:00:00Z', status: 'arrived' as const, attendeeCount: 2, by: null, byYou: false, series: false, autoSeries: false, made: null },
      { recordId: 'meeting-0000a3', title: '採用の打ち合わせ', version: 1, meetingAt: '2026-11-01T06:00:00Z', status: 'skipped' as const, attendeeCount: 2, by: null, byYou: true, series: false, autoSeries: false, made: null },
    ] }
    : params.get('meetings') === 'none' ? { available: true, items: [] }
    : { available: false, items: [] },
  // With the task list off the arrived meeting is the inbox's row (its 「議事録が届きました」 notice unread).
  ...(featuresParam.includes('listoff') ? {
    watchNotifications: async () => {},
    onNotificationsChanged: () => () => {},
    getNotificationsState: async () => ({
      available: true, myTurn: { total: 0, items: [] },
      notices: { available: true, unread: 1, items: [{ id: 'n-m', kind: 'minutes_arrived' as const, recordId: 'meeting-0000cc', recordType: 'meeting', recordTitle: 'A社 定例', version: 2, text: '議事録が届きました：「A社 定例」', createdAt: new Date().toISOString(), read: false }] },
    }),
  } : {}),
}
// ?manual=1&tasks=manual: the title bar's ［受け箱］ counts what waits for 山田さん (chapter 17).
if (MANUAL && params.get('tasks') === 'manual') {
  Object.assign(api, {
    watchNotifications: async () => {},
    onNotificationsChanged: () => () => {},
    getNotificationsState: async () => ({
      available: true,
      myTurn: { total: 3, items: MANUAL_TASK_ITEMS.filter(i => i.turn === 'mine' || i.turn === 'acceptance').map(i => ({ id: i.id, type: i.type, title: i.title, state: i.state, due: i.due })) },
      notices: { available: true, unread: 1, items: [{ id: 'n-1', kind: 'request_accepted', recordId: 'task-mask01', recordType: 'task', recordTitle: 'セキュリティ資料を送る', version: 2, text: '高橋さんが「セキュリティ資料を送る」を引き受けました', createdAt: new Date().toISOString(), read: false }] },
    }),
    getCalendarToday: async () => {
      const d = new Date()
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      return { success: true, data: { date: day, timeZone: 'Asia/Tokyo', reason: null, events: [
        { id: 'ev-m', title: 'A社 打ち合わせ', start: `${day}T14:00:00+09:00`, end: `${day}T15:00:00+09:00`, allDay: false, online: true, hasExternalAttendees: true, attendeeCount: 4 },
      ] } } as never
    },
  } satisfies Partial<ElectronAPI>)
}
// ?inbox=1: the real inbox (I1) from a turn and a notice main read (records on, no task list here).
// ?inbox=work: two approvals to work through, the real approval card (its 「承認する」 lands: the request leaves the turn).
// &stop=1: also a scheduled job that stopped (a stop of あなた待ち, which 決めること does not show).
// &more=1: also 「明日が期限」, 「やることができました」 and an overdue notice the server settled (memo 58–59).
// `&set=1`: the member's own AI run prepared a set on the プロジェクト (a record that is not a やること): its 「確かめて送る」
// card stands on that record's card (16段 4回目: 法人営業's work all sits on 案件).
if (params.get('set') === '1') {
  const H = `sha256:${'5'.repeat(64)}`
  Object.assign(api, {
    getPreparedSet: async (_c: string, recordId: string) => (recordId === 'project-aaaaaa1'
      ? { success: true, prepared: { runId: 'run-set1', readiness: 'ready', hash: `sha256:${'6'.repeat(64)}`, slots: [{ slot: 'amount', kind: 'operation', id: 'approval-set001', hash: H, state: 'ready' }], pressing: null } }
      : { success: true, prepared: null }) as never,
    getApproval: async (_c: string, id: string) => ({ success: true, names: { 'u-me': '阿部' }, approval: {
      id, state: 'pending', recordVersion: 1, pluginId: 'p', operation: 'update_deal', operationLabel: '案件の欄を書き換える', systemLabel: '外のサービス',
      recordId: 'project-aaaaaa1', recordTitle: '新人研修の見直し', changes: [{ field: 'amount', label: '金額', before: 1200000, after: 1500000, beforeShown: '1,200,000', afterShown: '1,500,000', changePercent: 25 }],
      create: null, similar: null, basis: { meetingId: null, meetingTitle: null, quote: null }, precedents: { total: 0, items: [] }, materials: [], proposedReason: '', requestedBy: 'u-me', requestedByAi: true,
      approver: null, approverRule: null, approverRuleLabel: null, hash: H, version: 1, createdAt: new Date().toISOString(), viewerMayApprove: true, viewerIsRequester: true, outcome: null,
    } }) as never,
  })
}

// 「人に聞いて続ける」, whichever 受け箱: ?decide=asks (the new one), or ?questions=1 (today's), with their notices in ?inbox=1.
const inboxNotices = emitter<{ companyId: string }>()
let asksChanged = () => {}
const ASKED_AT = new Date().toISOString()
const asks = questionsWorld({ asked: [], waiting: [], ...(params.get('decide') === 'asks' || params.get('questions') === '1' ? {
  asked: [askedQuestion({ sentAt: ASKED_AT })],
  waiting: [waitingQuestion({ recordId: RECORD_TASK.id, workTitle: RECORD_TASK.title, createdAt: ASKED_AT }), waitingQuestion({ id: 'rq-2', recordId: 'task-accept01', workTitle: 'さくら商事 見積の準備', state: 'open', canSend: false, toName: '原 進', sentAt: ASKED_AT })],
} : {}) }, press => { record('runQuestion', [press]); setTimeout(() => { asksChanged(); recordsChanged.emit({ companyId: COMPANY }); inboxNotices.emit({ companyId: COMPANY }) }, 0) })
const questionNotices = () => [...asks.all.asked.map(q => ({ id: `n-${q.id}`, questionId: q.id, text: '佐藤 花さんの AI からの質問です' })),
  ...asks.all.waiting.filter(q => q.state === 'proposed').map(q => ({ id: `n-${q.id}`, questionId: q.id, text: `AI が${q.toName}さんに聞きたいことがあります` }))]
  .map(n => ({ ...n, kind: 'run_question' as const, recordId: '', recordType: '', recordTitle: '', version: 0, createdAt: ASKED_AT, read: false }))
Object.assign(api, { runQuestion: asks.card, myRunQuestions: async () => structuredClone(asks.all) })

const inboxHooks: { noticeAgain?: () => void } = {}
if (params.get('inbox') === '1' || params.get('inbox') === 'work') {
  const notices = inboxNotices
  let read = false
  const approvals = params.get('inbox') === 'work'
    ? [{ id: 'approval-0000aa', title: '金額の変更' }, { id: 'approval-0000bb', title: '値引きの承認' }]
    : [{ id: 'approval-0000aa', title: '金額の変更' }]
  let pending = approvals.map(a => a.id)
  // `&stop=1`: also a scheduled job that stopped (あなた待ち; 決めること never shows it), done by its ［済んだ］.
  const stops = params.get('stop') === '1'
    ? [{ id: 'n-stop', kind: 'job_failed' as const, recordId: '', recordType: '', recordTitle: '', version: 0, text: '自動の仕事「週報のまとめ」で、やることを作れませんでした', createdAt: new Date().toISOString() }]
    : []
  let stopRead = false
  const more = params.get('more') === '1'
    ? [
        { id: 'n-due', kind: 'due_tomorrow' as const, recordId: 'task-due0001', recordType: 'task', recordTitle: '請求書を送る', version: 2, text: '「請求書を送る」は明日（12月3日）が期限です', createdAt: new Date().toISOString() },
        { id: 'n-made', kind: 'from_message' as const, recordId: 'task-made0001', recordType: 'task', recordTitle: '日程の返事をする', version: 1, text: '来た連絡から、やることを作りました：「日程の返事をする」', createdAt: new Date().toISOString() },
        { id: 'n-settled', kind: 'overdue' as const, recordId: 'task-over0001', recordType: 'task', recordTitle: '資料のまとめ', version: 4, text: '「資料のまとめ」が期限（12月1日）を過ぎています', createdAt: new Date().toISOString(), settled: true as const },
      ]
    : []
  // &aichange=1 (or =old, a server before `shown`): an AI change of the member's own AI on a 案件, with its reason (read).
  const aiChange = params.get('aichange')
  if (aiChange) more.push({
    id: 'n-ai', kind: 'ai_changed' as const, recordId: 'deal-aichg001', recordType: 'deal', recordTitle: 'みなと商事 研修導入', version: 5, createdAt: new Date().toISOString(),
    text: aiChange === 'old'
      ? '佐藤さんの AIが「みなと商事 研修導入」を自動で変えました：確度 C（低） → B（中）、次のアクション （なし） → 見積を送る、金額 800000 → 1500000。理由：先方が予算を確保したため'
      : 'AI が「みなと商事 研修導入」を自動で変えました：確度 C（低） → B（中）、次のアクション （なし） → 見積を送る、金額 800,000 → 1,500,000。理由：先方が予算を確保したため',
    aiChange: { pluginId: 'corporate-sales', operationId: 'op-aichg001', undone: false, changed: ['確度', '次のアクション', '金額'], places: ['顧客の台帳'],
      ...(aiChange === 'old' ? {} : { shown: ['確度 C（低） → B（中）', '次のアクション （なし） → 見積を送る', '金額 800,000 → 1,500,000'] }) },
  } as unknown as (typeof more)[number])
  // &tostart=1: the member's AI about to work on a 案件 (`aiToStart`: not begun yet), and one that began.
  if (params.get('tostart') === '1') more.push(
    { id: 'n-soon', kind: 'ai_started' as const, recordId: 'deal-soon0001', recordType: 'deal', recordTitle: 'あおば工業 研修導入', version: 2, createdAt: new Date().toISOString(), text: 'AI が「あおば工業 研修導入」の反映をこれから始めます', aiToStart: true } as unknown as (typeof more)[number],
    { id: 'n-began', kind: 'ai_started' as const, recordId: 'deal-began001', recordType: 'deal', recordTitle: 'ひかり物産 更新', version: 2, createdAt: new Date().toISOString(), text: 'AI が「ひかり物産 更新」の反映を始めました' } as unknown as (typeof more)[number],
  )
  // &siteask=1: 山田さん asked for two sites (「サイトを使えるようにする」); the reader decides on its card.
  let siteAsk = accessRequest([0, 1])
  if (params.get('siteask') === '1') more.push({
    id: 'n-access', kind: 'browser_shape_changed' as const, recordId: '', recordType: '', recordTitle: '', version: 0, createdAt: new Date().toISOString(),
    text: '山田 花さんが、supplies.midori.example ほか1件を AI のブラウザ操作で使いたいと頼んでいます。確かめて決めてください', browserAccess: { requestId: ACCESS_ID, state: 'pending' },
  } as unknown as (typeof more)[number])
  // Looked at already (確認したもの): where it stays put however the list reads it.
  const moreRead = new Set<string>(aiChange ? ['n-ai'] : [])
  // `__acbLayout.noticeAgain()`: another notice about 見積書の確認 (unread) comes while its row is on screen.
  let again: { id: string; read: boolean } | null = null
  inboxHooks.noticeAgain = () => { again = { id: 'n-1b', read: false }; notices.emit({ companyId: COMPANY }) }
  const approvalView = (id: string) => ({
    id, state: pending.includes(id) ? 'pending' : 'approved', recordVersion: 1, pluginId: 'hubspot', operation: 'update_deal',
    operationLabel: '案件の欄を HubSpot に書き戻す', systemLabel: 'HubSpot', recordId: 'deal-preview01', recordTitle: approvals.find(a => a.id === id)?.title ?? '',
    changes: [{ field: 'amount', label: '金額', before: 1200000, after: 1500000, beforeShown: '1,200,000', afterShown: '1,500,000', changePercent: 25 }],
    create: null, similar: null, basis: { meetingId: null, meetingTitle: null, quote: null }, precedents: { total: 0, items: [] }, materials: [],
    proposedReason: '2 拠点の追加導入のため', requestedBy: 'u-yamada', requestedByAi: true, approver: 'u-me', approverRule: 'dept_manager', approverRuleLabel: '部署の管理役',
    hash: `sha256:${'0'.repeat(64)}`, version: 1, createdAt: new Date().toISOString(), viewerMayApprove: pending.includes(id), viewerIsRequester: false,
    outcome: pending.includes(id) ? null : { at: new Date().toISOString(), by: 'u-me', onBehalfOf: null, note: '承認します', resultOperationId: 'op-1' },
  })
  Object.assign(api, {
    getApproval: async (_companyId: string, id: string) => ({ success: true, approval: approvalView(id), names: { 'u-yamada': '山田', 'u-me': '阿部' } }) as never,
    approveApproval: async (companyId: string, id: string) => {
      record('approveApproval', [companyId, id])
      // `&slow=1`: the answer comes a second later (the member may close the card meanwhile).
      if (params.get('slow') === '1') await new Promise(resolve => setTimeout(resolve, 1000))
      pending = pending.filter(p => p !== id)
      setTimeout(() => notices.emit({ companyId }), 0)
      return { success: true, approval: approvalView(id) } as never
    },
    watchNotifications: async () => {},
    decideBrowserAccess: async (_companyId, _requestId, press) => {
      if (press.kind === 'read') return { ok: true, request: siteAsk }
      siteAsk = accessRequest([0, 1], appliedBy('あなた', { state: press.kind === 'approve' ? 'applied' : 'declined' }))
      more.splice(more.findIndex(n => n.id === 'n-access'), 1)
      setTimeout(() => notices.emit({ companyId: COMPANY }), 0)
      return { ok: true, request: siteAsk }
    },
    onNotificationsChanged: notices.subscribe,
    getNotificationsState: async () => ({
      available: true,
      myTurn: { total: pending.length, items: approvals.filter(a => pending.includes(a.id)).map(a => ({ id: a.id, type: 'approval', title: a.title, state: 'pending', due: null })) },
      notices: { available: true, unread: (read ? 0 : 1) + (stopRead ? 0 : stops.length) + more.filter(n => !moreRead.has(n.id)).length, items: [
        { id: 'n-1', kind: 'request_done', recordId: 'task-done0001', recordType: 'task', recordTitle: '見積書の確認', version: 2, text: '佐藤さんが「見積書の確認」を完了にしました', createdAt: new Date().toISOString(), read },
        ...stops.map(n => ({ ...n, read: stopRead })),
        ...more.map(n => ({ ...n, read: moreRead.has(n.id) })),
        ...questionNotices().map(n => ({ ...n, read: moreRead.has(n.id) })),
        ...(again ? [{ id: again.id, kind: 'due_changed' as const, recordId: 'task-done0001', recordType: 'task', recordTitle: '見積書の確認', version: 3, text: '「見積書の確認」の期限が変わりました', createdAt: new Date().toISOString(), read: again.read }] : []),
      ] },
    }),
    markNotificationsRead: async (companyId: string, ids: string[] | 'all') => {
      if (ids === 'all' || ids.includes('n-1')) read = true
      if (again && (ids === 'all' || ids.includes(again.id))) again.read = true
      if (ids === 'all' || ids.includes('n-stop')) stopRead = true
      for (const n of [...more, ...questionNotices()]) if (ids === 'all' || ids.includes(n.id)) moreRead.add(n.id)
      record('markNotificationsRead', [companyId, ids])
      setTimeout(() => notices.emit({ companyId }), 0)
      return { success: true }
    },
  } satisfies Partial<ElectronAPI>)
}
// ?decide=…: what main holds of 「決めること」 (notifications.md "The new 受け箱"), through the app's own reading of an answer.
const decideHooks: { askAgain?: () => void; goOffline?: () => void; holdReads?: (on: boolean) => void } = {}
if (params.get('decide')) {
  const mode = params.get('decide')
  const changed = emitter<{ companyId: string }>()
  const at = new Date().toISOString()
  // ?decide=question: the review's row asks for its meeting, whose own row is in お知らせ; answered, neither asks.
  const ASKING = 'meeting-0000q1'
  let asking = mode === 'question'
  const answeredNow = (name: string, args: unknown[]) => { record(name, args); asking = false; state = read(false); changed.emit({ companyId: COMPANY }) }
  decideHooks.askAgain = () => { asking = true; state = read(false); changed.emit({ companyId: COMPANY }) }
  const SET_DEAL = { key: 'set:run-deal01', recordId: 'deal-sets0001', title: 'みなと商事 研修導入', count: 3 }
  asksChanged = () => { state = read(false); changed.emit({ companyId: COMPANY }) }
  const items = () => mode === 'empty' ? [] : [
    ...(mode === 'question' ? [{ key: 'record:task-review01', kind: 'minutes_proposals', recordId: 'task-review01', recordType: 'task', title: 'B社 商談', at, due: null, ...(asking ? { askMeetingId: ASKING } : {}) }] : []),
    { key: 'record:approval-0000aa', kind: 'approval', recordId: 'approval-0000aa', recordType: 'approval', title: '金額の変更', at, due: null },
    { key: `record:${RECORD_TASK.id}`, kind: 'came_back', back: 'draft_ready', recordId: RECORD_TASK.id, recordType: 'task', title: RECORD_TASK.title, at, due: null, returnKey: 'v:3' },
    { key: 'record:task-accept01', kind: 'asked', recordId: 'task-accept01', recordType: 'task', title: 'セキュリティのチェックシート', at, due: null },
    // `sets`: the member's AI prepared two jobs — 案件の書き込み＋お礼メール on みなと商事 (two approvals of the member's own and a
    // mail draft: one row 「確かめて送る（3件）」), and only a thank-you mail on あおば工業 (no decision of its own: the server's
    // 「案ができました」 row on the 案件). `sets-before`: the same, as a server before sets answered it (each approval its own row,
    // no row for the mail).
    ...(mode === 'sets' || mode === 'sets-before' ? [
      { key: 'record:approval-0000s1', kind: 'approval', recordId: 'approval-0000s1', recordType: 'approval', title: '金額の変更', at, due: null, ...(mode === 'sets' ? { set: SET_DEAL } : {}) },
      { key: 'record:approval-0000s2', kind: 'approval', recordId: 'approval-0000s2', recordType: 'approval', title: '次のアクションの変更', at, due: null, ...(mode === 'sets' ? { set: SET_DEAL } : {}) },
      ...(mode === 'sets' ? [{ key: 'record:deal-mail0001', kind: 'came_back', back: 'draft_ready', recordId: 'deal-mail0001', recordType: 'deal', title: 'あおば工業 研修導入', at, due: null, set: { key: 'set:run-mail01', recordId: 'deal-mail0001', title: 'あおば工業 研修導入', count: 1 } }] : []),
    ] : []),
    // `notice`: also the task inbox=1's notice is about, so お知らせ leaves that row out and opening it here reads it.
    ...(mode === 'notice' ? [{ key: 'record:task-done0001', kind: 'asked', detail: 'review', recordId: 'task-done0001', recordType: 'task', title: '見積書の確認', at, due: null }] : []),
  ]
  // 頼まれごと when the app asks (`?include=handed`, やること off): one with its 期限. ?decide=nohanded: a server that does
  // not know the question (no `handed` in its answer).
  const handedItems = [{ key: 'record:task-handed01', kind: 'asked', detail: 'handed', recordId: 'task-handed01', recordType: 'task', title: '請求書の宛名を直す', at, due: '2026-12-15T17:00' }]
  const read = (handed: boolean) => nextDecideState(DECIDE_NONE, mode === 'old'
    ? { status: 404, json: { code: 'NOT_FOUND' } }
    : handed && mode !== 'nohanded'
      ? { status: 200, json: { data: { available: true, items: [...items(), ...handedItems], total: items().length + 1, coverage: [], checkedAt: at, handed: { total: 1 } } } }
      : { status: 200, json: { data: { available: true, items: items(), total: items().length, coverage: [], checkedAt: at, ...(mode === 'asks' ? { questions: asks.all } : {}) } } }, at)
  let state = read(false)
  let holding = false
  const held: Array<() => void> = []
  decideHooks.holdReads = on => { holding = on; if (!on) held.splice(0).forEach(r => r()) }
  decideHooks.goOffline = () => { state = nextDecideState(state, null, new Date().toISOString()); changed.emit({ companyId: COMPANY }) }
  // 「AI が済ませたもの」 (decide-list.md): ?aidone=old = a server that has 決めること but not it yet (404 NOT_FOUND).
  const aiDoneItems = [
    { key: 'record:interaction-ad0001', recordId: 'interaction-ad0001', title: '年末のお知らせ', why: 'set_aside', at, version: 2, putBack: 'take_up' },
    { key: 'record:interaction-ad0002', recordId: 'interaction-ad0002', title: 'ご注文ありがとうございました', why: 'no_reply', at, version: 2, putBack: 'needs_reply' },
    { key: 'record:interaction-ad0003', recordId: 'interaction-ad0003', title: 'ノートPC 比較ナビ', why: 'bulk', at, version: 1, putBack: 'take_up' },
    // A put-back this app does not know (a newer server's): the row shows without a button.
    { key: 'record:interaction-ad0004', recordId: 'interaction-ad0004', title: 'セミナーのご案内', why: 'no_reply', at, version: 3, putBack: 'something_newer' },
  ]
  // 「返事が要る」 made: the 返事のお願い its ［取り消す］ drops.
  const NEEDS_REPLY_MADE = 'reply_request-ad0002'
  const aiDoneRead = () => aiDoneStateOf(params.get('aidone') === 'old' || mode === 'old'
    ? { status: 404, json: { code: 'NOT_FOUND' } }
    : { status: 200, json: { data: { available: true, items: aiDoneItems, total: aiDoneItems.length, days: 7, checkedAt: at } } })
  // ?outside=1: the member's outside works (usability memo 67) — one the AI is on, one for a person, one finished.
  const outsideWorks = params.get('outside') ? [
    { id: 'ow-moving01', label: '返事の下書き', subject: 'T-101', state: 'open', status: '読んでから下書きを作ります', startedBy: 'event' as const, updatedAt: at, closable: false },
    { id: 'ow-person01', label: '返事の下書き', subject: 'T-102', state: 'needs_person', status: 'AI が途中で止まりました。人が確かめてください', startedBy: 'event' as const, updatedAt: at, closable: true },
    { id: 'ow-closed01', label: '返事の下書き', subject: 'T-103', state: 'closed', status: '片付けました', startedBy: 'event' as const, updatedAt: at, closable: false },
  ] : []
  const actOnTask = api.actOnTask
  const DEAL = { id: 'deal-bsha0001', title: 'B社 研修導入', typeLabel: '案件' }
  const readCard = api.getRecordCard!
  if (mode === 'question') Object.assign(api, {
    getTaskList: async () => ({ success: true, data: { available: true, listDepartmentIds: null,
      // 案件 is this company's kind and プロジェクト is turned off: no word on screen may say プロジェクト.
      bundleKinds: { core: { type: 'project', name: 'プロジェクト', source: 'core' }, departments: [], kinds: [{ type: 'deal', name: '案件', source: 'plugin' }], coreOff: true },
      items: asking ? [{ id: ASKING, type: 'meeting', typeLabel: '会議', title: 'B社 商談', turn: 'mine', state: 'read', version: 2, due: null, tags: [], waitingFor: null, personal: false, own: true, actingFor: null, bundle: null, finishedAt: null, stateLabel: null,
        needsBundle: true, bundleGroup: { key: 'g', label: 'B社' }, suggestedBundle: { id: DEAL.id, title: DEAL.title } }] : [] } }) as never,
    getMeetingArrivals: async () => ({ available: true, items: [{ recordId: ASKING, title: 'B社 商談', version: 2, meetingAt: at, status: 'read', attendeeCount: 2, by: null, byYou: false, series: false, autoSeries: false, made: { decisions: 0, proposals: 2 } }] }),
    getMeetingBundleQuestion: async () => ({ success: true, title: 'B社 商談', canChoose: asking, noBundle: false, suggested: DEAL, likely: [DEAL] }),
    getBundleChoices: async () => ({ success: true, bundles: [DEAL] }),
    getViewers: async () => ({ success: true, answer: { records: { [DEAL.id]: { kind: 'department', text: '営業部のみんな', count: 6 } }, files: {} } }) as never,
    linkMinutesBundle: async (...args) => { answeredNow('linkMinutesBundle', args); return { success: true } },
    refreshNotifications: async companyId => api.getNotificationsState!(companyId),
    // The approval of ?inbox=1 (あなた待ち) was prepared for this meeting: 「次に確かめるもの」 on its card once answered.
    getRecordCard: async (companyId, id) => {
      if (id !== ASKING) return readCard(companyId, id)
      const rec = (id: string, type: string, title: string, state: string): RecordSummary =>
        ({ id, type, typeVersion: 1, title, summary: '', path: null, state, fields: { assignee: 'u_me' }, version: 2, updatedAt: at })
      const view = (r: RecordSummary) => summaryView(r, coreTypeDefinitions().find(d => d.name === r.type))
      const meeting = rec(ASKING, 'meeting', 'B社 商談', 'read')
      return { success: true, card: { record: view(meeting), version: 2, detail: recordDetailOf(meeting, { u_me: '山田' }, 'u_me') ?? undefined, fields: [], history: [],
        links: [{ label: '会議', record: view(rec('approval-0000aa', 'approval', '金額の変更', 'pending')) }] } }
    },
    declineMinutesBundle: async (...args) => { answeredNow('declineMinutesBundle', args); return { success: true } },
  } satisfies Partial<ElectronAPI>)
  Object.assign(api, {
    ...(params.get('outside') ? { getMyOutsideWorks: async () => ({ success: true as const, works: outsideWorks }) } : {}),
    watchDecide: async (companyId: string | null, handed?: boolean) => {
      record('watchDecide', handed ? [companyId, handed] : [companyId])
      if (companyId) state = read(handed === true)
    },
    getDecideState: async () => { if (holding) await new Promise<void>(r => held.push(r)); return state },
    onDecideChanged: changed.subscribe,
    getDecideAiDone: async (companyId: string) => { record('getDecideAiDone', [companyId]); return aiDoneRead() },
    // 「自動で進める」 as main reads it (`autorun=off`: off), for what 「やることに戻す」 says.
    getAutoTurnSettings: async () => ({ enabled: params.get('autorun') !== 'off', dailyLimit: 20, stopAfterFailures: 3 }),
    // 「連絡」1枚 asked for by id (decide-inbox.spec.ts: ［連絡を開く］ opens that contact).
    getContact: async (_companyId: string, id: string) => { record('getContact', [id]); return { success: false as const, gone: true as const } },
    markNeedsReply: async (companyId: string, recordId: string, expectedVersion: number) => {
      record('markNeedsReply', [companyId, recordId, expectedVersion])
      const i = aiDoneItems.findIndex(x => x.recordId === recordId)
      if (i < 0) return { success: false as const, offline: false, code: 'ALREADY_MADE', error: 'もうできています', replyRequestId: NEEDS_REPLY_MADE }
      aiDoneItems.splice(i, 1)
      return { success: true as const, result: { interactionId: recordId, replyRequestId: NEEDS_REPLY_MADE, state: 'preparing' as const, version: 1 } }
    },
    actOnTask: async (companyId: string, recordId: string, input: Parameters<ElectronAPI['actOnTask']>[2]) => {
      if (recordId === NEEDS_REPLY_MADE) {
        record('actOnTask', [companyId, recordId, input])
        // The undo takes a moment: the list's other buttons wait for it.
        await new Promise(r => setTimeout(r, 400))
        return { success: true as const, recordId }
      }
      const i = aiDoneItems.findIndex(x => x.recordId === recordId)
      if (i < 0) return actOnTask ? actOnTask(companyId, recordId, input) : { success: false as const, offline: false, code: null, error: 'preview' }
      record('actOnTask', [companyId, recordId, input])
      aiDoneItems.splice(i, 1)
      return { success: true as const, recordId }
    },
  } satisfies Partial<ElectronAPI>)
}
// ?insights=…: what main holds of 気づき (notifications.md "気づき in the app"), words built by the server's own copy.
if (params.get('insights')) {
  const mode = params.get('insights')
  const changed = emitter<{ companyId: string }>()
  const at = (kind: InsightItem['kind'], recordId: string, head: boolean, evidence: InsightItem['evidence'], data: { title: string; person?: string }): InsightItem => {
    const base = { key: `${kind}:${recordId}:v2`, kind, recordId, recordType: kind === 'reply_overdue' ? 'reply_request' : 'task', since: '2026-11-20T10:00', evidence, head }
    return { ...base, words: insightWords(base, data) }
  }
  const all: InsightItem[] = [
    at('reply_overdue', 'task-prep0001', true, { waitedSince: '2026-11-20T10:00', waitUntil: '2026-11-25', businessDays: 3, noticedAt: '2026-11-25T09:00' }, { title: '見積の下書きを確かめる', person: '佐藤' }),
    at('nudge_draft_waiting', 'reply_request-draft0001', true, { draftId: 'outbound_message-draft01', draftAt: '2026-11-26T11:00' }, { title: '見積もりの確認', person: '佐藤' }),
    at('asked_not_accepted', 'task-asked0001', true, { askedAt: '2026-11-24T10:00', businessDays: 3, assignee: 'u_takahashi' }, { title: '研修資料の確認', person: '高橋' }),
    at('asked_overdue', 'task-asked0002', mode === 'many', { due: '2026-11-26', assignee: 'u-nakamura' }, { title: '議事録のまとめ', person: '中村' }),
    ...(mode === 'many' ? [at('asked_overdue', 'task-asked0003', true, { due: '2026-11-27', assignee: 'u-tanaka' }, { title: '請求書の確認', person: '田中' })] : []),
  ]
  let items = mode === 'offline' || mode === 'one' ? all.slice(0, 1) : mode?.startsWith('empty') || mode === 'unchecked' ? [] : all
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  const insightsState = (): InsightsState => mode === 'off'
    ? NO_INSIGHTS
    : { available: true, checkedAt: mode === 'unchecked' ? '' : `${today}T${mode === 'offline' || mode === 'empty-offline' ? '14:05' : '14:30'}`, coverage: [], items, pending: 0, mutedKinds: [], watching: mode === 'empty-none-watched' ? [] : ['nudge_draft_waiting', 'reply_overdue', 'asked_overdue', 'asked_not_accepted'], unreached: mode === 'offline' || mode === 'empty-offline' || mode === 'unchecked' }
  Object.assign(api, {
    getInsightsState: async (companyId: string) => { record('getInsightsState', [companyId]); return insightsState() },
    refreshInsights: async (companyId: string) => { record('refreshInsights', [companyId]); return insightsState() },
    onInsightsChanged: changed.subscribe,
    // ?insights=title: the nudge's record is read for its title (the screen has not read it); recorded.
    ...(mode === 'title' ? { getRecordCard: async (companyId: string, recordId: string) => {
      record('getRecordCard', [companyId, recordId])
      return { success: true, card: { record: { ...RECORD_TASK, id: recordId, title: '見積の下書きを確かめる' } } } as never
    } } : {}),
    // The draft's card opened from a 気づき: read and recorded (its contents are the mail card's own page, mail-draft-card-ui).
    getOutboundMail: async (companyId: string, messageId: string) => {
      record('getOutboundMail', [companyId, messageId])
      return { success: false, offline: false, code: null, error: '（見本）下書きの中身はここでは読みません。' }
    },
    markInsight: async (companyId: string, key: string, input: InsightMarkInput) => {
      record('markInsight', [companyId, key, input])
      if (input.mark !== 'acted') items = items.filter(i => i.key !== key)
      return { success: true, state: insightsState() }
    },
  } satisfies Partial<ElectronAPI>)
}
// ?tomari=1: main's gate offers とまり (its conversation id; nothing remembered, no 「頼んだこと」): its box sits at the top
// of 受け箱 whether 「気づきを出す」 is on or off.
if (params.get('tomari') === '1') {
  Object.assign(api, {
    openTomari: async (companyId: string) => ({ offered: true as const, conversationId: `tomari-preview-${companyId}` }),
    getTomariSession: async (companyId: string, conversationId: string) => ({
      id: conversationId, companyId, title: 'とまり', titleAutoGenerated: false, createdAt: '2026-11-20T00:00:00.000Z', updatedAt: '2026-11-20T00:01:00.000Z', revision: 1,
      messages: [
        { id: 'tp1', role: 'user' as const, content: '今日の予定を教えて', timestamp: '2026-11-20T00:00:00.000Z' },
        { id: 'tp2', role: 'assistant' as const, content: '10時から A社との打ち合わせがあります。', timestamp: '2026-11-20T00:01:00.000Z' },
      ],
    }),
    // The box's microphone: no voice input here.
    voiceInput: {
      capabilities: async () => ({ available: false, reason: '', retryable: false }),
      devices: async () => ({ ok: true, devices: [] }),
      start: async () => {}, stop: async () => {}, cancel: async () => {},
      onEvent: () => () => {}, onLevel: () => () => {}, onState: () => () => {},
    } as never,
  } satisfies Partial<ElectronAPI>)
}
// ?manual=1&chat=live: what 「AIへの相談」 answers (the manual's chapters 6–9). A request opens a
// reply stream; its words choose the fixed reply (LIVE_REPLIES), which may stay open (the AI still
// working, a question or a confirmation waiting) until the picture is taken.
const liveQuestions = emitter<AgentInteractionRequest>()
const liveApprovals = emitter<ToolApprovalRequest>()
const LIVE_PAST = [
  { id: 'past-visit', title: '訪問メモの整理', minutesAgo: 60 * 26, preview: '今週の訪問メモを、会社ごとに1つの表にまとめました。' },
  { id: 'past-outline', title: 'B社 研修の提案の骨子', minutesAgo: 60 * 50, preview: '研修の提案の骨子を、ねらい・進め方・費用の順に作りました。' },
  { id: 'past-estimate', title: '見積の進め方の相談', minutesAgo: 60 * 75, preview: '見積は、前回の単価をもとに、数量だけ変えるのがよさそうです。' },
].map(p => {
  const at = new Date(Date.now() - p.minutesAgo * 60_000).toISOString()
  return { id: p.id, companyId: COMPANY, title: p.title, createdAt: at, updatedAt: at, messageCount: 4, sent: true, preview: p.preview }
})
type LiveStep = { chunk: unknown } | { wait: number } | { write: string } | { ask: unknown[] } | { approve: ToolApprovalRequest['toolInput'] } | { end: true }
// The Skill line the real stream carries (shared/tool-display.ts), so the manual's picture cannot drift from it.
const SKILL_LINE = builtinToolDisplay('Skill')!
// What main puts on a tool call (its plain-Japanese line with a company-relative path).
const line = (label: string, running: string, detail: string) => ({ acb: { display: { label, running, many: `${label}（{n} 回）`, detail } } })
const READ = (id: string, path: string): LiveStep[] => [
  { chunk: { type: 'tool-input-available', toolCallId: id, toolName: 'Read', dynamic: true, providerExecuted: true, input: { file_path: `${ROOT}/${path}` }, providerMetadata: line('ファイルを読みました', 'ファイルを読んでいます', path) } },
  { wait: 80 },
  { chunk: { type: 'tool-output-available', toolCallId: id, dynamic: true, providerExecuted: true, output: 'ok' } },
]
const WRITE = (id: string, path: string): LiveStep[] => [
  { chunk: { type: 'tool-input-available', toolCallId: id, toolName: 'Write', dynamic: true, providerExecuted: true, input: { file_path: `${ROOT}/${path}` }, providerMetadata: line('ファイルに書きました', 'ファイルに書いています', path) } },
  { wait: 80 },
  { write: path },
  { chunk: { type: 'tool-output-available', toolCallId: id, dynamic: true, providerExecuted: true, output: 'ok' } },
]
const SAY = (id: string, text: string): LiveStep[] => [
  { chunk: { type: 'text-start', id } }, { chunk: { type: 'text-delta', id, delta: text } }, { chunk: { type: 'text-end', id } },
]
const THANKS = '営業部/下書き/お礼メール_A社.md'
/** What the AI's files hold once written. */
const LIVE_WRITTEN: Record<string, string> = {
  '営業部/提案書/提案書_A社向け.html': '<!doctype html>\n<html lang="ja"><head><meta charset="utf-8"><title>A社向け ご提案</title></head>\n<body><h1>受発注の手作業を減らし、商談の時間を増やす</h1></body></html>\n',
  [THANKS]: [
    '件名：本日のお打ち合わせのお礼',
    '',
    'A社 購買部',
    '田村様',
    '',
    '本日はお忙しいところ、お時間をいただきありがとうございました。',
    'ご提案の内容におおむねご賛同いただき、大変うれしく思います。',
    '',
    'お話しいただいたとおり、見積を来週までにお送りいたします。',
    '3月末の納期に間に合うよう、進め方もあわせてご相談させてください。',
    '',
    '引き続きどうぞよろしくお願いいたします。',
    '',
    '検証A社 営業部',
    '山田 太郎',
  ].join('\n'),
  '営業部/提案書/提案書_A社向け_骨子.md': '# A社向け 提案書（骨子）\n\n## ねらい\n\n## 進め方\n\n## 費用\n',
}
const MEMO = '営業部/訪問メモ_1123.md'
const PROPOSAL_HTML = '営業部/提案書/提案書_A社向け.html'
/** An app tool's line (what main puts on it), its call and its answer. */
const APP_TOOL = (id: string, toolName: string, label: string, running: string, detail: string): LiveStep[] => [
  { chunk: { type: 'tool-input-available', toolCallId: id, toolName, dynamic: true, providerExecuted: true, input: {}, providerMetadata: line(label, running, detail) } },
  { wait: 80 },
  { chunk: { type: 'tool-output-available', toolCallId: id, dynamic: true, providerExecuted: true, output: 'ok' } },
]
// ?video=business-shape: the trial Skill 「業務の形」 as a new hire — one plain question at a time
// about the latest case, then the holes it found (fictional; the Skill is not in this repository).
const BUSINESS_SHAPE_REPLIES: Array<{ when: RegExp; steps: LiveStep[] }> = [
  { when: /業務の形/, steps: [
    { chunk: { type: 'tool-input-available', toolCallId: 's1', toolName: 'Skill', dynamic: true, providerExecuted: true, input: { skill: 'business-shape' }, providerMetadata: line(SKILL_LINE.label, SKILL_LINE.running, 'business-shape') } },
    { chunk: { type: 'tool-output-available', toolCallId: 's1', dynamic: true, providerExecuted: true, output: 'ok' } },
    ...SAY('t1', '新人のつもりで、1つずつ聞きます。\n\n**最近の1件で、最初に何をしましたか？**'),
    { end: true },
  ] },
  { when: /数量と納期/, steps: [
    ...SAY('t1', 'ありがとうございます。\n\n**そのあと、何をしましたか？**'),
    { end: true },
  ] },
  { when: /単価を写しました/, steps: [
    ...SAY('t1', [
      'ここまでで、形にするときの穴が見えてきました。',
      '',
      '**穴の一覧**',
      '1. 数量と納期のメモが、山田さんのノートにしかない（ほかの人は見られない）',
      '2. どの「前回の見積」を開くかが決まっていない',
      '3. 値引きしてよい範囲を、だれが決めるかがわからない',
      '',
      '続けて、見積を送ったあとのことを聞いてもいいですか？',
    ].join('\n')),
    { end: true },
  ] },
]
const LIVE_REPLIES: Array<{ when: RegExp; steps: LiveStep[] }> = [
  ...(BUSINESS_SHAPE ? BUSINESS_SHAPE_REPLIES : []),
  // Chapter 37: the AI looks on the web, in a department this PC has not downloaded and in an earlier consultation.
  ...(EXTRA ? [{ when: /Web で調べて/, steps: [
    ...APP_TOOL('web1', 'mcp__acb_web__web_research', 'Webで調べました', 'Webで調べています', '研修業界の最近の動き'),
    ...APP_TOOL('cf1', 'mcp__acb_company_files__company_read_file', '会社のファイルを読みました', '会社のファイルを読んでいます', '総務部/取引先一覧.md'),
    ...APP_TOOL('cs1', 'mcp__acb_consultations__search_consultations', '過去の相談を探しました', '過去の相談を探しています', 'B社 研修'),
    ...SAY('t1', [
      '調べた内容をまとめます。',
      '',
      '**研修業界の最近の動き（Web）**',
      '- 社内研修を、オンラインと集合を組み合わせて行う会社が増えています。',
      '- 研修の効果を、半年後の行動の変化で確かめる動きがあります。',
      '',
      '出どころ：[研修市場の調査（example.org）](https://example.org/research) ／ [人材育成の白書（example.net）](https://example.net/whitepaper)',
      '',
      '**会社の資料**：総務部の「取引先一覧」では、A社とのお付き合いは3年目です。',
      '',
      '**前の相談**：「B社 研修の提案の骨子」の進め方（ねらい → 進め方 → 費用）が、A社にも使えそうです。',
    ].join('\n')),
    { end: true as const },
  ] }] : []),
  // Chapter 36: an HTML document the AI writes (its line offers ［見る］).
  ...(EXTRA ? [{ when: /HTML の資料に/, steps: [
    ...READ('r1', '営業部/提案書/提案書_A社向け.md'), ...WRITE('w1', PROPOSAL_HTML),
    ...SAY('t1', '提案書を、お客さまに見せる HTML の資料にしました。「営業部/提案書/提案書_A社向け.html」です。上の［見る］で開けます。'),
    { end: true as const },
  ] }] : []),
  // A やること the AI makes (chapter 18): the record tool's line and what the tool told it to say.
  { when: /やることに入れて/, steps: [
    { chunk: { type: 'tool-input-available', toolCallId: 'c1', toolName: 'mcp__acb_records__records_create', dynamic: true, providerExecuted: true, input: { type: 'task', title: '見積を直す' }, providerMetadata: line('記録を作りました', '記録を作っています', 'タスク「見積を直す」') } },
    { wait: 80 },
    { chunk: { type: 'tool-output-available', toolCallId: 'c1', dynamic: true, providerExecuted: true, output: 'ok' } },
    ...SAY('t1', '「見積を直す」を、あなただけに見えるやることに入れました（期限：11/23（月）15:00）。部署に出すときは、やることのカードの［部署に出す］から出してください。'),
    { end: true },
  ] },
  // The third day with the same Skill (chapter 26): the work, then the one question about a time job.
  { when: /^\/weekly-report/, steps: [
    { chunk: { type: 'tool-input-available', toolCallId: 's1', toolName: 'Skill', dynamic: true, providerExecuted: true, input: { skill: 'weekly-report' }, providerMetadata: line('スキルを使いました', 'スキルを使っています', 'weekly-report') } },
    { chunk: { type: 'tool-output-available', toolCallId: 's1', dynamic: true, providerExecuted: true, output: 'ok' } },
    ...READ('r1', MEMO), ...WRITE('w1', '営業部/週報/週報_1120.md'),
    ...SAY('t1', '今週の訪問メモから、週報を「営業部/週報/週報_1120.md」にまとめました。\n\nこの仕事は、これまでにも何度か同じように頼まれています。毎週（または毎日・毎月）同じ時間に、自動の仕事としてやりましょうか？'),
    { end: true },
  ] },
  // 「はい」 to it (chapter 26): the proposal card (the server's candidate, read by the card itself).
  { when: /毎週月曜の朝9時/, steps: [
    ...SAY('t1', '毎週月曜の 9:00 に、新しい訪問メモがあるときだけ週報をまとめる案を作りました。内容を確かめて、よければ［これで管理者に出す］を押してください。'),
    { chunk: { type: JOB_PROPOSAL_PART_TYPE, id: 'job-proposal-1', data: { id: 'jp-card-1', companyId: COMPANY, conversationId: null, candidateId: MANUAL_JOB_CANDIDATE, at: new Date().toISOString() } } },
    { end: true },
  ] },
  // A Skill chosen with 「/」 (chapter 14).
  { when: /^\/thank-you-mail/, steps: [
    { chunk: { type: 'tool-input-available', toolCallId: 's1', toolName: 'Skill', dynamic: true, providerExecuted: true, input: { skill: 'thank-you-mail' }, providerMetadata: line(SKILL_LINE.label, SKILL_LINE.running, 'thank-you-mail') } },
    { chunk: { type: 'tool-output-available', toolCallId: 's1', dynamic: true, providerExecuted: true, output: 'ok' } },
    ...READ('r1', MEMO), ...WRITE('w1', THANKS),
    ...SAY('t1', '「thank-you-mail」の手順どおりに、お礼メールの下書きを「営業部/下書き/お礼メール_A社.md」に作りました。件名、お礼、次の約束（見積を来週お送りすること）の順に書いています。'),
    { end: true },
  ] },
  // The first request (chapter 11): read the visit notes, write the draft.
  { when: /お礼メールの下書き/, steps: [
    ...READ('r1', MEMO), ...WRITE('w1', THANKS),
    ...SAY('t1', 'お礼メールの下書きを「営業部/下書き/お礼メール_A社.md」に作りました。見積を来週お送りすることと、3月末の納期に向けて進めることにもふれています。'),
    { end: true },
  ] },
  // Still working (chapter 12: an instruction added meanwhile).
  { when: /見積の下書き/, steps: [
    ...SAY('t0', '訪問メモと提案書を見てから、見積の下書きを作ります。'),
    ...READ('r1', MEMO),
    { chunk: { type: 'tool-input-available', toolCallId: 'r2', toolName: 'Read', dynamic: true, providerExecuted: true, input: { file_path: `${ROOT}/営業部/提案書/提案書_A社向け.md` }, providerMetadata: line('ファイルを読みました', 'ファイルを読んでいます', '営業部/提案書/提案書_A社向け.md') } },
  ] },
  // A choice question (chapter 13).
  { when: /書き直して/, steps: [
    ...SAY('t0', 'お礼メールを書き直す前に、1つ確かめさせてください。'),
    { chunk: { type: 'tool-input-available', toolCallId: 'q1', toolName: 'AskUserQuestion', dynamic: true, providerExecuted: true, input: {} } },
    { ask: [{ question: 'お礼メールの宛名はどれにしますか？', header: '宛名', multiSelect: false, options: [
      { label: '田村様', description: '訪問でお会いした購買部の田村さんだけに送ります' },
      { label: '購買部の皆さま', description: '購買部の方々にまとめてお送りします' },
    ] }] },
  ] },
  // A command the app asks about first (chapter 13): deleting a file.
  { when: /消して/, steps: [
    ...SAY('t0', '古い下書きを消します。'),
    { chunk: { type: 'tool-input-available', toolCallId: 'b1', toolName: 'Bash', dynamic: true, providerExecuted: true, input: { command: 'rm "営業部/下書き/お礼メール_A社_古い版.md"', description: '古い下書きを消す' } } },
    { approve: { command: 'rm "営業部/下書き/お礼メール_A社_古い版.md"' } },
  ] },
  // A write into a folder this member only reads (chapter 13): refused before it runs.
  { when: /総務部/, steps: [
    { chunk: { type: 'tool-input-available', toolCallId: 'w1', toolName: 'Write', dynamic: true, providerExecuted: true, input: { file_path: `${ROOT}/総務部/お礼メールの書き方.md` }, providerMetadata: line('ファイルに書きました', 'ファイルに書いています', '総務部/お礼メールの書き方.md') } },
    { chunk: { type: 'tool-output-error', toolCallId: 'w1', dynamic: true, providerExecuted: true, errorText: readOnlyMessage('総務部') } },
    ...SAY('t1', '総務部のフォルダは閲覧のみのため、保存できませんでした。かわりに「営業部/下書き/お礼メールの書き方.md」に保存してもよいですか？'),
    { end: true },
  ] },
  // A review request (chapter 13).
  { when: /確認をお願い/, steps: [
    ...READ('r1', MEMO), ...WRITE('w1', '営業部/提案書/提案書_A社向け_骨子.md'),
    ...SAY('t1', '提案書の骨子を作りました。中身を見て、このまま進めてよいか教えてください。'),
    { chunk: { type: REVIEW_PART_TYPE, id: 'review-1', data: { id: 'rv1', title: 'A社向け 提案書の骨子', files: ['営業部/提案書/提案書_A社向け_骨子.md'], points: ['3つの進め方の順番', '費用の書き方'] } } },
    { end: true },
  ] },
]
const liveEncoder = new TextEncoder()
let liveStream: ReadableStreamDefaultController<Uint8Array> | null = null
let liveSteers = 0
const livePut = (chunk: unknown) => liveStream?.enqueue(liveEncoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
function lastUserText(body: Record<string, unknown> | null): string {
  const messages = (body?.messages ?? []) as Array<{ role?: string; parts?: Array<{ type?: string; text?: string }> }>
  const last = [...messages].reverse().find(m => m.role === 'user')
  return (last?.parts ?? []).filter(p => p.type === 'text').map(p => p.text ?? '').join('')
}
async function playLive(steps: LiveStep[], sessionId: string) {
  for (const step of steps) {
    if ('chunk' in step) livePut(step.chunk)
    else if ('wait' in step) await sleep(step.wait)
    else if ('write' in step) {
      // The AI's file lands on the fake disk and the watcher reports it (the list shows it).
      const full = `${ROOT}/${step.write}`
      const folder = full.slice(0, full.lastIndexOf('/'))
      ;(DISK[folder] ??= []).push(file(step.write.split('/').pop()!))
      FILES[full] = LIVE_WRITTEN[step.write] ?? '# 下書き'
      fileChanges.emit([{ type: 'add', path: full }])
    } else if ('ask' in step) {
      liveQuestions.emit({ id: 'ask-q1', appSessionId: sessionId, kind: 'choices', agent: 'claude-code', toolCallId: 'q1', questions: parseChoiceQuestions(step.ask) })
    } else if ('approve' in step) {
      liveApprovals.emit({ toolUseId: 'b1', toolName: 'Bash', toolInput: step.approve, appSessionId: sessionId })
    } else {
      livePut({ type: 'finish-step' })
      livePut({ type: 'finish', finishReason: 'stop' })
      liveStream?.close()
      liveStream = null
    }
  }
}
function liveChat(path: string, init?: RequestInit): Response {
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
  if (path === '/api/rate-limits') return json({ rateLimits: null })
  if (path === '/api/generate-title') return json({ title: BUSINESS_SHAPE ? '見積を出す仕事の形' : 'A社へのお礼メール' })
  if (path === '/api/steer') {
    // Delivered: the chat server puts the instruction into the running reply.
    const id = `s${++liveSteers}`
    livePut({ type: STEER_PART_TYPE, id: `steer-${id}`, data: { id, text: body?.text } })
    return json({ status: 'delivered', id })
  }
  if (path !== '/api/chat') return json({})
  const text = lastUserText(body)
  const sessionId = typeof body?.appSessionId === 'string' ? body.appSessionId : ''
  const reply = LIVE_REPLIES.find(r => r.when.test(text))
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      liveStream = controller
      livePut({ type: 'start', messageId: `assistant-${Date.now()}` })
      livePut({ type: 'start-step' })
      void playLive(reply?.steps ?? [...SAY('t0', 'わかりました。'), { end: true }], sessionId)
    },
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } })
}

// ?manual=1: one consultation to read in 「AIへの相談」 (the manual's chapter 1). The chat server
// is faked only so the panel opens; a message sent here gets no reply.
if (MANUAL) {
  const PORT = 4799
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
  const session = {
    id: 'thanks-mail', companyId: COMPANY, title: 'A社へのお礼メール', createdAt: at(12), updatedAt: at(10), revision: 1,
    messages: [
      { id: 'm1', role: 'user' as const, timestamp: at(12),
        content: '営業部の訪問メモ_1123.md を読んで、A社の田村さんへのお礼メールの下書きを 営業部/下書き/ に作ってください。' },
      { id: 'm2', role: 'assistant' as const, timestamp: at(10),
        content: '訪問メモを読みました。お礼メールの下書きを「営業部/下書き/お礼メール_A社.md」に作りました。見積を来週お送りすることと、3月末の納期に向けて進めることにもふれています。' },
    ],
  }
  try {
    // ?chat=live starts on a new, empty consultation (the stored one is in the list).
    if (!LIVE) localStorage.setItem(`chatTabs:${COMPANY}`, JSON.stringify({ tabs: [{ title: session.title, sessionId: session.id }], activeIndex: 0 }))
  } catch { /* preview only */ }
  Object.assign(api, {
    getChatServerInfo: async () => ({ port: PORT, authToken: 'preview' }),
    getChatSession: async (_company: string, id: string) => (id === session.id ? session : null),
    getChatSessionSummaries: async () => [{ id: session.id, companyId: COMPANY, title: session.title, createdAt: session.createdAt, updatedAt: session.updatedAt, messageCount: 2, sent: true, preview: LIVE ? session.messages[1].content : '' }, ...(LIVE ? LIVE_PAST : [])],
    getPermissionMode: async () => 'auto',
    // The proposal card's candidate (chapter 26), as the server answers it.
    getJobCandidate: async () => ({ success: true, candidate: { id: MANUAL_JOB_CANDIDATE, definition: MANUAL_JOB_DEFINITION, fingerprint: MANUAL_JOB_FINGERPRINT, expiresAt: '2026-11-21T01:30:00.000Z', timeZone: 'Asia/Tokyo' }, proposal: null }),
    getHandoff: async () => ({ status: 'waiting', message: '', canUpdate: false, pendingTurns: 0 }),
    saveChatSession: async () => ({ status: 'saved', revision: 1 }),
    voiceInput: {
      // Off without a sentence: a preview-only reason (or the first-time microphone setup) would show in the pictures.
      capabilities: async () => ({ available: false, reason: '', retryable: false }),
      devices: async () => ({ ok: true, devices: [] }),
      start: async () => {}, stop: async () => {}, cancel: async () => {},
      onEvent: () => () => {}, onLevel: () => () => {}, onState: () => () => {},
    } as never,
  } satisfies Partial<ElectronAPI>)
  // 「変更を確認」: what 山田さん changed in chapter 5 (company-relative, as main answers them).
  const changes = { added: ['営業部/下書き/見積_下書き.md'], modified: ['営業部/訪問メモ_1123.md'], deleted: [] as string[] }
  const DIFFS: Record<string, string> = {
    '営業部/訪問メモ_1123.md': '@@ -5,3 +5,4 @@\n - 提案書の内容におおむね賛成\n - 見積を来週までに送る\n - 納期は3月末を希望\n+- 次回：12/1 に見積を持って再訪問',
    '営業部/下書き/見積_下書き.md': '@@ -0,0 +1,3 @@\n+# A社 見積（下書き）\n+\n+- 研修の進め方の見直し一式',
  }
  const BACKUPS = `${ROOT}/.backups`
  const result = params.get('result')
  const deniedFile = '総務部/備品の申請.md'
  Object.assign(api, {
    gitPreview: async () => ({ success: true, hasChanges: changes.added.length + changes.modified.length > 0, changes: { ...changes }, totalCount: changes.added.length + changes.modified.length }),
    gitFileDiff: async (_root: string, file: string, status: 'added' | 'modified' | 'deleted') => ({ success: true, diff: DIFFS[file] ?? '', isNewFile: status === 'added' }),
    gitRevertFile: async (_root: string, file: string, status: string) => {
      record('gitRevertFile', [file, status])
      changes.added = changes.added.filter(f => f !== file)
      changes.modified = changes.modified.filter(f => f !== file)
      return { success: true }
    },
    backupList: async () => ({
      success: true,
      backups: [
        { id: '2026-11-20T01-28-00-000Z', timestamp: '2026-11-20T01:28:00.000Z', reason: 'conflict', files: ['営業部/訪問メモ_1123.md'], path: `${BACKUPS}/2026-11-20T01-28-00-000Z` },
        { id: '2026-11-19T08-15-00-000Z_before_revert', timestamp: '2026-11-19T08:15:00.000Z', reason: 'before_revert', files: ['営業部/下書き/見積_下書き.md'], path: `${BACKUPS}/2026-11-19T08-15-00-000Z_before_revert` },
      ],
    }),
    backupRestore: async (_root: string, id: string, file: string) => {
      record('backupRestore', [id, file])
      return { success: true, message: `Restored: ${file}`, keptPath: `${BACKUPS}/2026-11-20T01-30-00-000Z_before_restore` }
    },
    backupOpenFolder: async (path: string) => { record('backupOpenFolder', [path]); return { success: true } },
    gitSync: async () => {
      record('gitSync', [])
      if (params.get('sync') === 'manual') await new Promise<void>(resolve => { finishSync = resolve })
      else await sleep(150)
      // The texts git-sync.ts answers in these cases (electron/sync/git-sync.ts, protected-config.ts).
      if (result === 'conflict') {
        return {
          success: true, hadConflicts: true, conflictFiles: ['営業部/訪問メモ_1123.md'], deletedConflictFiles: [],
          backupPath: `${BACKUPS}/2026-11-20T01-28-00-000Z`,
          message: '同期完了。1件のファイルは、ほかの人も同じところを変えていたため、サーバーの版を残しました。あなたが変えていた版は、タイトルバーの［バックアップ履歴］に保存してあります。その他の変更は正常に反映されました。',
        }
      }
      if (result === 'offline') return { success: false, errorType: 'push_failed', pushFailed: true, error: 'このPCには保存しましたが、サーバーに届けられませんでした。インターネットにつながっているか確かめて、もう一度［サーバーと同期］を押してください。' }
      if (result === 'denied') {
        return { success: false, errorType: 'write_denied', writeDeniedFiles: [deniedFile], error: `同期を中止しました。\n\n編集できないファイルがあります。\n次のファイルは、あなたに編集する権限がないフォルダにあるため、変更を共有できません。\n\n・${deniedFile}` }
      }
      if (result === 'restored') {
        return {
          success: true, restoredWriteDeniedFiles: [deniedFile], writeDeniedBackupPath: `${BACKUPS}/2026-11-20T01-29-00-000Z_write_denied`, backupPath: `${BACKUPS}/2026-11-20T01-29-00-000Z_write_denied`,
          message: '同期完了。編集する権限がないフォルダのファイル（1件）は元に戻しました。あなたが編集した版は、タイトルバーの［バックアップ履歴］に保存してあります。その他の変更は正常に反映されました。',
        }
      }
      if (result === 'lost') {
        // The note git-sync.ts adds (electron/sync/private-folders.ts accessLostMessage) after the company sync's message.
        return {
          success: true, lostPrivateFolders: ['営業部/提案前メモ'],
          message: '同期が完了しました。このフォルダを見る権限がなくなったため、手元から削除しました（『営業部/提案前メモ』）。同期していなかった変更も削除されています。',
        }
      }
      return { success: true, message: '同期が完了しました' }
    },
  } satisfies Partial<ElectronAPI>)
  // ?folders=marks|other: the three marks of the file list (chapter 10).
  const folders = params.get('folders')
  if (folders === 'marks' || folders === 'other') {
    excluded = ['営業部/過去資料']
    DISK[ROOT].splice(1, 0, dir('総務部'))
    DISK[`${ROOT}/総務部`] = [dir('規程'), file('備品の申請.md'), file('申請書のひな形.md')]
    DISK[`${ROOT}/総務部/規程`] = [file('就業規則.md')]
    FILES[`${ROOT}/総務部/申請書のひな形.md`] = '# 申請書のひな形\n\n- 申請する人：\n- 申請する日：\n- 内容：'
    FILES[`${ROOT}/総務部/備品の申請.md`] = '# 備品の申請\n\n申請書のひな形に書いて、総務部に出してください。'
    FILES[`${ROOT}/総務部/規程/就業規則.md`] = '# 就業規則\n\n第1条 目的'
    if (folders === 'marks') {
      DISK[`${ROOT}/営業部`].splice(2, 0, dir('提案前メモ'))
      DISK[`${ROOT}/営業部/提案前メモ`] = [file('C社_検討メモ.md')]
      FILES[`${ROOT}/営業部/提案前メモ/C社_検討メモ.md`] = '# C社 検討メモ\n\n- 提案の前に、値引きの幅を相談する'
      Object.assign(api, {
        getMyPrivateFolders: async () => ({ success: true, folders: [{
          scopeId: 's_memo', path: '営業部/提案前メモ', canWrite: true, viewerCount: 3,
          viewers: [
            { userId: 'u_me', name: '山田 太郎', role: 'member' },
            { userId: 'u_sato', name: '佐藤 花子', role: 'admin' },
            { userId: 'u_takahashi', name: '高橋 美咲', role: 'member' },
          ],
        }] }),
      } satisfies Partial<ElectronAPI>)
    }
  }
  if (EXTRA) {
    // Chapter 36: the proposal as an HTML document. Main shows a document in a view of its own over the
    // window; here a drawn page stands where that view would be (setDocViewBounds), so the picture shows it.
    if (!LIVE) {
      DISK[`${ROOT}/営業部/提案書`].push(file('提案書_A社向け.html'))
      FILES[`${ROOT}/${PROPOSAL_HTML}`] = LIVE_WRITTEN[PROPOSAL_HTML]
    }
    const pages = new Map<number, HTMLDivElement>()
    let nextView = 1
    const docEvents = emitter<unknown>()
    const page = () => {
      const el = document.createElement('div')
      el.setAttribute('data-testid', 'doc-view-page')
      el.style.cssText = 'position:fixed;z-index:5;pointer-events:none;overflow:hidden;background:#f6f7fb;font-family:system-ui,sans-serif;color:#1d2433'
      el.innerHTML = [
        '<div style="background:#1f3a68;color:#fff;padding:28px 32px">',
        '<div style="font-size:12px;opacity:.8">検証A社 営業部　ご提案</div>',
        '<div style="font-size:24px;font-weight:700;margin-top:6px">受発注の手作業を減らし、商談の時間を増やす</div>',
        '<div style="font-size:13px;opacity:.85;margin-top:6px">A社 購買部 御中</div></div>',
        '<div style="display:flex;gap:12px;padding:20px 32px">',
        ...[['12月', '今の手順を一緒に書き出す'], ['1月', '試しに一部の部署で使う'], ['3月', '全社で使い始める']].map(([when, what], i) =>
          `<div style="flex:1;background:#fff;border-radius:10px;padding:14px;box-shadow:0 1px 3px rgba(0,0,0,.08)"><div style="font-size:11px;color:#1f3a68;font-weight:700">STEP ${i + 1}・${when}</div><div style="font-size:14px;margin-top:6px">${what}</div></div>`),
        '</div>',
        '<div style="padding:0 32px;font-size:13px;line-height:1.8">ねらい：受発注の手作業を減らし、営業の方が商談に使える時間を増やします。</div>',
      ].join('')
      return el
    }
    Object.assign(api, {
      openDocView: async () => { const viewId = nextView++; pages.set(viewId, page()); return { ok: true, viewId } },
      closeDocView: async (viewId: number) => { pages.get(viewId)?.remove(); pages.delete(viewId) },
      setDocViewBounds: async (viewId: number, bounds: { x: number; y: number; width: number; height: number } | null) => {
        const el = pages.get(viewId)
        if (!el) return
        if (!bounds) { el.remove(); return }
        Object.assign(el.style, { left: `${bounds.x}px`, top: `${bounds.y}px`, width: `${bounds.width}px`, height: `${bounds.height}px` })
        if (!el.isConnected) document.body.appendChild(el)
      },
      setDocViewZoom: async () => {},
      reloadDocView: async () => {},
      onDocViewEvent: docEvents.subscribe as never,
    } satisfies Partial<ElectronAPI>)
    Object.assign(window, { __acbDocEvent: (e: unknown) => docEvents.emit(e) })
  }
  if (LIVE) {
    // The draft the AI will write starts missing, so the list shows it appear.
    DISK[`${ROOT}/営業部/下書き`] = []
    delete FILES[`${ROOT}/営業部/下書き/お礼メール_A社.md`]
    // Each Skill's SKILL.md opens in the editor (as main answers it: an absolute path).
    for (const list of Object.values(SKILLS)) {
      for (const s of list) {
        s.skillPath = s.skillPath.replace('//', '/')
        s.files.skillMd = `${s.skillPath}/SKILL.md`
      }
    }
    FILES[`${ROOT}/.claude/skills/thank-you-mail/SKILL.md`] = [
      '---',
      'name: thank-you-mail',
      'description: 訪問のあとのお礼メールを下書きする',
      '---',
      '',
      '# 訪問のあとのお礼メール',
      '',
      '1. 訪問メモを読み、会った人・決まったこと・次の約束を確かめる',
      '2. 件名は「本日のお打ち合わせのお礼」とする',
      '3. お礼、決まったこと、次の約束の順に、短く書く',
      '4. 下書きは、その部署の「下書き」フォルダに置く',
    ].join('\n')
    Object.assign(api, {
      getChatSession: async (_company: string, id: string) => {
        const past = LIVE_PAST.find(p => p.id === id)
        return id === session.id ? session : past ? { ...past, revision: 1, messages: [] } : null
      },
      onAgentInteraction: liveQuestions.subscribe,
      respondAgentInteraction: async () => true,
      onToolApprovalRequest: liveApprovals.subscribe,
      respondToolApproval: async () => true,
    } satisfies Partial<ElectronAPI>)
  }
  // &links=1: the consultation is about RECORD_TASK (tasks=1 lists it) and linked to RECORD_PROJECT as well; a second one
  // (見積の相談) about nothing. A pin is kept and told to the panes like main does; 別ウィンドウで開く is recorded.
  if (params.get('links') === '1') {
    const estimate = { id: 's_estimate', companyId: COMPANY, title: '見積の相談', createdAt: at(90), updatedAt: at(80), revision: 1,
      messages: [{ id: 'e1', role: 'user' as const, timestamp: at(90), content: '見積の書き方を教えてください。' }] }
    const pinned = new Set<string>()
    const history = emitter<{ companyId: string; sessionId?: string; kind?: 'save' | 'patch' | 'delete' }>()
    const windows = emitter<{ windows: Array<{ companyId: string; sessionId: string; status: { state: 'idle'; line: string } }> }>()
    const look = (r: typeof RECORD_TASK | typeof RECORD_PROJECT) => ({ id: r.id, title: r.title, thing: r.thing, typeLabel: null, kindName: r.typeLabel })
    const summaries = () => [
      { id: session.id, companyId: COMPANY, title: session.title, createdAt: session.createdAt, updatedAt: session.updatedAt, messageCount: 2, sent: true, preview: '',
        topicRecordId: RECORD_TASK.id, links: [{ kind: 'record' as const, id: RECORD_TASK.id, main: true as const }, { kind: 'record' as const, id: RECORD_PROJECT.id }] },
      { id: estimate.id, companyId: COMPANY, title: estimate.title, createdAt: estimate.createdAt, updatedAt: estimate.updatedAt, messageCount: 1, sent: true, preview: '' },
    ].map(s => (pinned.has(s.id) ? { ...s, pinned: true } : s))
    Object.assign(api, {
      getChatSessionSummaries: async () => summaries(),
      searchChatSessions: async () => [],
      searchArchivedChatSessions: async () => ({ hits: [], total: 0, complete: true }),
      getArchivedChatSessionsAbout: async () => [],
      archiveChatSessions: async () => [],
      getArchivedChatSessions: async () => ({ items: [], total: 0, previous: 0, lastSweep: null }),
      getPreviousChatVersions: async () => [],
      restoreChatSession: async () => 'missing' as const,
      restorePreviousChatVersion: async () => null,
      deleteChatSessionIfBlank: async () => 'absent' as const,
      reportHeldChatSessions: () => {},
      getChatSession: async (_company: string, id: string) => (id === session.id ? { ...session, topicRecordId: RECORD_TASK.id } : id === estimate.id ? estimate : null),
      getConsultationTopics: async (_company: string, ids: string[]) => ({ success: true as const, topics: Object.fromEntries(ids.map(id => [id,
        id === RECORD_TASK.id ? { own: look(RECORD_TASK), bundle: null } : id === RECORD_PROJECT.id ? { own: null, bundle: look(RECORD_PROJECT) } : null])) }),
      patchChatSession: async (_company: string, sessionId: string, patch) => {
        record('patchChatSession', [sessionId, patch])
        if (patch.pinned === true) pinned.add(sessionId)
        if (patch.pinned === false) pinned.delete(sessionId)
        history.emit({ companyId: COMPANY, sessionId, kind: 'patch' })
        return null
      },
      onChatHistoryChanged: history.subscribe,
      openChatWindow: async (sessionId: string) => {
        record('openChatWindow', [sessionId])
        windows.emit({ windows: [{ companyId: COMPANY, sessionId, status: { state: 'idle', line: '' } }] })
        return { ok: true, focused: false }
      },
      focusChatWindow: async (sessionId: string) => { record('focusChatWindow', [sessionId]); return true },
      listChatWindows: async () => [],
      onChatWindowsChanged: windows.subscribe,
    } satisfies Partial<ElectronAPI>)
  }
  const realFetch = window.fetch.bind(window)
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!url.startsWith(`http://127.0.0.1:${PORT}/`)) return realFetch(input, init)
    if (LIVE) return liveChat(new URL(url).pathname, init)
    return new Response(JSON.stringify(new URL(url).pathname === '/api/rate-limits' ? { rateLimits: null } : {}), { headers: { 'content-type': 'application/json' } })
  }
}
installElectronAPI(api)

Object.assign(window, {
  __acbLayout: {
    calls,
    /** The morning's 「今日のあなたの番」 Mac notification was clicked (main's `notifications:openTasks`). */
    macNotificationClicked(recordId?: string) { openTasksClicks.emit({ companyId: COMPANY, ...(recordId ? { recordId } : {}) }) },
    /** The one of several things told together. */
    gatheredNoticeClicked() { openTasksClicks.emit({ companyId: COMPANY, first: true }) },
    /** The one of an AI's question. */
    questionNoticeClicked(questionId: string) { openTasksClicks.emit({ companyId: COMPANY, questionId }) },
    /** The AI (or a sync) writes a file: it lands on the fake disk and the watcher reports it. */
    addSkill(folder: string, name: string) {
      ;(SKILLS[folder] ??= []).push(skill(folder, name, `${name} の説明`))
      fileChanges.emit([{ type: 'add', path: `${ROOT}/${folder ? `${folder}/` : ''}.claude/skills/${name}/SKILL.md` }])
    },
    emit(changes: Array<{ type: string; path: string }>) { fileChanges.emit(changes) },
    /** A consultation's own window asked main to open this file here. */
    fileFromChatWindow(path: string) { fileRequests.emit({ path }) },
    /** ?records=off: an admin turned records off; main says records changed (the arrivals keep their last answer). */
    turnRecordsOff() { recordsOffNow = true; recordsChanged.emit({ companyId: COMPANY }) },
    /** The consultation's AI linked a file to the task: a new version, and main says records changed. */
    aiLinksFile(path: string) {
      taskVersion += 1
      taskFiles = [...taskFiles, path]
      recordsChanged.emit({ companyId: COMPANY })
    },
    /** Someone changed the task on the server while its tab was not shown (no signal reached this app). */
    serverLinksFile(path: string) {
      taskVersion += 1
      taskFiles = [...taskFiles, path]
    },
    cardReads: () => cardReads,
    /** The consultation AI runs an app command (tabs.list / tidy / restore); resolves to the window's answer. */
    async aiCommand(commandId: string, args: unknown = {}, companyId: string = COMPANY) {
      const requestId = `r${Math.random()}`
      appCommandRequests.emit({ requestId, companyId, commandId, args })
      for (let i = 0; i < 100 && !appCommandAnswers.has(requestId); i++) await sleep(20)
      return appCommandAnswers.get(requestId)
    },
  },
})

const openCompany = (id: string) => useAppStore.setState({ currentCompany: { id, ...COMPANIES[id], departments: [], createdAt: new Date() } })

// Did the editor ever show its empty state (「ファイルを選択してください」)? A restored
// tab strip must be there from the first frame, not filled in after an empty one.
let editorWasEmpty = false
new MutationObserver(records => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      if (node.textContent?.includes('ファイルを選択してください')) editorWasEmpty = true
    }
  }
}).observe(document.getElementById('root')!, { childList: true, subtree: true })

Object.assign((window as unknown as { __acbLayout: object }).__acbLayout, {
  editorWasEmpty: () => editorWasEmpty,
  /** A folder link of a record is opened (the command 「フォルダを開く」 a record's card runs). */
  revealFolder: (path: string) => runCommand('folder.reveal', { path }),
  /** ?decide=…: main's next read of 決めること got no answer (off line). */
  goOffline: () => decideHooks.goOffline?.(),
  /** ?decide=question: the 案件 was taken off the meeting again. */
  askMeetingAgain: () => decideHooks.askAgain?.(),
  /** ?decide=…: main's answers to 「決めること」 wait until released (false). */
  holdDecideReads: (on: boolean) => decideHooks.holdReads?.(on),
  /** ?inbox=1: another notice about 見積書の確認 comes (its row may be on screen). */
  noticeAgain: () => inboxHooks.noticeAgain?.(),
  /** After ログアウト: is anyone signed in, is a company open? */
  session: () => ({ user: useAuthStore.getState().user?.id ?? null, company: useAppStore.getState().currentCompany?.id ?? null }),
  /** ?sync=manual: the running sync ends. */
  finishSync: () => { finishSync?.(); finishSync = null },
  /** ?tasks=slow: the task list answers (every read waiting so far, and every one after). */
  answerTasks: () => { tasksAnswered = true; for (const resolve of taskWaiters.splice(0)) resolve() },
  /** The company the selector would start with (a switch to a company this computer does not know). */
  companyToChoose: () => useAppStore.getState().companyToChoose,
  /** Like the app: back to the company list (the screen unmounts), then open another company. */
  async switchCompany(id: string) {
    useAppStore.setState({ currentCompany: null })
    await sleep(50)
    editorWasEmpty = false
    openCompany(id)
  },
})

useAuthStore.setState({ user: { id: 'u_me', email: 'yamada@example.com', name: MANUAL ? '山田 太郎' : '山田 花子', image: null, emailVerified: true } })
openCompany(COMPANY)

const PREVIEW_NEWS_SINCE = '2026-01-01T00:00:00.000Z'
// App.tsx shows the screen only while a company is open.
function Screen() {
  const company = useAppStore(s => s.currentCompany)
  // The manual's fixed clock (2026-11-20) is before the inbox's first day: its notices count as 新着 here.
  return company ? <AppShell key={company.id} inboxNewsSince={PREVIEW_NEWS_SINCE} /> : null
}
createRoot(document.getElementById('root')!).render(<div className="h-screen"><Screen /></div>)
