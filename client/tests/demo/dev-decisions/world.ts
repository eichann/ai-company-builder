/**
 * DEMO ONLY (「開発の決定」プラグインの見本, 2026-12-17). The fake world the dev-decisions screen demo runs on:
 * the topic files of `AI戦略推進/projects/ACB開発/決定/` (built from data here; the frame reads them as text and
 * parses them, as the real screen would read the files), the plugin's two record types — 変更届 (`dev_change`) and
 * 点検の指摘 (`dev_finding`) — and the weekly check's summary. In memory only; people are fictional, test names are
 * examples (the real tests are named in English today).
 *
 * `advance()` plays the day one step at a time:
 *   0 朝 → 1 相談で決まる (the AI starts a 変更届) → 2 AI が変更届を書いた (approval requested) → 3 承認された (if nobody
 *   pressed 承認 on the card yet) → 4 反映した (if nobody pressed 反映 yet) → 5 週の点検 → 6 指摘が直った.
 * Every change bumps `seq` and wakes `waitForChange` (the demo's change notifications).
 */

export const FOLDER = 'AI戦略推進/projects/ACB開発'
export const PEOPLE: Record<string, string> = { 'u-takahashi': '高橋', 'u-kobayashi': '小林', 'u-ai': 'AI' }
/** 決める人 (the plugin's role `decider`): the owner of the development, fictional name. */
export const DECIDER = 'u-takahashi'
export const VIEWER = 'u-takahashi'

export interface Rule {
  id: string
  text: string
  /** The test that keeps it (file › name). */
  test?: { file: string; name: string }
  /** No test on purpose (a way of working, not a behaviour): why. */
  noTest?: string
  /** Approved, the test not written yet: 「テストなし（これから）」. */
  planned?: true
  why: string
}
export interface Retired { id: string; text: string; by: string; at: string; change: string }
export interface Topic {
  key: string
  name: string
  rules: Rule[]
  plans: string[]
  dropped: string[]
  retired: Retired[]
  /** The file's version (commit) as the company folder holds it now. */
  version: string
}

export type ChangeKind = 'add' | 'replace' | 'wording'
export type ChangeState = 'draft' | 'review' | 'approved' | 'applied'
export interface Change {
  id: string
  no: string
  title: string
  topic: string
  kind: ChangeKind
  state: ChangeState
  /** 差し戻し: the reason (the 届け is back in 下書き with it). */
  sentBack?: string
  by: string
  at: string
  source?: { title: string; recordId: string }
  pr?: string
  tests: Array<{ file: string; name: string; found: boolean }>
  /** The file version the diff was made on, and the one after 反映. */
  baseVersion: string
  appliedVersion?: string
  diff: string
  /** A short summary for the board ("D-0062 を足す", "D-0012 を D-0061 で置き換え"). */
  summary: string
  approvalId?: string
  history: Array<{ at: string; text: string }>
  version: number
  /** Still being written by the AI (step 1). */
  writing?: true
}

export type FindingKind = 'missing_test' | 'contradiction' | 'stale_plan'
export type FindingState = 'open' | 'fixing' | 'fine' | 'hold' | 'resolved'
export interface Finding {
  id: string
  no: string
  kind: FindingKind
  topic: string
  ruleIds: string[]
  text: string
  evidence: string
  state: FindingState
  firstSeen: string
  lastSeen: string
  resolution?: string
  version: number
}

export interface CheckSummary {
  at: string
  next: string
  listOf: string
  topics: number
  rules: number
  tests: number
  couldNot: string[]
}

export interface ApprovalState {
  id: string
  changeId: string
  state: 'pending' | 'approved' | 'sent_back'
  note: string | null
  decidedAt: string | null
  createdAt: string
}

const T = (file: string, name: string) => ({ file, name })
const MAIL_TEST = 'server/tests/integration/mail-visibility.test.ts'

