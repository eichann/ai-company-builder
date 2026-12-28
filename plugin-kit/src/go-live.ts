/**
 * `acb-kit go-live <version folder> [browser.yaml | operation.yaml ...]`: what has to be done before the business plugin is used for real,
 * and by whom, read from what the FDE made (browser design 12-22: the AI tells the admin what to do for production). Only
 * a list: the kit changes nothing in a company, and each item is done in ACB by the person named, on the screen named.
 * Every company step is an owner's or an admin's (the server's `requireFullAccess`); the shelf is the operator's. A sheet
 * the records are copied into is chosen by an owner or an admin before anything is written.
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { readCases } from './real/run-cases'
import { BROWSER_LEVEL_WORDS, BROWSER_OPERATION_LEVELS, type BrowserOperationLevel } from '../../shared/core/browser-operation'
import { operationProblems, skillDirOf } from './browser-parts'
import { parseBrowserSkillOperation } from '../../shared/core/browser-skill-operation'
import { browserSendMarkable, browserSkillWriteLine, parseBrowserSkillDeclaration, BROWSER_SKILL_PROBLEM_WORDS } from '../../shared/core/browser-skill'
import { parsePluginManifest } from '../../shared/core/plugin-manifest'
import { isArrivalStep, isReplyStep, isSettledStep, isTriggeredStep } from '../../shared/core/plugin-declaration'
import { jobTriggerText } from '../../shared/core/job-words'
import { stepWhenTrigger } from '../../shared/core/plugin-step-jobs'

export type GoLiveWho = 'ACB の運用担当者' | 'オーナーか管理者' | '使う人' | 'FDE と業務を知っている人'
export interface GoLiveItem {
  who: GoLiveWho
  /** What to do, one plain sentence (the screen's own name in 「」). */
  what: string
  /** Details under it (a Skill's write targets, say). */
  details: string[]
}
export type GoLiveList = { ok: true; items: GoLiveItem[] } | { ok: false; problems: string[] }

/** A host only a sample uses (a twin's `.test`, or a name reserved for examples): never one to allow for production. */
export const isSampleHost = (host: string): boolean =>
  /\.(?:test|example|invalid|localhost|local)$/i.test(host) || /(?:^|\.)example\.(?:com|net|org)$/i.test(host)
/** The kit's own sample connectors (`sample-…`): never one to put a real key into. */
const isSampleConnector = (id: string) => id.startsWith('sample-')

/**
 * The list from the plugin's `plugin.yaml` text and each browser Skill's name with its `browser.yaml` text (null: it only
 * reads) and its `operation.yaml` text, where it has one.
 * `unapprovedCases`: the acceptance cases a person has not approved (yet, or since they changed), by their names.
 */
