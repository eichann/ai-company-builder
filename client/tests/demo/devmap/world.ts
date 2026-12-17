/**
 * DEMO ONLY (「ACB開発の地図」プラグインの見本, owner 2026-12-17). The fake world the demo runs on: the plugin's record
 * types — 分野 (`area`), 機能 (`feature`), 決めたこと (`decision`), 経緯 (`history`), これから (`plan`), アイデア (`idea`),
 * 決めること (`question`), 作業台 (`work`, a read-only copy of the repository's PRs and CI) — in memory. The content is
 * ACB's real development of 12/13〜12/17 in plain words (real PR numbers); people other than the owner are fictional.
 * Nothing about guards, signing or keys is here, and nothing from private folders.
 *
 * `advance()` plays the story (STORY in dev-map-demo.tsx):
 *   0 作業台 → 1 決めること → 2 答えた（変える）→ 3 機能の地図 → 4 日程の返事（決めたこと・これから）→
 *   5 経緯と今どう動くか → 6 アイデアを足す → 7 探す → 8 最近変わったこと.
 * Every change bumps `seq` and wakes `waitForChange` (the demo's change notifications).
 */

export const TOPICS = 'AI戦略推進/projects/ACB開発/決定'
export interface Person { id: string; name: string; team: string; roles: string[] }
export const PEOPLE_LIST: Person[] = [
  { id: 'u-abe', name: '阿部', team: 'オーナー', roles: ['owner', 'decider', 'developer', 'user'] },
  { id: 'u-kobayashi', name: '小林', team: 'ACB開発', roles: ['developer', 'user'] },
  { id: 'u-takahashi', name: '高橋', team: 'ACB開発', roles: ['developer', 'user'] },
  { id: 'u-sato', name: '佐藤', team: '法人営業', roles: ['user'] },
  { id: 'u-nakamura', name: '中村', team: '法人営業', roles: ['user'] },
]
export const PEOPLE: Record<string, string> = Object.fromEntries([...PEOPLE_LIST.map(p => [p.id, p.name]), ['u-ai', 'AI']])
export const OWNER = 'u-abe'

export interface Area { id: string; name: string; line: string; topic: string }
export interface Feature { id: string; area: string; name: string; line: string; now?: string[]; sources?: Array<{ label: string; path: string; kind: 'rule' | 'test' }>; summarizedAt?: string }
export interface Decision { id: string; num: string; feature: string; date: string; text: string; why: string; by: string; replaces?: { num: string; text: string; date: string }; test?: string; isNew?: true }
export type HistoryKind = 'built' | 'decided' | 'found' | 'fixing' | 'released' | 'stopped'
export interface History { id: string; feature: string; date: string; kind: HistoryKind; text: string; pr?: number; decision?: string; draft?: { from: string } ; isNew?: true }
export type PlanStatus = 'thinking' | 'building' | 'review' | 'held'
export interface Plan { id: string; feature: string; title: string; status: PlanStatus; when: string; pr?: number; fromDecision?: string; slipped?: string; isNew?: true }
export interface Idea { id: string; feature: string; text: string; by: string; date: string; state: 'open' | 'promoted' | 'dropped'; reason?: string; isNew?: true }
export interface Question {
  id: string; feature: string; title: string; asked: string; from: string; background: string
  options: Array<{ key: string; label: string; effect: string }>
  recommend: { key: string; why: string }
  answer?: { key: string; why: string; at: string; decision: string }
}
export type WorkState = 'ready' | 'draft' | 'failing' | 'held' | 'sample'
export interface Work { pr: number; title: string; feature: string; state: WorkState; note?: string; decisions?: string[]; since?: string }
export interface Change { id: string; at: string; kind: 'decided' | 'released' | 'found' | 'idea' | 'draft'; text: string; feature: string; ref?: { decision?: string; history?: string; pr?: number; idea?: string } }

function areas(): Area[] {
  const t = (n: string) => `${TOPICS}/${n}.md`
  return [
    { id: 'mail', name: 'メールと連絡', line: '届いた連絡・返事・日程・送るメール', topic: t('メールと連絡') },
    { id: 'vis', name: '見え方と権限', line: '誰に何が見えるか', topic: t('見え方と権限') },
    { id: 'meet', name: '会議と記録', line: '議事録と、会議のあとの更新', topic: t('会議と記録') },
    { id: 'money', name: 'お金と承認', line: '金額の見え方と、人が通す門', topic: t('お金と承認') },
    { id: 'plugin', name: 'プラグインとFDE', line: '業務プラグインと、それを作る道具', topic: t('プラグインとFDE') },
    { id: 'chat', name: 'チャットととまり', line: '相談・とまり・考えたこと', topic: t('チャットととまり') },
    { id: 'app', name: 'アプリと配布', line: '版・配り方・Windows', topic: t('アプリと配布') },
    { id: 'dev', name: '開発の進め方', line: '点検・決定の置き方・この地図', topic: t('開発の進め方') },
  ]
}