function initialTopics(): Topic[] {
  return [
    {
      key: 'mail', name: 'メールと連絡', version: 'e41b09d',
      rules: [
        { id: 'D-0031', text: '届いたメールの中身は、宛先の本人だけが見る', test: T(MAIL_TEST, '届いたメールの中身は宛先の本人だけが読める'), why: '個人あての連絡がチームに広がると、言いにくいことを書けなくなる（高橋・12/09）' },
        { id: 'D-0032', text: 'メールの見え方は会社ごとに A／B／C。既定は B（中身は当事者、チームには送った事実だけ）', test: T(MAIL_TEST, '既定の見え方Bではチームに送った事実だけが見える'), why: '会社ごとに文化が違う。迷ったら狭い方を既定にする（高橋・12/13）' },
        { id: 'D-0033', text: 'メールの下書きは、書いた人だけが見る', test: T('server/tests/integration/outbound-mail.test.ts', '下書きは書いた人だけが読める'), why: '書きかけを見られると、AI に相談しながら書きにくい（高橋・12/13）' },
      ],
      plans: ['下書きは書いた人だけにする', '見え方 C を選んだ会社の画面の言い回しをそろえる'],
      dropped: ['チームの全員がメールの中身を見る — 個人あての連絡が広がりすぎる（12/13）'],
      retired: [],
    },
    {
      key: 'visibility', name: '見え方と権限', version: '90c3f7a',
      rules: [
        { id: 'D-0025', text: 'チームの記録は、チームの全員が見る', test: T('server/tests/integration/records-visibility.test.ts', 'チームの記録はチームの全員が読める'), why: '仕事の記録は、隠すより見える方が回る（高橋・11/20）' },
        { id: 'D-0027', text: '見えるかどうかの判定は1か所。記録を返す道はテストの一覧で持つ', test: T('server/tests/unit/visibility-one-place.test.ts', '記録を返す道はすべて一覧にある'), why: '判定が散ると、新しい道で漏れる（高橋・12/13）' },
        { id: 'D-0028', text: '承認する人には、根拠を見せる', test: T('server/tests/integration/approvals.test.ts', '承認する人は根拠の議事録を読める'), why: '根拠なしの承認は、ただの押印になる（高橋・12/13）' },
      ],
      plans: [], dropped: ['経路ごとに判定を書く — 新しい道で書き忘れる'], retired: [],
    },
    {
      key: 'plugin', name: 'プラグインとFDE', version: '7c2e1a0',
      rules: [
        { id: 'D-0044', text: 'Skill の道具は廃止。社員は画面を作らない', test: T('client/tests/skill-tools-removed.test.ts', 'Skillの道具は読み込まれない'), why: '社員が画面を作る構想は保留。プラグインで代わりにする（高橋・12/13）' },
        { id: 'D-0045', text: 'プラグインの画面は囲われた枠で動き、橋の操作だけを通る', test: T('client/tests/ui/plugin-frame.spec.ts', '枠の外へは橋の操作しか届かない'), why: '画面を卸す人が増えても、本体の中身に触れないように（高橋・12/10）' },
      ],
      plans: ['FDE が画面を卸せることを、見本のプラグインで確かめる'],
      dropped: ['社員が自分で画面を作る — まず FDE が卸す形を確かめる（12/17）'], retired: [],
    },
    {
      key: 'dev', name: '開発の進め方', version: '3f88c21',
      rules: [
        { id: 'D-0061', text: '動きの正本はコード。守る決まりの正本はテスト（名前に決まりを日本語で書く）', noTest: '進め方の決まり', why: 'D-0012 を D-0061 で置き換えた。決定が4か所に散り、後の決定が前を黙って上書きした（高橋・12/17）' },
        { id: 'D-0015', text: '前の版を気にするコードは削る（権限の守りは残す）', noTest: '進め方の決まり', why: 'ほぼ使われていない。古い分岐が読む人の判断を増やす（高橋・12/15）' },
        { id: 'D-0018', text: '動きを変える PR は、マージの前に別の AI にも見せる', noTest: '進め方の決まり', why: '書いた本人の AI は、自分の思い込みを見落とす（高橋・12/05）' },
      ],
      plans: [],
      dropped: ['決定の台帳をコードのリポジトリに置く — 二つ目の正本になる（12/17）'],
      retired: [{ id: 'D-0012', text: '決まりは設計メモ（docs/）に書く', by: 'D-0061', at: '12/17', change: 'C-0104' }],
    },
    {
      key: 'chat', name: 'チャットととまり', version: 'b20d6e4',
      rules: [
        { id: 'D-0050', text: 'とまりの会話は1つだけで、一覧の先頭に置く', test: T('client/tests/ui/tomari-conversation.spec.ts', 'とまりの会話は一覧の先頭に固定される'), why: '探さずに呼べること（高橋・12/01）' },
        { id: 'D-0051', text: 'リッチな返事は閉じた枠で描き、スクリプトは動かさない', test: T('client/tests/ui/chat-rich-reply.spec.ts', '返事の枠はスクリプトを動かさない'), why: 'AI の書いた物は、読んだ文の影響を受けうる（高橋・11/28）' },
      ],
      plans: [], dropped: [], retired: [],
    },
    {
      key: 'meetings', name: '会議と記録', version: '5a1c0e9',
      rules: [
        { id: 'D-0037', text: '議事録から作る案は、承認されるまで外へ書かない', test: T('server/tests/integration/minutes.test.ts', '議事録の案は承認前に外へ書かれない'), why: '聞き違いを外の帳簿に残さない（高橋・11/06）' },
      ],
      plans: ['会議の参加者だけに議事録を見せるかを決める'], dropped: [], retired: [],
    },
    {
      key: 'money', name: 'お金と承認', version: 'c7d2b13',
      rules: [
        { id: 'D-0035', text: '承認は、画面に出した中身だけを通す', test: T('client/tests/ui/approval-card.spec.ts', '画面に出した中身のしるしを送る'), why: '押した後に中身が変わっていたら、承認ではない（高橋・11/28）' },
      ],
      plans: [], dropped: [], retired: [],
    },
    {
      key: 'app', name: 'アプリと配布', version: '0e6f4aa',
      rules: [
        { id: 'D-0040', text: 'アプリが要る版より古いときは、止めて更新を知らせる', test: T('client/tests/app-update-required.test.ts', '要る版より古いアプリは止めて知らせる'), why: '古いアプリが新しい形のデータを壊さないように（高橋・11/15）' },
      ],
      plans: [], dropped: [], retired: [],
    },
  ]
}