export function goLiveList(manifestText: string, skills: ReadonlyArray<{ name: string; text: string | null; operation?: string | null }>, unapprovedCases: readonly string[] = []): GoLiveList {
  const parsed = parsePluginManifest(manifestText)
  if (!parsed.ok) return { ok: false, problems: parsed.errors.map(e => `plugin.yaml：${e}`) }
  const m = parsed.value
  if (m.role !== 'business') return { ok: false, problems: ['業務のプラグインの版のフォルダを渡してください（つなぎ先のプラグインではなく）。'] }
  const items: GoLiveItem[] = []
  // What the plugin is held to was approved by a person before it goes live (受け入れのケース; owner M2).
  if (unapprovedCases.length > 0) {
    items.push({
      who: 'FDE と業務を知っている人',
      what: `受け入れのケースのうち ${unapprovedCases.length} 件が、まだ人に認められていません。FDE が自分の PC で \`acb-kit cases approve <版のフォルダ>\` を実行し、業務を知っている人に見てもらって認めます。`,
      details: unapprovedCases.map(n => `「${n}」`),
    })
  }
  items.push(
    { who: 'ACB の運用担当者', what: `業務プラグイン「${m.label}」の版 ${m.version} を、その会社で選べるようにします。`, details: [] },
    {
      who: 'オーナーか管理者', what: `「業務」の「${m.label}」の「設定」でこの版を選び、［使い始める］を押します。`,
      details: ['「役割」で役割に入る人を選び（選ばないと、その役割の承認は管理者に届きます）、「見られる人」で記録を見られる人を確かめます。'],
    },
  )
  // A step started by a time (`when:`, design memo 「きっかけで動く手順」): it runs only once an owner or an admin names its
  // one responsible person and that person accepts it in their ACB (the server's step jobs; nobody chosen = never runs).
  for (const [name, step] of Object.entries(m.steps ?? {})) {
    const label = step.label || name
    // One started by an outside signal has nobody to choose: it is the turn of whoever the record is assigned to.
    if (isSettledStep(step)) {
      items.push({
        who: '使う人', what: `「${label}」は、1件に属する記録が、登録した分は全部済むと、その1件の担当の人の AI が始めます。`,
        details: ['動かす人を選ぶ設定はありません。担当が入っていないと始まりません。', '入れた時にもう待っていた分は、ひとりでには始まりません。担当に、何件あるかを1回だけ知らせます。', '動くのは、担当の人の PC の ACB が開いているときです。開くまで待ちます（期限はありません）。'],
      })
      continue
    }
    if (isReplyStep(step)) {
      items.push({
        who: '使う人', what: `「${label}」は、担当の人が ACB から送ったメールに返信が届くと、その人の AI が始めます。`,
        details: ['動かす人を選ぶ設定はありません。その人が、ACB で「メールを読む」を許可している必要があります。', '読むのは、ACB から送ったメールへの返信だけです。使い始める前に送ったメールへの返信では始まりません。', '動くのは、担当の人の PC の ACB が開いているときです。24時間のうちに始まらなければ、ふつうの来た連絡のままです。'],
      })
      continue
    }
    if (isArrivalStep(step)) {
      items.push({
        who: '使う人', what: `「${label}」は、外のサービスから合図が届くと、その記録の担当の人の AI が始めます。`,
        details: ['動かす人を選ぶ設定はありません。記録に担当と相手の番号が入っていないと始まりません。', '動くのは、担当の人の PC の ACB が開いているときです。24時間のうちに開かないと、始めません。'],
      })
      continue
    }
    if (!isTriggeredStep(step)) continue
    items.push({
      who: 'オーナーか管理者', what: `「業務」の「${m.label}」の「手順」で、自動の仕事「${label}」（${jobTriggerText(stepWhenTrigger(step.when))}）を動かす人を1人選びます。`,
      details: ['選べるのは、その記録を見られる人です。選ぶまで、この手順は一度も動きません。'],
    })
    items.push({
      who: '使う人', what: `選ばれた人が、ACB の「自分の自動の仕事」で手順「${label}」を引き受けます。`,
      details: ['引き受けるまで動きません。動くのはその人の PC の ACB が開いているときです。', 'その人の ACB は、自動の仕事を引き受けられる新しい版にしておきます。'],
    })
  }
  // A company spreadsheet the records are copied into (`sheets:`): nothing is written until an owner or an admin chooses
  // the file, after checking who opens it (the server's sheet approval: only a file everyone in the company may open).
  for (const sheet of Object.values(m.sheets ?? {})) {
    items.push({
      who: 'オーナーか管理者', what: `「業務」の「${m.label}」の「設定」で、「${sheet.label}」を写す表を確かめて［認める］を押します。`,
      details: ['表のリンクを開いた画面を渡されたら、確かめて押すだけです。無いときは、表のリンクを貼って確かめます。', '選べるのは、会社の人だけが開ける表です。選ぶまで、表には何も書きません。', 'ACB は表に自分のタブを足し、そこだけに書きます。'],
    })
  }
  if (m.uses) {
    const id = m.uses.connector.id
    if (isSampleConnector(id)) {
      items.push({ who: 'FDE と業務を知っている人', what: `つなぎ先「${id}」はキットの見本です。本物のつなぎ先に置き換えてから、もう一度この一覧を出します。`, details: [] })
    } else {
      items.push({
        who: 'オーナーか管理者', what: `「つなぎ先」で、「${id}」にあたるつなぎ先（版 ${m.uses.connector.minVersion} 以上）を使えるようにします。`,
        details: ['「鍵と接続」の［鍵を登録する］で、そのサービスの鍵を登録します。', '同じ所で版とその鍵を選び、［使い始める］を押します。', `「業務」の「${m.label}」の「読み替え表」を設定します。`],
      })
    }
  }
  const problems: string[] = []
  // The browser procedures the steps say they use (`browser_skills`): when a step says any, the Skills given are exactly
  // those (a version that says none is read as before). A name given twice is two Skills the company cannot tell apart.
  const usedBy = new Map<string, string[]>()
  for (const [name, step] of Object.entries(m.steps ?? {})) for (const skill of step.browserSkills ?? []) usedBy.set(skill, [...(usedBy.get(skill) ?? []), step.label || name])
  const given = skills.map(s => s.name)
  for (const name of new Set(given.filter((n, i) => given.indexOf(n) !== i))) problems.push(`Skill「${name}」が2つ渡されています。会社の中で同じ名前の Skill は区別できないので、どちらかの名前を変えてください。`)
  if (usedBy.size > 0) {
    for (const [name, labels] of usedBy) if (!given.includes(name)) problems.push(`手順「${labels.join('」「')}」が使う Skill「${name}」の browser.yaml も渡してください（読むだけの手順なら operation.yaml）。`)
    for (const name of new Set(given)) if (!usedBy.has(name)) problems.push(`Skill「${name}」は、どの手順も使っていません。使う手順の browser_skills に書くか、渡さないでください。`)
  }
  const hosts = new Map<string, BrowserOperationLevel>()
  const raise = (host: string, to: BrowserOperationLevel) => { hosts.set(host, BROWSER_OPERATION_LEVELS[Math.max(BROWSER_OPERATION_LEVELS.indexOf(hosts.get(host) ?? 'read'), BROWSER_OPERATION_LEVELS.indexOf(to))]) }
  let sample = false
  const approvals: GoLiveItem[] = []
  /** The Skills on a real site (a sample's is recorded again first): the ones 事前テスト is asked for. */
  const real: string[] = []
  for (const s of skills) {
    const op = s.operation == null ? null : parseBrowserSkillOperation(s.operation)
    if (op && !op.ok) { problems.push(`${s.name}：operation.yaml：${op.errors.join('／')}`); continue }
    if (s.text === null) {
      // It only reads: its site is registered, and no write is there to approve.
      if (!op) { problems.push(`${s.name}：browser.yaml も operation.yaml もありません。`); continue }
      const apart = operationProblems(op.value, null)
      if (apart.length > 0) { problems.push(`${s.name}：operation.yaml：${apart.join('／')}`); continue }
      if (isSampleHost(op.value.site!)) sample = true
      else raise(op.value.site!, 'read')
      continue
    }
    const d = parseBrowserSkillDeclaration(s.text)
    if (!d.ok) { problems.push(`${s.name}：${BROWSER_SKILL_PROBLEM_WORDS[d.problem]}`); continue }
    const apart = op ? operationProblems(op.value, d.declaration) : []
    if (apart.length > 0) { problems.push(`${s.name}：operation.yaml：${apart.join('／')}`); continue }
    const host = d.declaration.domain
    if (isSampleHost(host)) { sample = true; continue }
    // A deletion by its method or by a fixed method override (`_method: DELETE`), as the write line says it.
    const deletes = d.declaration.writes.some(w => w.method === 'DELETE' || w.fields._method?.toUpperCase() === 'DELETE')
    raise(host, deletes ? 'delete' : 'write')
    const steps = usedBy.get(s.name)
    real.push(s.name)
    // An owner's or an admin's own push of a new Skill is their approval (server browser-skills.ts, `how: 'edited'`, per run):
    // the FDE, usually an admin, has nothing more to press. Only someone else's push waits in 「Skill の承認」.
    approvals.push({
      who: 'オーナーか管理者',
      what: `Skill「${s.name}」${steps ? `（手順「${steps.join('」「')}」で使います）` : ''}は、オーナーか管理者が会社のフォルダに入れると、その時点で承認されます（使うたびに確かめる形）。ほかの人が入れたときだけ、「Skill の承認」でブラウザの手順を確かめて承認します。サイトの登録（上の項目）が済んでから入れます。先に入れると、サイトが登録されるまで使えません。`,
      details: d.declaration.writes.map(browserSkillWriteLine),
    })
    // The app's list (one write a row, its values from the table's columns) runs only once the admin chose so: without it, refused.
    const [send, ...more] = d.declaration.writes
    if (more.length === 0 && send.max === 1 && (send.bind || send.showAll) && browserSendMarkable(send)) approvals.push({
      who: 'オーナーか管理者',
      what: `Skill「${s.name}」で同じ入力を何件も続けてするなら、「Skill の承認」で［前もって承認］を押し、「まとめて押せるようにする」を選びます。選ぶまで、表からまとめて頼むことはできません（1件ずつ頼む形なら動きます）。`,
      details: ['社外の人に届く物、契約になる物、後で取り消せない物には選びません。', 'Skill を承認し直すと外れるので、選び直します。'],
    })
  }
  if (problems.length > 0) return { ok: false, problems }
  if (sample) {
    items.push({
      who: 'FDE と業務を知っている人', what: '見本のサイトの手順があります。本番の前に、業務を知っている人が本物のサイトで1回記録し、Skill を作り直してから、もう一度この一覧を出します。',
      details: [
        '記録の前に、オーナーか管理者が「ブラウザ操作」を「使う」にし、本物のサイトを「見るだけ」以上で登録します。',
        '記録する人は PC を申し込み、オーナーか管理者が「ブラウザ操作に使う PC」で使えるようにします。',
      ],
    })
  }
  if (hosts.size > 0) {
    items.push({
      who: 'オーナーか管理者', what: '「詳しい設定 › AI の安全 › ブラウザ操作」を「使う」にし、次のサイトを登録します。',
      details: [...hosts].map(([h, level]) => `${h}：段階は「${BROWSER_LEVEL_WORDS[level]}」`),
    })
    if (real.length > 0) items.push({ who: 'オーナーか管理者', what: '「ブラウザ操作を使える人」で、この手順を使う人に「変えてよい」を付けます。', details: [] })
    items.push({
      who: '使う人', what: 'ACB から、自分の PC をブラウザ操作に使う申し込みをします。',
      details: [
        'オーナーか管理者が「ブラウザ操作に使う PC」で使えるようにします。',
        // Login storage (shared/core/browser-operation.ts `browserLoginStorage`): kept on disk only under the sandbox's 囲う.
        'サイトへのログインは、本人がアプリの「ブラウザ操作」の［開いてログインする］でします。ログイン状態は ACB を閉じると切れます。会社の「AI の囲い」が「囲う」の設定なら残ります。',
      ],
    })
    items.push(...approvals)
    // 事前テスト (design memo 「段14」): the approved procedure run on the real site up to its first write, nothing sent —
    // the last check before real use, by the person who will use it, on their own PC and login.
    if (real.length > 0) items.push({
      who: '使う人',
      what: `承認のあと、相談の AI に「Skill「${real.join('」「')}」を事前テストして」と頼みます。本物のサイトで送る直前まで通して止まり、サイトには何も送りません。`,
      details: [
        'サイトの窓でログインしてから頼みます。',
        'カードに「本番なら、ここで送れる状態でした」と出たら準備は済みです。',
        '「止まります」「行けませんでした」と出たら、カードの理由を FDE に伝えて直してもらい、承認からやり直します。',
      ],
    })
  }
  return { ok: true, items }
}