function features(): Feature[] {
  return [
    { id: 'f-inbox', area: 'mail', name: '受け箱', line: 'メール・Slack の連絡を、やりとりごとに1枚のカードに' },
    { id: 'f-draft', area: 'mail', name: '返事の下書き', line: '返事が要る連絡には、いつも下書きを用意する' },
    {
      id: 'f-schedule', area: 'mail', name: '日程の返事', line: '返事で会う日を決め、自分のカレンダーに入れる', summarizedAt: '12/17 朝の main',
      now: [
        '返事の下書きで、AI が自分のカレンダーの空き時間から日時を選び、返事に付ける。',
        '自分の返事で日時が決まったら、自分のカレンダーにだけ入れる。人は招かない。入れたら知らせ、元に戻せる。',
        '日時を読むのは、1つの連絡に1回だけ。こちらが候補を出したあと、相手が選んだ返事では読まない。',
        '入れる前にカレンダーをもう一度見て、重なっていたら入れずに知らせる。',
      ],
      sources: [
        { label: '決まりの文書：inbox.md「A meeting time settled by her reply」', path: '.claude/rules/inbox.md#a-meeting-time-settled-by-her-reply', kind: 'rule' },
        { label: '決まりの文書：calendar.md「Free slots for the AI」', path: '.claude/rules/calendar.md#free-slots-for-the-ai', kind: 'rule' },
        { label: 'テスト：reply-schedules.test.ts（4つ）', path: 'server/tests/unit/reply-schedules.test.ts', kind: 'test' },
      ],
    },
    { id: 'f-reply-request', area: 'mail', name: '返事のお願い', line: '自分の返事が要るものを並べ、返したら閉じる' },
    { id: 'f-send', area: 'mail', name: '送るメール', line: '人が確かめて送る。1日の上限つき' },
    {
      id: 'f-mail-vis', area: 'vis', name: 'メールの見え方', line: '送ったメールを、チームにどこまで見せるか（A/B/C）', summarizedAt: '12/17 朝の main',
      now: [
        '送ったメールの見え方は会社ごとに A/B/C。既定は B：中身は当事者、チームには「送った」事実だけ。',
        '下書きは書いた人だけが見る。',
        '相手の返事は、送ったメールのやりとりにつながる（ここが 12/17 の点検で決定とずれていた）。',
      ],
      sources: [
        { label: '決まりの文書：outbound-mail.md「Who reads a sent mail」', path: '.claude/rules/outbound-mail.md#who-reads-a-sent-mail', kind: 'rule' },
        { label: 'テスト：outbound-mail.test.ts', path: 'server/tests/integration/outbound-mail.test.ts', kind: 'test' },
      ],
    },
    { id: 'f-record-vis', area: 'vis', name: '記録の見え方', line: '本人だけ・部署・全社' },
    { id: 'f-private', area: 'vis', name: '非公開フォルダ', line: '読んだら、その相談に印が付く' },
    { id: 'f-minutes', area: 'meet', name: '議事録', line: '会議を文字にして、つながる記録に置く' },
    { id: 'f-after-meeting', area: 'meet', name: '会議のあと', line: '議事録から HubSpot と係数表の更新の案を作る' },
    { id: 'f-money-display', area: 'money', name: '金額と計上月の見え方', line: 'AI の案の金額・計上月を、見たままの値で確かめる' },
    { id: 'f-approval', area: 'money', name: '承認カード', line: '外に書く前に、決める人が確かめる' },
    { id: 'f-biz-plugin', area: 'plugin', name: '業務プラグイン', line: '会社ごとの業務を、型と手順と画面で足す' },
    { id: 'f-plugin-screen', area: 'plugin', name: 'プラグインの画面', line: '囲った枠の中の画面と、本体への橋' },
    { id: 'f-fde-kit', area: 'plugin', name: 'FDE の道具箱', line: 'FDE が本体に触らずにプラグインを作る' },
    { id: 'f-line', area: 'plugin', name: 'ACB と専業の線引き', line: '正本は専業、仕事のあいだは ACB' },
    { id: 'f-consult', area: 'chat', name: '相談', line: 'AI への相談と、そこに出るカード' },
    { id: 'f-thinking', area: 'chat', name: '考えたこと', line: '返事の上で、AI が考えたことを読む' },
    { id: 'f-tomari', area: 'chat', name: 'とまり', line: 'AI が続けて進める仕事場' },
    { id: 'f-relay', area: 'chat', name: '「〇〇に伝えて」', line: '相談から、動いている別の相談へ伝える' },
    { id: 'f-insights', area: 'chat', name: '気づき', line: '気になる動きを、オンにした人に知らせる' },
    { id: 'f-version', area: 'app', name: 'アプリの版', line: '版を上げて配る。今は 0.8.7' },
    { id: 'f-old-paths', area: 'app', name: '古い版のための道', line: '0.8.2 より古いアプリのための分かれ道を消す' },
    { id: 'f-windows', area: 'app', name: 'Windows', line: 'Windows の PC でも使う' },
    { id: 'f-audit', area: 'dev', name: '矛盾の点検', line: '決めたことと、作ったものの食い違いを探す' },
    { id: 'f-ledger', area: 'dev', name: '決定の置き方', line: '決めたこと・なぜ・捨てた案を、話題ごとに' },
    { id: 'f-type-migration', area: 'dev', name: '型の移行', line: '記録の型を、人物・受講契約・在籍に分ける' },
    { id: 'f-devmap', area: 'dev', name: 'この地図', line: '開発のことを、機能ごとに1か所で' },
  ]
}