const PLUGIN_RULE: Rule = {
  id: 'D-0062', planned: true,
  text: 'Windows でも開発モードは開ける。ただし AI の番は動かさない。動かせるかの判定は「囲えるか」を1か所で決める',
  why: 'Windows ではまだ AI の作業を囲えない。OS の名前で分けると判定が散る（高橋・12/17、相談「Windows で開発モードを使うには」）',
}
const PLUGIN_TEST = { file: 'client/electron/features/dev-mode/sandbox.test.ts', name: '囲えない環境ではAIの番を始めない' }
const PLUGIN_PLAN = 'テスト「囲えない環境ではAIの番を始めない」を書き、判定を1か所にまとめる'
const PLUGIN_DROPPED = 'OS の名前で分ける（if Windows） — 判定が散り、Mac でも囲えない時に漏れる（12/17）'

/** The topic file as the company folder holds it (README の形). */
export function topicFile(t: Topic): string {
  const ruleLine = (r: Rule) => {
    const keep = r.test ? `守っているテスト：${r.test.file} › ${r.test.name}` : r.planned ? 'テストなし（これから）' : `テストにしない（${r.noTest}）`
    return `- ${r.id} ${r.text}（${keep}）`
  }
  return [
    `# ${t.name}`, '',
    '## 今の決まり', ...t.rules.map(ruleLine), '',
    '## なぜ', ...t.rules.map(r => `- ${r.id} ${r.why}`), ...t.retired.map(x => `- ${x.id}（置き換え済み）${x.text} — ${x.id} を ${x.by} で置き換えた（${x.at}・${x.change}）`), '',
    '## これから', ...t.plans.map(p => `- ${p}`), '',
    '## 捨てた案', ...t.dropped.map(d => `- ${d}`), '',
  ].join('\n')
}
export const topicPath = (t: Topic) => `${FOLDER}/決定/${t.name}.md`