const readText = (path: string): string | null => { try { return readFileSync(path, 'utf8') } catch { return null } }

/** The cases beside the version folder (`acceptance/`) a person has not approved: a case not readable counts too. */
function unapprovedBeside(dir: string): string[] {
  return readCases(join(dirname(resolve(dir)), 'acceptance'))
    .filter(r => !r.parsed.ok || r.parsed.value.approval !== 'approved')
    .map(r => (r.parsed.ok ? r.parsed.value.name : r.file))
}

/** The command: the plugin folder's `plugin.yaml`, then each given Skill, by its `browser.yaml`, its `operation.yaml` or its folder. */
export function goLiveCommand(pos: string[]): number {
  const [dir, ...skillFiles] = pos
  if (!dir) { console.error('使い方: acb-kit go-live <版のフォルダ> [ブラウザの手順の browser.yaml・operation.yaml・フォルダ ...]'); return 2 }
  const manifest = readText(`${dir.replace(/\/+$/, '')}/plugin.yaml`)
  if (manifest === null) { console.error(`✗ ${dir} に plugin.yaml がありません。`); return 1 }
  // One Skill's two files may both be given: its folder is read once.
  const skills: Array<{ name: string; text: string | null; operation: string | null }> = []
  for (const f of skillFiles) if (!existsSync(f)) { console.error(`✗ ${f} を読めません。`); return 1 }
  // A `browser.yaml` kept under another name is one of its own: beside the folder's, two of one name are refused below.
  const itself = (f: string) => ['browser.yaml', 'operation.yaml'].includes(basename(f)) || skillDirOf(f) === f
  for (const f of new Set(skillFiles.filter(f => !itself(f)).map(f => resolve(f)))) skills.push({ name: basename(dirname(f)), text: readText(f), operation: null })
  for (const d of new Set(skillFiles.filter(itself).map(f => resolve(skillDirOf(f))))) skills.push({ name: basename(d), text: readText(join(d, 'browser.yaml')), operation: readText(join(d, 'operation.yaml')) })
  const r = goLiveList(manifest, skills, unapprovedBeside(dir))
  if (!r.ok) { for (const p of r.problems) console.error(`✗ ${p}`); return 1 }
  console.log('本番で使う前にやること（ACB の中で、書いてある人が行います）：')
  r.items.forEach((it, i) => {
    console.log(`${i + 1}. 【${it.who}】${it.what}`)
    for (const d of it.details) console.log(`     ・${d}`)
  })
  return 0
}