function decisions(): Decision[] {
  return [
    { id: 'd-0003', num: 'D-0003', feature: 'f-mail-vis', date: '12/13', text: '送ったメールの見え方は、会社ごとに A/B/C から選ぶ。既定は B（中身は当事者、チームには送った事実だけ）', why: '案件の全員に中身まで見せたい会社と、当事者だけにしたい会社がある。迷ったら狭いほうを既定に。', by: 'u-abe', test: 'outbound-mail.test.ts「visibility A/B/C」' },
    { id: 'd-0004', num: 'D-0004', feature: 'f-mail-vis', date: '12/13', text: '下書きは、書いた人だけが見る', why: '送る前の文は、まだ本人のもの。', by: 'u-abe', test: 'outbound-mail.test.ts「a draft is its author\'s」' },
    { id: 'd-0017', num: 'D-0017', feature: 'f-mail-vis', date: '12/17', text: '届いた返事は、届いた人だけが中身まで見る。送った側の A/B/C に引っ張られない', why: '12/17 の点検で、返事が送ったメールのやりとりに合流し、届いていない人にも AI が書いた題名・理由が見えていた。「届いたメールは受け取った本人だけ」（12/13）に戻す。', by: 'u-abe' },
    { id: 'd-0010', num: 'D-0010', feature: 'f-schedule', date: '12/16', text: 'AI が返事に付ける日時は、自分のカレンダーの空き時間から選ぶ', why: '相手の候補を人が一つずつ見比べる手間をなくす。読むのは本人の空き時間だけ。', by: 'u-abe', test: 'reply-schedules.test.ts「a meeting time the AI chose…」' },
    { id: 'd-0011', num: 'D-0011', feature: 'f-schedule', date: '12/16', text: '自分の返事で決まった日時は、確かめずに自分のカレンダーへ入れる。入れたら知らせ、元に戻せる', why: '入るのは自分のカレンダーだけで、すぐ取り消せる。確かめを挟むと、入れ忘れが増える。入れる前にカレンダーをもう一度見る。', by: 'u-abe', test: 'reply-schedules.test.ts「her calendar is looked at again…」' },
    { id: 'd-0007', num: 'D-0007', feature: 'f-reply-request', date: '12/15', text: 'Slack は、同じスレッドなら、ほかの人への返事でも「返事のお願い」を閉じる', why: '（D-0008 で置き換えた）', by: 'u-abe' },
    { id: 'd-0008', num: 'D-0008', feature: 'f-reply-request', date: '12/16', text: '「返事のお願い」が閉じるのは、相手に宛てた自分の返事だけ', why: 'ほかの人への返事で閉じると、相手への返事を忘れる。', by: 'u-abe', replaces: { num: 'D-0007', text: '同じスレッドなら、ほかの人への返事でも閉じる', date: '12/15' }, test: 'inbox.test.ts「only a message to the sender is her reply」' },
    { id: 'd-0005', num: 'D-0005', feature: 'f-send', date: '12/14', text: '1日に送れるメールは 300通まで', why: '間違いで大量に送るのを止める。ふだんの使い方では届かない数。', by: 'u-abe', test: 'outbound-mail.test.ts「the daily cap」' },
    { id: 'd-0012', num: 'D-0012', feature: 'f-money-display', date: '12/17', text: '「どの項目がどんな値か」（金額は数、計上月は年月と金額）は1か所で決め、どの画面もそれを使う', why: '編集の画面だけが決めていたので、AI の案では金額の欄が空に見えるのに反映されかけた（点検 H10）。', by: 'u-takahashi' },
    { id: 'd-0013', num: 'D-0013', feature: 'f-money-display', date: '12/17', text: '計上月は、どの画面でも年から出す', why: '2026年12月と2027年12月が、確認画面で同じ「12月」に見えていた（点検 H11）。', by: 'u-takahashi' },
    { id: 'd-0014', num: 'D-0014', feature: 'f-line', date: '12/17', text: 'ACB の記録が正本になるのは、社内だけ・法律の保存なし・お金を確定しない の3つがそろうときだけ。ほかは専業のシステムが正本', why: '食い違ったときに、どちらを正しいとするかを先に決めておく。専業があるものは専業が勝つ。', by: 'u-abe' },
    { id: 'd-0006', num: 'D-0006', feature: 'f-biz-plugin', date: '12/13', text: 'Skill の道具はやめる。社員は画面を作らず、業務プラグインで代わりにする', why: '同じことを2つの形で持つと、片方が古くなる。', by: 'u-abe' },
    { id: 'd-0019', num: 'D-0019', feature: 'f-plugin-screen', date: '12/17', text: 'プラグインの画面は承認しない。承認は本体のカードだけ', why: '画面は会社ごとに違う。人が確かめる場所は1つにそろえる。', by: 'u-abe' },
    { id: 'd-0016', num: 'D-0016', feature: 'f-thinking', date: '12/17', text: '「考えたこと」は、言葉があるときだけ出す。空なら出さない', why: '空の「考えたこと」が開けるだけで、何も読めなかった。', by: 'u-abe', test: 'chat-thinking.test.ts「empty thinking is dropped」' },
    { id: 'd-0009', num: 'D-0009', feature: 'f-old-paths', date: '12/15', text: '前の版を気にするコードは削る', why: 'ACB はまだほとんど使われていない。古いアプリのための分かれ道と、その試験は重いだけ。', by: 'u-abe' },
    { id: 'd-0015', num: 'D-0015', feature: 'f-windows', date: '12/17', text: '開発モードで AI に PC の作業をさせるのは、囲い（サンドボックス）で閉じ込められる PC だけ。確かめは1か所', why: 'Windows はまだ囲いを実機で試していない。試せるまでは Mac だけ。', by: 'u-abe' },
    { id: 'd-0002', num: 'D-0002', feature: 'f-type-migration', date: '12/12', text: '型の移行をいちばん先にやる', why: 'ほかの機能が、古い型の上に増えていくほど移しにくくなる。', by: 'u-abe' },
    { id: 'd-0001', num: 'D-0001', feature: 'f-ledger', date: '12/17', text: '今どう動くかの正本はコード、守る決まりの正本はテスト。決定の記録には「なぜ・これから・捨てた案」だけを書く', why: '動きを文で二重に持つと、どちらかが古くなる（点検でずれた元の多くがこれ）。', by: 'u-abe' },
  ]
}