function pluginDiff(): string {
  // The 変更届's diff, unified-like: `@@` = a heading, `+` / `-` / ` ` = a line.
  return [
    '@@ ## 今の決まり',
    '  - D-0044 Skill の道具は廃止。社員は画面を作らない（守っているテスト：client/tests/skill-tools-removed.test.ts › Skillの道具は読み込まれない）',
    '  - D-0045 プラグインの画面は囲われた枠で動き、橋の操作だけを通る（守っているテスト：…/plugin-frame.spec.ts › 枠の外へは橋の操作しか届かない）',
    `+ - ${PLUGIN_RULE.id} ${PLUGIN_RULE.text}（テストなし（これから））`,
    '@@ ## なぜ',
    `+ - ${PLUGIN_RULE.id} ${PLUGIN_RULE.why}`,
    '@@ ## これから',
    '  - FDE が画面を卸せることを、見本のプラグインで確かめる',
    `+ - ${PLUGIN_PLAN}`,
    '@@ ## 捨てた案',
    '  - 社員が自分で画面を作る — まず FDE が卸す形を確かめる（12/17）',
    `+ - ${PLUGIN_DROPPED}`,
  ].join('\n')
}

function initialChanges(): Change[] {
  return [
    {
      id: 'chg-c0104a', no: 'C-0104', title: '動きの正本はコード、決まりの正本はテスト', topic: 'dev', kind: 'replace', state: 'applied', by: 'AI（高橋さんの相談から）', at: '12/17 10:20',
      source: { title: '相談「決定のずれをどう防ぐか」', recordId: 'consult-c0104a' }, tests: [], baseVersion: '1d04e7b', appliedVersion: '3f88c21', summary: 'D-0012 を D-0061 で置き換え',
      diff: ['@@ ## 今の決まり', '- - D-0012 決まりは設計メモ（docs/）に書く（テストにしない（進め方の決まり））', '+ - D-0061 動きの正本はコード。守る決まりの正本はテスト（名前に決まりを日本語で書く）（テストにしない（進め方の決まり））', '@@ ## なぜ', '+ - D-0061 D-0012 を D-0061 で置き換えた。決定が4か所に散り、後の決定が前を黙って上書きした（高橋・12/17）'].join('\n'),
      history: [{ at: '12/17 10:20', text: 'AI が下書き' }, { at: '12/17 10:31', text: '高橋さんが承認' }, { at: '12/17 11:40', text: '反映（3f88c21）' }], version: 4,
    },
    {
      id: 'chg-c0102a', no: 'C-0102', title: 'メールの下書きは書いた人だけが見る', topic: 'mail', kind: 'add', state: 'applied', by: 'AI（高橋さんの相談から）', at: '12/13 15:02',
      source: { title: '相談「メールの見え方」', recordId: 'consult-c0102a' }, tests: [{ file: 'server/tests/integration/outbound-mail.test.ts', name: '下書きは書いた人だけが読める', found: true }],
      baseVersion: 'a90f1c2', appliedVersion: 'e41b09d', summary: 'D-0033 を足す', diff: '@@ ## 今の決まり\n+ - D-0033 メールの下書きは、書いた人だけが見る', history: [{ at: '12/13 15:02', text: 'AI が下書き' }, { at: '12/13 15:20', text: '高橋さんが承認' }, { at: '12/13 18:05', text: '反映（e41b09d）' }], version: 4,
    },
    {
      id: 'chg-c0101a', no: 'C-0101', title: 'メールの見え方は会社ごとに A／B／C（既定 B）', topic: 'mail', kind: 'add', state: 'applied', by: 'AI（高橋さんの相談から）', at: '12/13 14:40',
      source: { title: '相談「メールの見え方」', recordId: 'consult-c0102a' }, tests: [{ file: MAIL_TEST, name: '既定の見え方Bではチームに送った事実だけが見える', found: true }],
      baseVersion: '77b2e10', appliedVersion: 'a90f1c2', summary: 'D-0032 を足す', diff: '@@ ## 今の決まり\n+ - D-0032 メールの見え方は会社ごとに A／B／C。既定は B', history: [{ at: '12/13 14:40', text: 'AI が下書き' }, { at: '12/13 15:18', text: '高橋さんが承認' }, { at: '12/13 18:05', text: '反映（a90f1c2）' }], version: 4,
    },
    {
      id: 'chg-c0103a', no: 'C-0103', title: '議事録は会議の参加者だけが見る', topic: 'meetings', kind: 'add', state: 'draft', by: 'AI（小林さんの相談から）', at: '12/16 11:12',
      sentBack: '見え方と権限の D-0025（チームの記録は全員）とぶつかる。先にどちらを例外にするか決めてから', source: { title: '相談「議事録の見え方」', recordId: 'consult-c0103a' }, tests: [],
      baseVersion: '5a1c0e9', summary: 'D-0063 を足す（案）', diff: '@@ ## 今の決まり\n+ - D-0063 議事録は、会議の参加者だけが見る（テストなし（これから））', history: [{ at: '12/16 11:12', text: 'AI が下書き' }, { at: '12/16 17:40', text: '高橋さんが差し戻し' }], version: 3,
    },
    ...[
      ['chg-c0105a', 'C-0105', '「閲覧」を「見る」にそろえる', 'visibility', 'D-0027 …記録を閲覧できる道は、テストの一覧で持つ', 'D-0027 …記録を返す道は、テストの一覧で持つ'],
      ['chg-c0106a', 'C-0106', '捨てた案の1行を短く', 'chat', '返事の中でスクリプトを動かす — 読んだ文に引っぱられた AI が書いた物を、そのまま動かすことになるので', '返事の中でスクリプトを動かす — AI の書いた物をそのまま動かすことになる'],
      ['chg-c0107a', 'C-0107', '「これから」の言い回し', 'meetings', '参加者限定の議事録を検討', '会議の参加者だけに議事録を見せるかを決める'],
    ].map(([id, no, title, topic, before, after]): Change => ({
      id, no, title, topic, kind: 'wording', state: 'review', by: 'AI（点検のついで）', at: '12/16 09:10', tests: [], baseVersion: '—', summary: '言い回しだけ（決まりは変わらない）',
      diff: `@@ 言い回し\n- ${before}\n+ ${after}`, history: [{ at: '12/16 09:10', text: 'AI が下書き（今週の言い回し）' }], version: 1,
    })),
  ]
}