function history(): History[] {
  return [
    { id: 'h-s1', feature: 'f-schedule', date: '12/16', kind: 'built', text: '自分のカレンダーの空き時間を、AI が読めるようにした', pr: 1252 },
    { id: 'h-s2', feature: 'f-schedule', date: '12/16', kind: 'built', text: 'AI が空き時間から選んだ日時を、返事に付けるようにした', pr: 1253, decision: 'd-0010' },
    { id: 'h-s3', feature: 'f-schedule', date: '12/16', kind: 'built', text: '自分の返事で決まった日時を、カレンダーに入れるようにした', pr: 1247, decision: 'd-0011' },
    { id: 'h-s4', feature: 'f-schedule', date: '12/17', kind: 'found', text: '点検：カードが「カレンダーに入れます」と言うのに入らないときがある・AI が直すと日時が消える・候補が読めないのに「都合が合わない」と返す・候補のあとの説明が文書の中で逆（H04〜H06・M03）' },
    { id: 'h-s5', feature: 'f-schedule', date: '12/17', kind: 'fixing', text: 'カードと AI への説明を、本当に起きることにそろえる（動きは変えない）', pr: 1274 },
    { id: 'h-v1', feature: 'f-mail-vis', date: '12/13', kind: 'decided', text: '見え方を A/B/C にし、既定を B に。下書きは書いた人だけ', decision: 'd-0003' },
    { id: 'h-v2', feature: 'f-mail-vis', date: '12/17', kind: 'found', text: '点検：相手の返信が「送ったメール」のやりとりに合流し、受け取っていない社内の人にも、AI が書いた題名・理由が見えていた（F01）' },
    { id: 'h-v3', feature: 'f-mail-vis', date: '12/17', kind: 'decided', text: '届いた返事は届いた人だけ、と決め直した', decision: 'd-0017' },
    { id: 'h-v4', feature: 'f-mail-vis', date: '12/17', kind: 'fixing', text: '返事がつながったやりとりは、届いた人だけが中身まで、ほかの人は「だれが・いつ」だけに', pr: 1270, decision: 'd-0017' },
    { id: 'h-r1', feature: 'f-reply-request', date: '12/15', kind: 'built', text: '自分で Gmail・Slack から返したら、「返事のお願い」が閉じるようにした', pr: 1246, decision: 'd-0007' },
    { id: 'h-r2', feature: 'f-reply-request', date: '12/16', kind: 'built', text: '閉じるのは相手に宛てた返事だけに。返事が要る連絡には、いつも下書き', pr: 1250, decision: 'd-0008' },
    { id: 'h-r3', feature: 'f-reply-request', date: '12/17', kind: 'found', text: '点検：#1246 の決まりを翌日の #1250 が打ち消したのに、取り消しがどこにも残っていなかった（F27）。この地図に「置き換えた」として残した' },
    { id: 'h-m1', feature: 'f-money-display', date: '12/17', kind: 'found', text: '点検：AI の案の金額が欄では空なのに反映されかける（H10）・確認と取り消しの画面で年が消える（H11）' },
    { id: 'h-m2', feature: 'f-money-display', date: '12/17', kind: 'fixing', text: '値の形を1か所で決め、月には年を付ける', pr: 1268, decision: 'd-0012' },
    { id: 'h-t1', feature: 'f-thinking', date: '12/17', kind: 'built', text: '「考えたこと」を、Claude に要約を頼む形にし、空のものは出さない', pr: 1265, decision: 'd-0016' },
    { id: 'h-t2', feature: 'f-thinking', date: '12/17', kind: 'released', text: 'アプリ 0.8.7 で配った', pr: 1267 },
    { id: 'h-rl1', feature: 'f-relay', date: '12/17', kind: 'built', text: '「〇〇の相談に伝えて」が、動いている相談にも届くように', pr: 1258 },
    { id: 'h-tm1', feature: 'f-tomari', date: '12/17', kind: 'built', text: '相談の中で、AI が手分けして進められるように（守りはそのまま引き継ぐ）', pr: 1259 },
    { id: 'h-tm2', feature: 'f-tomari', date: '12/17', kind: 'built', text: 'とまりが渡した仕事の終わり方を、アプリの事実から書く', pr: 1260 },
    { id: 'h-ap1', feature: 'f-version', date: '12/16', kind: 'released', text: 'アプリ 0.8.3・0.8.4 を配った', pr: 1255 },
    { id: 'h-ap2', feature: 'f-version', date: '12/17', kind: 'released', text: 'アプリ 0.8.5・0.8.6・0.8.7 を配った', pr: 1267 },
    { id: 'h-op1', feature: 'f-old-paths', date: '12/15', kind: 'stopped', text: '古い版のための道を消す PR を止めている（ほかの直しを先に）', pr: 1242, decision: 'd-0009' },
    { id: 'h-ty1', feature: 'f-type-migration', date: '12/12', kind: 'built', text: '段C の下書き：受講生の型を、人物・受講契約・在籍に分ける', pr: 1200, decision: 'd-0002' },
    { id: 'h-ty2', feature: 'f-type-migration', date: '12/17', kind: 'found', text: '点検：いちばん先と決めた段C が、5日止まっている（F05）' },
    { id: 'h-ps1', feature: 'f-plugin-screen', date: '12/17', kind: 'built', text: '法人営業の案件画面の見本（橋に足す操作の案つき）', pr: 1262 },
    { id: 'h-in1', feature: 'f-insights', date: '12/15', kind: 'built', text: '気づきを人ごとに調整・新しい4種類は本人がオンにするまでオフ', pr: 1245 },
    { id: 'h-ib1', feature: 'f-inbox', date: '12/16', kind: 'built', text: '1つのやりとりは1枚のカードに（新しい連絡はまとめ、古い下書きは片付ける）', pr: 1248 },
    { id: 'h-au1', feature: 'f-audit', date: '12/17', kind: 'found', text: '12/1〜12/17 の機能を2つの目で点検。Codex 25件・Fable 29件。重なりはほぼ無し' },
    { id: 'h-dm1', feature: 'f-devmap', date: '12/17', kind: 'built', text: '見本1「開発の決定」（手続きに寄りすぎた）→ 見本2「できること・これから」（使う人に寄りすぎた）→ 見本3 この地図', pr: 1273 },
  ]
}

function plans(): Plan[] {
  return [
    { id: 'p-mail-vis', feature: 'f-mail-vis', title: '届いた返事は、届いた人だけが中身まで見る', status: 'review', when: '12月中', pr: 1270, fromDecision: 'd-0017' },
    { id: 'p-money', feature: 'f-money-display', title: '金額の値の形を1か所で・月に年', status: 'review', when: '12月中', pr: 1268, fromDecision: 'd-0012' },
    { id: 'p-screen', feature: 'f-plugin-screen', title: '法人営業プラグインの画面', status: 'building', when: '1月ごろ', slipped: '12月', pr: 1262 },
    { id: 'p-fde', feature: 'f-fde-kit', title: 'FDE の道具箱（開発キットと、テスト会社だけの開発モード）', status: 'building', when: '2〜3月ごろ' },
    { id: 'p-windows', feature: 'f-windows', title: 'Windows の実機で、囲いを試す', status: 'thinking', when: '時期は未定', fromDecision: 'd-0015' },
    { id: 'p-type', feature: 'f-type-migration', title: '段C：人物・受講契約・在籍に分ける', status: 'held', when: '止まっている（5日）', pr: 1200, fromDecision: 'd-0002' },
    { id: 'p-old', feature: 'f-old-paths', title: '0.8.2 より古いアプリのための道を消す', status: 'held', when: 'ほかの直しのあと', pr: 1243, fromDecision: 'd-0009' },
  ]
}