function initialFindings(): Finding[] {
  return [
    { id: 'fnd-f0017a', no: 'F-0017', kind: 'missing_test', topic: 'money', ruleIds: ['D-0035'], text: 'D-0035 が指すテストが見つからない', evidence: 'テストのファイル名が approval-card.spec.ts に変わっていた。指す名前を直した', state: 'resolved', firstSeen: '12/10', lastSeen: '12/10', resolution: '12/11 C-0098 で指す名前を直した', version: 3 },
  ]
}

export function createWorld() {
  const topics = initialTopics()
  const changes = initialChanges()
  const findings = initialFindings()
  const approvals: ApprovalState[] = []
  let check: CheckSummary = { at: '12/10（水）9:00', next: '12/17（水）9:00', listOf: 'main 9c41d02（12/10 8:40 の CI のテスト一覧）', topics: 8, rules: 17, tests: 13, couldNot: ['守りの話題（非公開フォルダ）は、この点検の外'] }
  let step = 0
  let seq = 1
  let banner: { kind: 'ai' | 'ok' | 'warn'; text: string } | null = null
  /** Which view the frame should show after a story step (the demo's convenience; a real screen stays put). */
  let focus: { view: 'topic' | 'board' | 'change' | 'check'; id?: string } = { view: 'topic', id: 'mail' }
  const waiters: Array<() => void> = []
  const changed = () => { seq += 1; waiters.splice(0).forEach(w => w()) }
  const topic = (key: string) => topics.find(t => t.key === key)
  const change = (id: string) => changes.find(c => c.id === id)

  function startDraft() {
    changes.unshift({
      id: 'chg-c0108a', no: 'C-0108', title: 'Windows では開発モードの AI の番を動かさない', topic: 'plugin', kind: 'add', state: 'draft', writing: true,
      by: 'AI（小林さんの相談から）', at: '12/17 14:05', source: { title: '相談「Windows で開発モードを使うには」', recordId: 'consult-c0108a' },
      tests: [], baseVersion: '7c2e1a0', summary: 'D-0062 を足す', diff: '', history: [{ at: '12/17 14:05', text: 'AI が書いています' }], version: 1,
    })
    banner = { kind: 'ai', text: '相談「Windows で開発モードを使うには」で決まったことがあります。AI が変更届を書いています。' }
    focus = { view: 'board' }
  }
  function finishDraft() {
    const c = change('chg-c0108a')!
    delete c.writing
    c.diff = pluginDiff()
    c.tests = [{ ...PLUGIN_TEST, found: false }]
    c.pr = 'PR「開発モード：囲えるかの判定を1か所に」（これから）'
    c.state = 'review'
    c.approvalId = 'approval-c0108a'
    c.history.push({ at: '12/17 14:07', text: 'AI が下書きを終え、承認をお願い' })
    c.version += 1
    approvals.push({ id: 'approval-c0108a', changeId: c.id, state: 'pending', note: null, decidedAt: null, createdAt: '2026-12-17T05:07:00.000Z' })
    banner = { kind: 'ai', text: 'AI が変更届 C-0108 を書きました。高橋さんの承認待ちです。' }
    focus = { view: 'change', id: c.id }
  }
  function decide(id: string, approve: boolean, note: string | null): ApprovalState | null {
    const a = approvals.find(x => x.id === id)
    if (!a || a.state !== 'pending') return a ?? null
    a.state = approve ? 'approved' : 'sent_back'
    a.note = note
    a.decidedAt = '2026-12-17T05:20:00.000Z'
    const c = change(a.changeId)!
    if (approve) { c.state = 'approved'; c.history.push({ at: '12/17 14:20', text: '高橋さんが承認（まだファイルには反映していません）' }) }
    else { c.state = 'draft'; c.sentBack = note ?? ''; c.history.push({ at: '12/17 14:20', text: '高橋さんが差し戻し' }) }
    c.version += 1
    banner = approve ? { kind: 'ok', text: '高橋さんが C-0108 を承認しました。承認済み・未反映です。' } : { kind: 'warn', text: '高橋さんが C-0108 を差し戻しました。' }
    if (step < 3 && approve) step = 3
    focus = { view: 'change', id: c.id }
    changed()
    return a
  }
  /** PROPOSED core op: apply the approved diff only when the file is still the version it was made on. */
  function apply(id: string): { ok: true; version: string } | { ok: false; code: 'NOT_APPROVED' | 'BASE_CHANGED'; now?: string } {
    const c = change(id)
    if (!c || c.state !== 'approved') return { ok: false, code: 'NOT_APPROVED' }
    const t = topic(c.topic)!
    if (t.version !== c.baseVersion) return { ok: false, code: 'BASE_CHANGED', now: t.version }
    t.rules.push(PLUGIN_RULE)
    t.plans.push(PLUGIN_PLAN)
    t.dropped.push(PLUGIN_DROPPED)
    t.version = 'd51a8f3'
    c.state = 'applied'
    c.appliedVersion = t.version
    c.history.push({ at: '12/17 14:22', text: `反映（${t.version}）・高橋さんの名前で` })
    c.version += 1
    banner = { kind: 'ok', text: 'C-0108 を「プラグインとFDE」に反映しました。D-0062 は、テストができるまで「これから」です。' }
    if (step < 4) step = 4
    focus = { view: 'topic', id: 'plugin' }
    changed()
    return { ok: true, version: t.version }
  }
  function runCheck() {
    check = {
      at: '12/17（水）15:00', next: '12/24（水）9:00', listOf: 'main 4bbf77c（12/17 14:40 の CI のテスト一覧）', topics: 8, rules: 18, tests: 13,
      couldNot: [
        '守りの話題（非公開フォルダ）は、この点検の外',
        'client/ のテスト一覧は 12/16 のまま（今日の CI の一覧が届いていない）',
        '「テストがその決まりを本当に守っているか」は見ていない（名前があるかだけ）',
      ],
    }
    findings.unshift(
      { id: 'fnd-f0021a', no: 'F-0021', kind: 'missing_test', topic: 'mail', ruleIds: ['D-0031'], text: 'D-0031 が指すテストが見つからない', evidence: '12/16 の「返信を1つのスレッドにまとめる」変更で、このテストが mail-thread.test.ts に移り、名前が「スレッドの中身は参加者が読める」になった。「本人だけ」が「参加者」に広がっている', state: 'open', firstSeen: '12/17', lastSeen: '12/17', version: 1 },
      { id: 'fnd-f0022a', no: 'F-0022', kind: 'stale_plan', topic: 'mail', ruleIds: ['D-0033'], text: '「これから」に、もうできた物が残っている', evidence: '「下書きは書いた人だけにする」は D-0033 になり、テストもある', state: 'open', firstSeen: '12/17', lastSeen: '12/17', version: 1 },
      { id: 'fnd-f0023a', no: 'F-0023', kind: 'contradiction', topic: 'visibility', ruleIds: ['D-0025', 'D-0032'], text: '「チームの記録は全員」と「メールはチームに事実だけ」が食い違って読める', evidence: '見え方と権限 D-0025 に、メールが例外だと書いていない。メールと連絡 D-0032 からも D-0025 を指していない', state: 'open', firstSeen: '12/17', lastSeen: '12/17', version: 1 },
    )
    banner = { kind: 'warn', text: '週の点検が終わりました。指摘が 3件あります（テストが見つからない 1件）。' }
    focus = { view: 'check' }
  }
  function fixed() {
    const f = findings.find(x => x.id === 'fnd-f0021a')!
    f.state = 'resolved'
    f.resolution = '12/17 16:10 小林さんの PR でテストを戻し、返信をまとめる道でも本人だけに直した。16:30 の点検で名前を確かめた'
    f.version += 1
    check = { ...check, at: '12/17（水）16:30', listOf: 'main 8e02b6f（12/17 16:20 の CI のテスト一覧）' }
    banner = { kind: 'ok', text: 'F-0021 が直りました。D-0031 のテストがまた見つかります。' }
    focus = { view: 'check' }
  }

  return {
    get step() { return step },
    get seq() { return seq },
    get banner() { return banner },
    get focus() { return focus },
    get check() { return check },
    topics: () => topics,
    topic,
    changes: () => changes,
    change,
    findings: () => findings,
    finding: (id: string) => findings.find(f => f.id === id),
    approval: (id: string) => approvals.find(a => a.id === id),
    decide,
    apply,
    /** A person's records.act on a 変更届 / 指摘 (today's op). */
    act(recordId: string, action: string, note: string | undefined): boolean {
      const c = change(recordId)
      if (c && action === 'approve_wording' && c.kind === 'wording' && c.state === 'review') {
        c.state = 'applied'; c.appliedVersion = '（まとめて反映）'; c.history.push({ at: '12/17 15:05', text: '高橋さんがまとめて承認・反映' }); c.version += 1
        banner = { kind: 'ok', text: '今週の言い回しをまとめて承認しました。' }
        changed(); return true
      }
      const f = findings.find(x => x.id === recordId)
      if (f && (action === 'mark_fine' || action === 'hold' || action === 'start_fix')) {
        f.state = action === 'mark_fine' ? 'fine' : action === 'hold' ? 'hold' : 'fixing'
        if (note) f.resolution = note
        f.version += 1
        changed(); return true
      }
      return false
    },
    advance(): boolean {
      if (step >= 6) return false
      step += 1
      if (step === 1) startDraft()
      else if (step === 2) finishDraft()
      else if (step === 3) { if (approvals.find(a => a.id === 'approval-c0108a')?.state === 'pending') { decide('approval-c0108a', true, 'Windows で止める範囲が狭く、判定が1か所なので'); return true } }
      else if (step === 4) { if (change('chg-c0108a')?.state === 'approved') { apply('chg-c0108a'); return true } }
      else if (step === 5) runCheck()
      else if (step === 6) fixed()
      changed()
      return true
    },
    waitForChange(since: number, timeoutMs = 25_000): Promise<number> {
      if (seq > since) return Promise.resolve(seq)
      return new Promise(resolve => {
        const done = () => { clearTimeout(timer); resolve(seq) }
        const timer = setTimeout(() => { const i = waiters.indexOf(done); if (i >= 0) waiters.splice(i, 1); resolve(seq) }, timeoutMs)
        waiters.push(done)
      })
    },
  }
}
export type World = ReturnType<typeof createWorld>