function ideas(): Idea[] {
  return [
    { id: 'i-roadmap', feature: 'f-devmap', text: 'ACB を使う人向けに「できること・これから」とリクエストの画面を作る', by: 'u-abe', date: '12/17', state: 'open' },
    { id: 'i-otherco', feature: 'f-devmap', text: 'ほかの会社の ACB 利用者にも、これからを見せる', by: 'u-takahashi', date: '12/17', state: 'dropped', reason: 'この地図は ACB を作っている会社の中だけで使う（12/17 阿部）' },
    { id: 'i-schedother', feature: 'f-schedule', text: '相手が候補を選ばずに別の日を出してきたら、空き時間と照らして返事を下書きする', by: 'u-kobayashi', date: '12/17', state: 'open' },
    { id: 'i-visexample', feature: 'f-mail-vis', text: '管理画面で A/B/C を選ぶとき、「だれに何が見えるか」を例で見せる', by: 'u-sato', date: '12/16', state: 'open' },
    { id: 'i-thinking', feature: 'f-thinking', text: '「考えたこと」を1行にまとめて、開かなくても読めるようにする', by: 'u-nakamura', date: '12/17', state: 'open' },
    { id: 'i-ledgerci', feature: 'f-ledger', text: '守るテストの名前が無い決定を、CI で知らせる', by: 'u-kobayashi', date: '12/17', state: 'open' },
  ]
}

function questions(): Question[] {
  return [
    {
      id: 'q-pick01', feature: 'f-schedule', title: '候補を出したあと、相手が選んだ返事も読むか', asked: '12/17', from: '#1274 の「決めてほしいこと」・点検 M03／F16',
      background: 'こちらが日程の候補を出し、相手が「2日の14時で」と選んで返してきても、今は日時を読まず、カレンダーにも入りません。日時を読むのは1つの連絡に1回で、候補を出した返事で使い切るためです。#1274 で、説明は今の動きにそろえました。動きを変えるかは、別に決めることとして残っています。',
      options: [
        { key: 'keep', label: 'このまま', effect: '読まない。入らないときは自分で入れる（説明は #1274 で直した）' },
        { key: 'change', label: '変える', effect: '相手が選んだ返事も読んで、自分のカレンダーに入れる。入れ方は D-0011 と同じ' },
      ],
      recommend: { key: 'change', why: '候補を出す使い方がいちばん多い。選ばれた日時が入らないと、手で入れる手間と入れ忘れが残る。入るのは自分のカレンダーだけで、あとで知らせて戻せる（D-0011 と同じ形）。' },
    },
    {
      id: 'q-card01', feature: 'f-schedule', title: '相談に残った返事のカードは、あとで開いても「入れます」のままでよいか', asked: '12/17', from: '#1274 の「決めてほしいこと」',
      background: '相談に出た返事のカードは、出たときの見込みを持ち続けます。数日後に「自動で進める」を切ってから開くと、入らないのに「入れます」と出ることがあります。やることのカードは毎回読み直します。',
      options: [
        { key: 'keep', label: 'このまま', effect: '相談のカードは出たときの見込み。やることのカードは毎回読み直す' },
        { key: 'change', label: '読み直す', effect: '送る直前の確かめで、もう一度読む（確かめの手順が1つ増える）' },
      ],
      recommend: { key: 'keep', why: '送るのはやることのカードからがほとんど。まれな場面のために確かめの手順を増やさない。' },
    },
    {
      id: 'q-ledger1', feature: 'f-ledger', title: 'PR の本文に「触れた決定」を書くのを、必須にするか', asked: '12/17', from: '矛盾の点検（Fable の提案）',
      background: '点検では、決定が4か所（記録・inbox・PR の本文・決まりの文書）に散り、あとの決定が前の決定を黙って上書きしていました。PR に「触れた決定」（D-番号）があれば、この地図が PR と決定と経緯を自動でつなげます。',
      options: [
        { key: 'change', label: '必須にする', effect: '書いていない PR は CI で止める' },
        { key: 'keep', label: '任意', effect: '書いてあればつなげる。無ければ AI が推して、人が確かめる' },
      ],
      recommend: { key: 'change', why: 'つながりが無いと、この地図の経緯が AI の推しだらけになる。書くのは番号1つで、手間は小さい。' },
    },
  ]
}

function work(): Work[] {
  return [
    { pr: 1274, title: '日程の返事：カードと AI への説明を、本当に起きることにそろえる', feature: 'f-schedule', state: 'ready', note: '#1269 と同じファイル。あとからマージする方は少し合わせ直す', decisions: ['d-0011'] },
    { pr: 1269, title: 'メール：何が起きたかを、経路と状態ごとに1つの表から言う', feature: 'f-send', state: 'ready' },
    { pr: 1268, title: '金額と計上月：値の形を1か所で決め、月に年を付ける', feature: 'f-money-display', state: 'ready', decisions: ['d-0012', 'd-0013'] },
    { pr: 1270, title: '届いた返事は届いた人だけ・連絡から AI が作るものは本人だけ', feature: 'f-mail-vis', state: 'draft', decisions: ['d-0017'] },
    { pr: 1271, title: '別の相談から非公開フォルダを読んでも、印が付く', feature: 'f-private', state: 'draft' },
    { pr: 1272, title: '⌘F が画面に出ている言葉を探す・今日のフォルダの分け方', feature: 'f-consult', state: 'draft' },
    { pr: 1275, title: '下書きの保存期間が、下書きのどの終わり方にも効く', feature: 'f-send', state: 'draft' },
    { pr: 1266, title: '押したあとに、本当に起きたことだけ言う（受け箱・気づき・とまり）', feature: 'f-inbox', state: 'failing', note: 'テスト1つが落ちている' },
    { pr: 1200, title: '型の移行 段C：受講生を人物・受講契約・在籍に分ける', feature: 'f-type-migration', state: 'held', since: '12/12', note: '5日止まっている。いちばん先と決めたもの', decisions: ['d-0002'] },
    { pr: 1243, title: '古いアプリのための道を消す（アプリ側・サーバー側 #1242）', feature: 'f-old-paths', state: 'held', since: '12/15', decisions: ['d-0009'] },
    { pr: 1262, title: '法人営業の案件画面の見本', feature: 'f-plugin-screen', state: 'sample' },
    { pr: 1273, title: 'この地図の見本', feature: 'f-devmap', state: 'sample' },
  ]
}

function changes(): Change[] {
  return [
    { id: 'c-1', at: '12/17 14:08', kind: 'found', text: '矛盾の点検：Codex 25件・Fable 29件。直す PR が 7本 出ている', feature: 'f-audit', ref: { history: 'h-au1' } },
    { id: 'c-2', at: '12/17 14:51', kind: 'released', text: 'アプリ 0.8.7 を配った。「考えたこと」は言葉があるときだけ出る', feature: 'f-thinking', ref: { pr: 1267, history: 'h-t2' } },
    { id: 'c-3', at: '12/17 11:40', kind: 'released', text: 'とまりが渡した仕事の終わり方を、アプリの事実から書くように', feature: 'f-tomari', ref: { pr: 1260 } },
    { id: 'c-4', at: '12/17 07:48', kind: 'released', text: '「〇〇の相談に伝えて」が、動いている相談にも届くように', feature: 'f-relay', ref: { pr: 1258 } },
  ]
}

export const OWNER_IDEA = '日程を入れた予定に、もとの連絡へのリンクを付ける（予定から返事のやりとりに戻れるように）'

export function createWorld() {
  const A = areas()
  const F = features()
  const D = decisions()
  const H = history()
  const P = plans()
  const I = ideas()
  const Q = questions()
  const W = work()
  const C = changes()
  /** The AI's drafts from merged PRs / the audit, waiting for a person to confirm (records.act confirm / drop). */
  const drafts: History[] = [
    { id: 'h-draftthinking', feature: 'f-thinking', date: '12/17', kind: 'built', text: '「考えたこと」が空で出ることがあったのを、Claude に要約を頼む形にして直した', pr: 1265, draft: { from: '#1265 のマージ' } },
    { id: 'h-draftrelay', feature: 'f-reply-request', date: '12/17', kind: 'decided', text: 'D-0008 は D-0007 を置き換えた（#1250 が #1246 の決まりを変えた）', decision: 'd-0008', draft: { from: '点検 F27' } },
  ]
  const viewer = OWNER
  let step = 0
  let seq = 1
  let banner: { kind: 'ai' | 'ok' | 'info'; text: string } | null = null
  let focus: { view: 'bench' | 'questions' | 'map' | 'feature' | 'search' | 'recent'; id?: string; section?: string; query?: string } = { view: 'bench' }
  const waiters: Array<() => void> = []
  const changed = () => { seq += 1; waiters.splice(0).forEach(w => w()) }
  const feature = (id: string) => F.find(f => f.id === id)

  /** records.act answer on a 決めること: writes the 決めたこと, its これから and 経緯, and a line in 最近変わったこと. */
  function answer(qId: string, key: string, why: string): boolean {
    const q = Q.find(x => x.id === qId)
    if (!q || q.answer || viewer !== OWNER) return false
    const opt = q.options.find(o => o.key === key)
    if (!opt) return false
    if (q.id === 'q-pick01' && key === 'change') {
      const d: Decision = {
        id: 'd-0018', num: 'D-0018', feature: q.feature, date: '12/17', text: '候補を出したあと、相手が選んだ返事も日時を読んで、自分のカレンダーに入れる', why, by: OWNER, isNew: true,
        replaces: { num: '（作りの都合）', text: '日時を読むのは1つの連絡に1回だけ。候補を出したら、相手が選んだ返事は読まない', date: '12/16' },
      }
      D.push(d)
      q.answer = { key, why, at: '12/17', decision: d.id }
      P.unshift({ id: 'p-pick', feature: q.feature, title: '候補のあと、相手が選んだ返事も日時を読む', status: 'building', when: '12月中', fromDecision: d.id, isNew: true })
      H.push({ id: 'h-s6', feature: q.feature, date: '12/17', kind: 'decided', text: '候補のあとの返事も読む、と決めた（受け箱から）', decision: d.id, isNew: true })
      C.unshift({ id: 'c-0', at: '12/17 16:20', kind: 'decided', text: `${d.num} 候補を出したあと、相手が選んだ返事も読む（阿部）`, feature: q.feature, ref: { decision: d.id } })
      if (step < 2) step = 2
      banner = { kind: 'ok', text: '決めました。「日程の返事」の決めたこと（D-0018）とこれからに入れ、話題のファイル「メールと連絡.md」にも書きました。' }
    } else {
      q.answer = { key, why, at: '12/17', decision: '' }
      banner = { kind: 'ok', text: `「${q.title}」に「${opt.label}」と答えました。` }
    }
    changed()
    return true
  }

  /** PROPOSED records.create: anyone may add an アイデア to a feature. */
  function addIdea(featureId: string, text: string, by: string): Idea | null {
    if (!feature(featureId) || !text.trim()) return null
    const i: Idea = { id: `i-new${String(I.length).padStart(4, '0')}`, feature: featureId, text: text.trim(), by, date: '12/17', state: 'open', isNew: true }
    I.unshift(i)
    C.unshift({ id: `c-i${I.length}`, at: '12/17 16:24', kind: 'idea', text: `アイデア：${i.text}（${PEOPLE[by]}）`, feature: featureId, ref: { idea: i.id } })
    banner = { kind: 'ok', text: 'アイデアを足しました。決めるときは「これからにする」か「やめる（理由）」を選べます。' }
    changed()
    return i
  }

  /** records.act promote / drop on an アイデア (who: [role:decider]); dropping keeps the reason under it. */
  function decideIdea(id: string, promote: boolean, reason: string): boolean {
    const i = I.find(x => x.id === id)
    if (!i || i.state !== 'open' || viewer !== OWNER || (!promote && !reason.trim())) return false
    i.state = promote ? 'promoted' : 'dropped'
    if (promote) P.push({ id: `p-${i.id.slice(2)}`, feature: i.feature, title: i.text, status: 'thinking', when: '時期は未定', isNew: true })
    else i.reason = `${reason.trim()}（12/17 阿部）`
    banner = { kind: 'ok', text: promote ? 'アイデアを「これから」に入れました。' : 'アイデアをやめました。理由はアイデアの下に残ります。' }
    changed()
    return true
  }

  function confirmDraft(id: string, ok: boolean): boolean {
    const i = drafts.findIndex(d => d.id === id)
    if (i < 0) return false
    const [d] = drafts.splice(i, 1)
    if (ok) { delete d.draft; d.isNew = true; H.push(d) }
    banner = { kind: 'ok', text: ok ? `「${feature(d.feature)?.name}」の経緯に入れました。` : '下書きを捨てました。' }
    changed()
    return true
  }

  return {
    get step() { return step },
    get seq() { return seq },
    get banner() { return banner },
    get focus() { return focus },
    get viewer() { return viewer },
    areas: () => A, features: () => F, decisions: () => D, history: () => H, plans: () => P, ideas: () => I,
    questions: () => Q, work: () => W, changes: () => C, drafts: () => drafts,
    feature,
    answer, addIdea, decideIdea, confirmDraft,
    advance(): boolean {
      if (step >= 8) return false
      step += 1
      banner = null
      if (step === 1) focus = { view: 'questions', id: 'q-pick01' }
      else if (step === 2) { if (!Q[0].answer) { answer('q-pick01', 'change', Q[0].recommend.why); focus = { view: 'questions', id: 'q-pick01' }; return true } }
      else if (step === 3) focus = { view: 'map', id: 'f-schedule' }
      else if (step === 4) focus = { view: 'feature', id: 'f-schedule', section: 'decided' }
      else if (step === 5) focus = { view: 'feature', id: 'f-schedule', section: 'history' }
      else if (step === 6) { focus = { view: 'feature', id: 'f-schedule', section: 'ideas' }; if (!I.some(i => i.by === OWNER && i.isNew)) { addIdea('f-schedule', OWNER_IDEA, OWNER); return true } banner = { kind: 'ok', text: 'アイデアを足しました。決めるときは「これからにする」か「やめる（理由）」を選べます。' } }
      else if (step === 7) focus = { view: 'search', query: 'メール 返信 見える' }
      else if (step === 8) focus = { view: 'recent' }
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
