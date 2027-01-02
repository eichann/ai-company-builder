/**
 * What each key and word of `acb-kit reference` means, one line each, for the FDE and the AI working with them. Only
 * the meaning is written here: which keys exist, and what a value may be, comes from the checks (reference.ts).
 * tests/reference.test.ts fails for a key without a line here, and for a line whose key is gone.
 */
import type { FieldKind, ActionVia, PluginBridgeOp } from './contract'
import type { RealSection } from './real/fixture'
import type { SampleData, SamplePerson, SampleRecord } from './sample-data'

export const REFERENCE_MEANINGS = {
  plugin: {
    id: 'プラグインの名前。フォルダ名の @ の前と同じ。使い始めたら変えない',
    label: '画面に出す名前',
    version: 'この版。フォルダ名の @ の後ろと同じ。出した版は直さず、次の版を作る',
    kind: 'official（どの会社でも使える。省くとこれ）か company（available_to の会社だけ）',
    contract: '宣言の形の版。業務のプラグインは 2',
    description: '何をするプラグインか、一文で',
    available_to: '使える会社の id。kind: company のときに要る',
    types: '持つ型の名前。1つにつき types/<型>.md が1つ',
    connector: '使うつなぎ先と、その最低の版。ACB の中だけなら書かない',
    objects: 'つなぎ先の対象を、どの型の記録にするか',
    operations: '使うつなぎ先の操作と、だれが頼めるか',
    field_policy_defaults: 'つなぎ先に書く欄ごとの、承認の要り方のおすすめ。ai_prior は、人が書く時は自動、AI が書く時は本人が押してから（会社の読み替え表でもゆるめられない）',
    roles: '業務の役割。だれが持つかは会社が管理画面で決める。操作の who に role:<名前> と書く',
    settings: '会社ごとの設定。いまの本体は値を読まないので、会社ごとの数字は記録に置く',
    steps: '手順。記録がある状態になったら AI か人が始める仕事',
    ui: '画面。タブと、記録の中の欄',
    upgrade: '途中の仕事を、この版に移してよい状態',
    hands: '画面に渡す型と欄、画面から作れる記録',
    compute: '業務の関数。決まったルールで答えを出す（画面は compute.run で呼ぶ。AI は道具として呼ぶ。手順の AI は、その手順の computes に書いた物だけ）',
    programs: 'プラグインの JavaScript のプログラム。相談や手順の AI が道具として呼び、本人の PC の閉じた場所で会社フォルダのファイルを加工して .personal/ に作る（送らない・通信できない。手順の AI は、その手順の programs に書いた物だけ）。この版を読める版のアプリが全員に届いてから公開する',
    sheets: '会社の表に写す型と欄。管理者が認めた表の ACB 専用タブに、記録の今の値を写す。kind: choice の欄は画面での言葉（option_labels の「高」など）で写るので、表の式もその言葉で書く',
    documents: '記録から作る資料（見積書など）。金額は業務の関数が計算する（画面から documents.make で作る）',
  },
  role: { label: '画面に出す役割の名前', description: 'どんな人が持つか' },
  hands: {
    bridge: 'プラグインの画面に渡すもの。書かなければ、自分の型の全部の欄が渡る（作成はできない）',
    phone: 'スマホの画面に渡すもの。まだ使われていない',
    mcp: '外の AI に渡すもの。まだ使われていない',
  },
  hands_type: { fields: '渡す欄。書かなければ全部。操作が使う欄（引数・who・hand_to）も入れる', create: '画面から作るときの決まり。書かなければ画面からは作れない' },
  hands_create: {
    fields: '作るときに画面が入れてよい欄。人の証拠になる欄（承認した額など）は入れない。on_create: refuse の欄は書けない',
    place: '置き場所。company 会社全体／folder 画面が渡す部署のフォルダ／parent 親と同じ場所',
    state: '始める状態。書かなければ型の initial',
    links: '作るときに付けられるつながり',
  },
  ui: {
    bridge: '橋の版。2 で件数・合計・名前・役割・作成、3 で業務の関数が使える',
    app: '画面が要るアプリの側の版（1 からの整数）。書かなければ 1 なので、1 は書かない。runs.* を使う画面は 2。その版より古いアプリには画面が出ない',
    tab: '左に出るタブの画面',
    record_sections: '記録を開いたときに中に出る画面',
    file_actions: 'ファイルの右クリックに出る項目',
    peek: 'のぞき見に出す、自分の番の記録',
  },
  ui_tab: { label: 'タブの名前', icon: 'アイコンの名前', entry: '画面の HTML' },
  ui_section: { type: 'どの型の記録に出すか', label: '欄の見出し', entry: '画面の HTML' },
  ui_file_action: { label: 'メニューに出す名前', entry: '開く画面の HTML', kinds: 'どの種類のファイルに出すか' },
  ui_peek: { implements: '出す記録の共通の型', state_group: '出すもの。mine 自分の番／waiting 待ち／ai_turn AI の番' },
  step: {
    label: '画面に出す手順の名前',
    for: 'どの型の、どの状態のときの手順か（when と一方だけ）',
    when: '時刻や外の合図で始める手順のきっかけ（for と一方だけ、start: ai_turn だけ）。{ every: day, at: "08:00", business_days_only: true }／{ every: week, weekday: mon, at }／{ every: month, day: 1 か last, at }。時刻の手順を動かす人は入れたあとに会社が決める。{ outside: { event: つなぎ先の知らせ, about: 型, match: 番号の欄 } } は、合図の番号（match と同じ名前の項目）と同じ値の記録がちょうど1件ある時に、その記録の担当（assignee）の人の AI が始める。AI が読めるのは、その記録と、それに直接つながった記録、この手順が前に作った物だけ。合図の後に人がこの手順の actions の操作を1つでもした時は、始まらない（途中なら止まる）。{ all_settled: { of: 数える記録の型, by: 親を指す欄, about: 親の型, state: 待っている状態 } } は、親がその状態で、属する記録が1件以上あり、登録した分は全部が終わりの状態になった時に、親の担当（assignee）の人の AI が始める。AI が読めるのは親と属する記録だけ、書けるのは親だけ。{ mail_reply: { about: 型, personal_info: not_used } } は、その型の記録の担当（assignee）が、その記録について ACB から送ったメールに返信が届いた時に、担当の人の AI が始める。about はメールをつなげる型（implements: [bundle]）。personal_info: not_used は、返信の中の個人情報を使わない業務だという宣言で、書けない業務では使えない。AI が読めるのは返信1通とその記録、書けるのは記録の欄（状態・人・お金は書けない。ほかの人も読む記録には、日付・数・選ぶ欄・はい/いいえ だけで、文は書けない）と返事の下書きだけ',
    missed: 'when の手順で、PC が閉じていて遅れた回の扱い。省くと2時間以内なら一番新しい回だけ始める。skip は遅れた回を始めない。{ expires_after: 6h } で待つ長さ',
    start: 'ai_turn は、記録の担当（assignee か next_actor）の PC のアプリが自動で始める。person は人が始める',
    procedure: 'AI が読む手順書',
    tools: 'AI に渡す道具。書いていない道具は使えない（一覧は下の「手順の道具」）',
    connector_roles: '使うつなぎ先の役目',
    actions: '自動で進む時に、AI が使える操作（<型>.<操作>）。省くと、手順の型の操作（when の手順で tools に records がある時は、creates と一緒に必ず書く。させないなら []）。画面（ui）のある版には、使う人が全員 0.8.14 以上のアプリの時に書く（0.8.13 までのアプリは、この項目のある版の画面を出さない）',
    creates: '自動で進む時に、AI が作ってよい型。省くと、どの型でも。アプリの版の決まりは actions と同じ',
    programs: 'この手順の AI が呼んでよいプログラム（programs）の名前。書かなければ1つも呼べない。tools に records が要る',
    computes: 'この手順の AI が呼んでよい業務の関数（compute）の名前。書かなければ1つも呼べない。tools に records が要る',
    sends: '自動で進んだ回に AI が準備した物を、人が確かめて1回押すと、書いた順に送る（中身は下の「sends[]」と「sends の使い方」）',
    browser_skills: 'この手順が使うブラウザの手順（browser.yaml のある会社の Skill）の名前。start: person の手順だけ。サイトと書き込み先は Skill の browser.yaml に書く。ここに書いた Skill は、ふつうの相談からは送れない（この手順の画面から始めた相談だけ）。送るのは、1件の記録の1つの手順で、同じ送り先へは1回の作業だけ（人が記録を手順の状態に戻すか、届いたか分からない送信に「されていなかった」と答えると、また送れる）',
    many_sends: '1件の記録で、同じ送り先へ何回も送る仕事の時だけ true（例：明細を1行ずつ送る、毎回の報告を足す）。browser_skills がある手順だけ。省くと1回だけ。この項目を知らないアプリは、画面（ui）のある版の画面を出さないので、画面のある版には、使う人全員のアプリが新しくなってから書く',
    site_reads: '時刻か議事録で始まる手順（when）が、人がいない回にサイトで読む物：{ skill: 会社の Skill, site: 開くサイト, record: 読む相手の型, takes: { サイトに渡す項目: 記録の欄 }, gives: { 返る項目: 記録の欄（名前が違う物だけ） } }。読むだけ。AI は本体が渡す道具で Skill と記録を選ぶだけで（1回に20件まで。道具の名前は手順書に書かない）、渡す欄はここに書いた物だけ。Skill の必ず要る値（required）が読めなければ、値は1つも渡らない。Skill のサイトか渡す項目が変わったら、ここを直して担当者が受け取り直すまで読まない。tools に records が要る。同じ Skill でも、型が違えば別に書ける。読めなかった記録がある回は「できました」にならず、人に知らせる（ログインが切れていて、まだ何も書いていない時だけ、ログインの後にやり直す）。アプリ 0.8.13 までは、これを書いた版の画面（ui）を出さない。それより新しくこれを知らないアプリでは、画面は出て、この手順が始まらないだけ',
    on_sent: 'メールが送れたら、送った人が押したのと同じように進める操作の名前（for の型の操作。sends が省けないメール1つだけの、start: ai_turn の手順だけ）。例：on_sent: thanked。送る前のカードに「送ると、…に進めます」と出る。届いたか分からない時は進まず、進まなかった時はカードがそう言う。操作は、人が記録の画面から押せて、値もメモも承認も要らず、決めた事として残らない（decision: true でない）物。この手順の AI が自分で記録を動かせる操作は、actions に書けない。Slack の文では進まない',
    on_result: 'サイトでの作業の結果ごとに、始めた人が押したのと同じように進める操作の名前（for の型の操作。start: person で browser_skills が1つだけの手順だけ）。例：on_result: { done: registered, absent: to_check }。done だけでよく、書かなかった結果では記録はそのまま人の番。書ける結果は done（できた。読み直して確かめた時だけ）、partial（一部だけ）、absent（見つからない）、refused（断られた）の4つ。done のほかは、人が確かめる状態へだけ進められる（この業務の AI の手順が始まる状態と、終わりの状態へは進められない。会社が別に決めた自動の仕事は、人が押した時と同じく、その状態から始まる事がある）。もうある・分からない・人が要る・動かなかった時は書けず、記録はそのまま人の番になる。結果はアプリが決め、サーバーが書き込みの控えと照らす。AI の言葉では進まず、この手順の相談の AI はその記録を自分で進められない（番号などを残す、状態の変わらない操作はできる）。操作の決まりは on_sent と同じ。どの作業がこの記録のためかは、作業を始める時に付く印で決まる。印の無い作業、届いたか分からない書き込みが残る時、同じ待ちの作業どうしで結果が違う時は進まない。今のアプリはまだ結果を伝えないので、伝えるアプリが出るまでは、人が記録の画面で押す。この項目を知らないアプリは、画面（ui）のある版の画面を出さないので、画面のある版には、使う人全員のアプリが新しくなってから書く',
    opens_on: '手順の記録を、出来事から自動で1件作る（for と start: ai_turn の手順だけ）。{ minutes_read: { field: 会議を入れる欄 } } で、社外の人がいて、どの記録にもつながっていない会議の議事録が読まれた時に、読んだ人の担当で、1会議に1回だけ。その後つながりが選ばれたら動かない。型には会議を入れる欄（kind: record, target: meeting）と、人の欄だけの audience が要る。作られた記録は、担当の人が押す（お願いを承認する・メールを送る）か、記録の画面で部署に出すまで、本人だけに見える。その型の手順の tools に files_write は書けない',
    runs_as: 'この手順を動かす・使う人（[{ type: role, id: 役割の名前 }] か { type: user, id: … }。役割は roles に書いたもの）。会社の管理者が選ぶ時に、その人たちが先に選ばれた形で出る（決めるのは管理者）。when の手順には書いておく',
  },
  step_send: {
    slot: 'この送る物の名前（rests_on で指す）',
    kind: 'mail 準備したメール／operation つなぎ先の操作の、承認のお願い',
    operation: 'kind: operation の時だけ書く。このプラグインが使うつなぎ先の操作（読むだけの操作は書けない）',
    rests_on: '前の物のうち、送れてからでないと送らない物。省くと前の全部（メールも、ほかの人の OK を待つ）。待たないなら []。optional の物を AI が準備しなかった回は、それを待たずに送る',
    optional: 'true なら、AI が準備しない回があってよい。省くと、1つでも無い回はまとめて押せない',
  },
  step_procedure: { default: '手順書のファイル', overridable: 'true なら、会社が自分の Skill に置き換えられる' },
  state_point: { type: '型の名前', state: 'その型の状態' },
  compute: {
    label: '画面に出す名前',
    description: '何を答えるか',
    input: '呼ぶ人が渡す値',
    output: '答えの名前と種類。書いた物をちょうど全部返す',
    reads: '関数が読む型。呼んだ人が読める記録の id・title・state・欄が渡る（つながりは渡らない）',
    table: '条件の表で答える。まずこちら',
    function: '表で書けない計算の .js。通信・時刻・乱数は使えない',
  },
  program: {
    label: '画面に出す名前',
    description: '何をするか（AI が読む）',
    input: 'AI が渡す値とファイル',
    function: 'programs/<名前>.js。1つにまとめた形で、async function main(input) が { files: [{ name, data }], note } を返す。通信・ファイル・時刻を待つ仕組みは無い',
  },
  program_input: { kind: '値の種類。files は会社フォルダのファイル（順番どおりの名前と中身）', label: '画面に出す名前' },
  compute_input: { kind: '値の種類', label: '画面に出す名前' },
  compute_output: { kind: '答えの種類。list は並び（関数だけ）', of: 'kind: list のとき、1つ分の中身（名前: 種類）', label: '画面に出す名前' },
  compute_table: { rows: '上から順に見て、条件が全部当たる最初の行が答え', otherwise: 'どの行にも当たらないときの答え。必ず書く' },
  compute_row: { when: '条件。input の名前: 値、または { gt: 15 } のような比べ方', then: '答え。output を全部書く', note: 'この行の理由（読む人のため）' },
  compute_when: { eq: '同じ', ne: '同じでない', gt: 'より大きい', gte: '以上', lt: 'より小さい', lte: '以下', in: '並びのどれか' },
  document: {
    label: '資料の名前（見積書など）。ファイルの名前にもなる',
    type: '元の記録の型（このプラグインの型）',
    template: 'ひな形のページ（ui/ の .html）。入れる場所に data-acb-value・data-acb-each の印を書く',
    compute: '金額を出す業務の関数',
    input: 'その関数の input の名前: 記録の欄の名前。全部書く',
  },
  sheet: { label: '管理者の画面に出す表の名前', type: '写す記録の型（このプラグインの型）', fields: '写す欄。文字・数・日付・選択の欄だけ。番号と名前の列は ACB が先頭に足す' },
  object: { record_type: 'この対象から作る記録の型。記録にしないなら {}' },
  operation: {
    who: 'だれが頼めるか。人の欄か viewer / ai / dept_manager / admin か role:<役割>',
    decision: 'true なら、判断として記録に残す',
    note: '理由を書いてもらうか',
    policy: 'auto そのまま書く／prior 先に承認をお願いする／off 使わない',
    moves_money: 'お金が動く操作。いつも先に承認が要る',
    via: 'どこから呼べるか。画面から頼むなら plugin を入れる',
    similar: '新しく作る前に、似た記録を承認の画面で見せる',
  },
  operation_similar: { by: '何で似ているとみるか', search: 'つなぎ先の探す操作', status: '見せる状態の欄' },
  mapping: {
    people: '人の表。{ 表の名前: { 外の番号: メンバーの id } }。1人は1行だけ（書き戻す時の番号が決まるように）',
    policy: '欄か、作る操作ごとの、書き方の決まり。auto そのまま書く／prior 先に OK をもらう／off 書かない。省いた時は、欄ならプラグインの field_policy_defaults、それも無ければ prior。作る操作なら operations の policy、それも無ければ連携の宣言のまま（auto の事がある）',
    approval_by: 'prior の時に、だれの OK で書くか。欄か、作る操作の名前: 人（省いた時は、下の「だれの OK になるか」）',
    closing_stages: '受注・失注になる段階。型の欄 stage（この名前だけ）の選択肢の並び。ここへ動かす・ここから戻す書き込みは、必ず先に OK をもらう。書くまで stage は auto にできない',
    unattended: '自動で進んだ回が、外へどこまで書くか',
  },
  mapping_object: {
    visible_to_folder: '入れた記録を見られる部署のフォルダ。全社に見せるなら null と書く（省くと、保存の時に断られる）',
    import: '取り込む範囲',
    fields: '型の欄: 外の項目。書いた物だけを読む・書く。型の server の欄と、title・summary',
    links: '型のつながり: { from_association: 外の結びつきの名前 }。相手の対象も、この表に要る',
  },
  mapping_import: {
    pipelines: '取り込む外の「流れ」の番号の並び。省くと全部',
    updated_within_days: '外で最後に変わった日時が、取り込む時から数えて何日前までの物か（作った日や予定日ではない）。省くと、いつの物でも',
    max: '1回に見る件数の上限。外で変わったのが新しい順に見て、超えた古い物は入らない（管理画面に「途中まで」と出る）',
  },
  mapping_field: {
    from: '外の項目の名前',
    write: 'true なら、この欄を外へ書き戻せる。省くと読むだけ',
    values: 'kind: choice の欄に要る。{ 外の値: ACB の値 }。書き戻す欄では、1対1にする',
    people: 'kind: person の欄に要る。people にある表の名前',
  },
  setting: {
    label: '画面に出す名前', kind: '値の種類', default: '会社が変えないときの値', min: '小さい方の限り', max: '大きい方の限り',
    options: 'kind: choice の選べる値', option_labels: '選べる値の画面での名前', connector_role: 'kind: connector の、つなぎ先の役目',
  },
  upgrade: { from: 'どの版からの入れ替えか', at: '途中の仕事を移してよい型と状態' },
  type: {
    label: '画面に出す名前',
    version: '型の定義の番号。欄や操作を足したら上げる。消す・意味を変えるのは断られる',
    implements: '共通の型。work を書くと「あなたの番」と担当の仕組みにのる（要る欄は下の「共通の型」）',
    storage: 'server 記録は ACB だけ／file 会社のフォルダのファイル（省くとこれ）／either 両方。業務の記録はふつう server',
    fields: '記録の欄',
    links: 'ほかの記録やファイルへのつながり',
    states: '状態。仕事が今どこかを表す',
    state_labels: '状態の画面での名前',
    initial: '始まりの状態。省くと states の1つ目',
    final: '終わりの状態。だれの番でもなくなる',
    create_states: '始まりの状態のほかに、作るときに選べる状態',
    proposal_states: '案だけの状態。だれの番にもならず、知らせも出ない',
    place_follows: '見える範囲をそろえる相手（親）へのつながりの名前',
    auto_match: '共通の型 actor の記録を、同じ相手として自動でまとめるか',
    actions: '状態を動かす・欄を変える操作。記録を変える道はこれだけ',
    rules: '決まり。欄の値がこうなら、この欄が要る。どの道から書いても同じに見る',
    create_who: 'この型の記録を作れる人。anyone・admin・dept_manager（置く部署の）・role:<このプラグインの役割>・ai（書いた時だけ AI も作れる）。省くと今まで通り',
    unique: '同じ物は1つだけ、にする欄の組み合わせ（例: 案件×月）。どの道から作っても・直しても、サーバーが2つ目を断る',
    audience: 'この型の記録を見られる人をしぼる。- field: <この型の人の欄>（今その欄の人）・- role: <このプラグインの役割>（今その役割の人）。ほかの決まりに重ねてしぼるだけ。管理者は通る。名前を挙げた欄は who に anyone の操作で変えられない。あとからやめる・変えるのは断られる。省くとしぼらない',
    waits: '待ち。この状態のまま、決めた時間がたったら知らせる。知らせるだけで、状態は変えず、待っている相手には何も送らない',
    description: 'この型の説明',
  },
  type_unique: {
    fields: '組み合わせる欄（1〜4個）。この型の server の欄で、choice・text・number・date・boolean・person・record。どれかが空の記録は数えない',
    say: '2つ目を断られた人が読む文。省くと「同じ物がもうあります」',
  },
  type_wait: {
    state: '待つ状態。state_labels に名前が要る（知らせの文に出る）。入った時から数え、状態が変われば消える。60日を過ぎた記録は知らせない（入った時から。after に past を書いたら、その日付から）',
    after: '待つ長さ。{ working_hours: 1〜90 } か { business_days: 1〜20 }。働く時間（営業日の9〜18時）だけを数え、知らせもその間だけ。日付の欄を過ぎてから数えるなら { past: <この型の date の欄>, business_days: 1〜20 }',
    every: 'くり返す時だけ business_day と書く。止まっている間、営業日ごとに1回、朝9時までに過ぎた物をまとめて1人に1件知らせる。省くと1回の待ちに1度',
    notify: '知らせる人。この型の人の欄の並び。今その記録を見られる人にだけ届く',
    say: '何を待っているか（100文字まで）。「…のままです。」のあとに出る。急がせる言葉は書かない',
  },
  type_rule: {
    when: 'どんな値の時の決まりか（欄: 値、{ in: [...] }、{ gte: 100 }）。並べた全部に当てはまる時',
    need: 'その時に要る欄と値。入っていればよいなら { filled: true }',
    say: '断られた人が読む文。どうすればよいかを書く',
    ok_by: 'when に入れる書き込みに、だれの OK が要るか。role:<このプラグインの役割>・dept_manager・admin。頭に other: を付けると（other:role:approver）、頼んだ本人の OK は数えない（管理者も自分の分には出せない）。書いたら need は省ける',
    skippable: 'OK を省いてよい一番外の範囲（ok_by と一緒に）。up_to に数・日付の欄は { lte: 値 }、選ぶ欄は { in: [...] }、per_day に1日の最多。OK を出す人がこの中で範囲を決めた時だけ省ける。up_to の欄を変える書き込みにも OK が要る',
  },
  field: {
    label: '画面に出す名前',
    kind: '値の種類（下の「欄の種類」）',
    source: 'server ACB に置く（省くとこれ。操作で変えられる）／file 記録のファイルの文章から読む',
    options: 'kind: choice の選べる値。英小文字',
    option_labels: '選べる値の画面での名前',
    target: 'kind: record の、相手の型',
    money: 'お金の欄。つなぎ先への承認のお願いを通してだけ書ける。ACB の中だけの型では、だれも書けない欄になる',
    on_create: '作る時に入れさせない印。refuse だけ。どの入口から作っても、渡すと断られ、入れるのは作った後の型の操作だけ。後から外せない',
    seen_on_site: 'サイトに出ている状態（承認待ち・承認済みなど）を残す欄の印。kind: choice の欄に書く。中身は下の「seen_on_site」',
  },
  field_seen_on_site: {
    key: '番号の欄。この番号の物の状態だけを使う',
    page: 'その物のページのアドレスを入れる欄',
    at: '見た日時を入れる欄（kind: datetime）。状態の欄と同じく on_create: refuse が要る',
    action: '状態と見た日時を残すだけの操作の名前。who に ai を入れる。担当の欄がない型では、見に行ける人も入れる（who: [anyone, ai] など）',
    words: '選択肢ごとの、サイトに出る言葉。実演で見たとおりに写す。書いていない言葉の時は「分からない」になり、何も残らない',
    state_heading: 'サイトで、全体の状態に付いている見出し。実演で見たとおりに写す。1人分や1段分の見出しは書かない',
    key_heading: 'サイトで、番号に付いている見出し。番号が数字だけなら必ず書く。省くと、似た番号がほかにも出ているページは「分からない」になり、見るたびに人が確かめる',
    lists: '番号が並ぶ一覧のページのアドレス。書いた順に見て、番号と状態が読めた所で止まる（最後に、その物のページ）。状態ごとに一覧が分かれるサイトや、1件ずつのアドレスがないサイトに書く。どこにもない時は「分からない」で、終わったとは決めない。1つのサイトの物だけ、5個まで。key_heading も要る',
    means: '選択肢ごとの、待っている人にとっての意味。waiting＝まだだれかを待っている、done＝終わった、cannot_go_on＝差し戻しや取り下げで、このままでは進まない。催促は waiting の時だけ送る。書いていない選択肢の時は送らない',
    turn: '待っている間、いまだれの番かの読み方。何人もが順番に承認する物の催促に使う。1人だけで終わる物は { only_one: true }',
    route: '申請を送る直前のページに出る、段と人の表の読み方。催促のカードの「段と人」を、サイトに出ているとおりに入れる。書かないか読めない時は、AI が読んだ物がカードに出る',
  },
  field_seen_turn: {
    who: 'サイトで、いま待っている人の名前に付いている見出し（「いまの承認者」など）。もう承認した人も並ぶ見出しは書かない。who と step のどちらかは要る',
    step: 'サイトで、いまの段の名前（1次承認など）に付いている見出し。人の名前が出ないサイトでは、これだけを書く',
    none: 'だれの番でもない時に出る言葉（「なし」など）',
    after: '人の欄と同じ行に並ぶ、ほかの見出し（申請日など）。表の見出しが見出しとして作られていないサイトだけに要る。書いていない物が続くと、2人目の名前かもしれないので「分からない」になる',
    state: 'その物のページに出る「段の表」で、段（2人の段なら1人）ごとの状態に付いている見出し。書くと、段の表から読む形になる。step と who も要る。表は必ずその物のページで読み、読めない時に一覧の段の名前で代わりにすることはない',
    waiting: '段の表で、承認を待っている時に出る言葉。まだ番が来ていない段にも同じ言葉が出るサイトでは「分からない」になる',
    done: '段の表で、承認が済んだ時に出る言葉',
    later: '段の表で、まだ番が来ていない段に出る言葉',
    skipped: '段の表で、飛ばされた段に出る言葉',
    returned: '段の表で、差し戻した時に出る言葉',
    empty: 'later だけ。段の表で、状態の欄が空なら、まだ番が来ていない段とする。書かないと、空の欄があると「分からない」になる',
    latest: '差し戻しのたびに段の表が増えるサイトでの、今の回の表。top＝いちばん上、bottom＝いちばん下。書かないと、表が2つある時は「分からない」になる',
    number: '段の表で、段の番号に付いている見出し。書くと、上から順に並んでいるかも確かめる',
    same_name: 'one_step だけ。段の表で、同じ段の名前が続く行を1つの段とする（2人の段で、名前が行ごとに出るサイト）。段の欄がまたがっているサイトと、番号があるサイトには要らない',
    how: '段の表で、決まり方（全員か、だれか1人か）が別の列に出る時の、その見出し',
    all: '段の表で、全員の承認が要る段に出る言葉',
    any: '段の表で、だれか1人が承認すれば進む段に出る言葉',
    look: '段の表で、確認だけの段に出る言葉',
    only_one: '1人だけで承認が終わり、途中で別の人に替わらない物の印（true だけ）。書くと、だれの番かはサイトから読まない',
  },
  field_seen_route: {
    step: '表で、段の名前（1次承認など）に付いている見出し',
    who: '表で、その段の人の名前に付いている見出し',
    number: '表で、段の番号に付いている見出し。書くと、上から順に並んでいるかも確かめる',
    none: 'まだ人が決まっていない段に出る言葉（「未選択」など）',
    how: '決まり方（全員か、だれか1人か）が別の列に出るサイトでの、その見出し。段の名前と同じ所に出るなら書かない',
    all: '全員の承認が要る段に出る言葉',
    any: 'だれか1人が承認すれば進む段に出る言葉',
    look: '確認だけの段に出る言葉。この段の人には催促しない',
    same_name: 'one_step だけ。同じ段の名前が続く行を1つの段とする（2人の段で、名前が行ごとに出るサイト）',
  },
  link: {
    label: '画面に出す名前',
    target: '相手の型。ファイルなら file',
    interface: '相手を共通の型で書くとき（target とどちらか一方）',
    cardinality: 'one 1つだけ／many いくつでも（省くとこれ）',
    inverse: '相手の側から見たときの名前',
    origin: 'true なら「どこから来たか」。作るときに付け、あとで変えない',
  },
  action: {
    label: 'ボタンに出す名前（押すと起きること）',
    from: '押せる状態。省くとどの状態でも',
    to: '押した後の状態。省くと状態は変わらない',
    who: 'だれが押せるか（下の「who に書ける言葉」）',
    who_fallback: 'who に書いた人の欄がだれも指していないときだけ押せる人',
    who_unless: 'この条件のあいだは押せない who。例: { "role:desk": { fee_level: over } }',
    notify: '知らせる人の欄か、人の引数',
    attach: '一緒に残すファイルのつながり',
    note: 'メモ。none 聞かない（省くとこれ）／optional 書ける／required 必ず書く',
    history_line: 'true なら記録の経緯に1行足す',
    decision: 'true なら、判断として記録に残す',
    approval: '承認のお願いは作らない。prior は、プラグインの画面から押せず、あとで元に戻せないという印。人の承認は状態と who で作る',
    args: '押すときに入れる値。同じ名前の欄に入る。optional に書いた物のほかは全部要る（空のままは不可）',
    optional: 'args のうち、渡さなくてよい物。渡さない欄は今の値のまま。hand_to・notify で使う引数は書けない',
    hand_to: '次に動く人（next_actor）にする人の欄。共通の型 work だけ',
    ok_from: '「だれの OK か」を書けば、代わりに押せる人の欄',
    links: '押すときに付け替える、記録へのつながり',
    via: 'どこから押せるか。省くと screen と run。自分の画面のボタンにするなら plugin を入れる',
    ai_on_request: '本人が自分の AI に頼めば、AI が代わりに押せる人の欄（本人の設定がオンのとき）',
  },
  case: {
    name: '何を確かめるか、一文で',
    kind: 'example こうなる／counterexample こうならない',
    why: 'なぜ大事か',
    steps: '手順の並び。どのケースも見本の会社の最初の状態から始まる',
    example: '本人が言った例（省ける）。例: { says: 10台のうち6台だけ届いた → 残り4台と出る, story: { id: 仕事の説明の名前, version: 3 }, start: <id>.sample.json }。承認は、手順・この例・説明の版・見本の会社の中身をまとめて守り、どれかが変わると認め直し',
    approved: '人が書く承認。AI は書かない',
  },
  case_step: {
    act: '型の操作を押す。版は自動で付く。例: { as: u-aoki, act: finish, record: task-000001, args: { hours: 4 }, expect: { status: 200 } }',
    read: '記録を1件読む。見えない人は 404。例: { as: u-aoki, read: task-000001, expect: { status: 404 } }',
    list: '型の記録を探す。例: { as: u-aoki, list: task, state: open, expect: { total: 2 } }',
    count: '型の記録を数える（書き方は list と同じ）',
    screen: '画面が橋を呼ぶのと同じ呼び出し。例: { as: u-aoki, screen: { op: records.query, args: { type: task } }, expect: { status: 200 } }',
    compute: '業務の関数の答え。例: { as: u-aoki, compute: fee, input: { days: 2 }, expect: { answer: { fee: 100 } } }',
    operation: 'つなぎ先への操作を頼む（つなぎ先があるとき）。件名など、記録の欄でない物は input に書く',
    approve: '前の手順の save の承認のお願いに OK を出す',
    approval: '前の手順の save の承認のお願いを見る',
    reconcile: '届いたか分からない送信を、つなぎ先で確かめる',
    outside: '練習用のつなぎ先の値を、外で変わったことにする',
    fault: '練習用のつなぎ先に、わざと失敗させる',
    sink: 'つなぎ先に届いた書き込みを数える（sink: writes）',
  },
  case_expect: {
    status: 'HTTP の番号。書かなければ成功（2xx）。断られるのは 403、見えないのは 404、変わっていたのは 409',
    code: '断りの種類。例: NOT_ALLOWED',
    outcome: '操作の結果。例: approval-requested',
    state: '記録か承認の、いまの状態',
    total: '件数',
    writes: 'このケースでつなぎ先に届いた書き込みの数',
    answer: '業務の関数の答え。全部がちょうど同じ',
    fields: 'read した記録の欄の値。書いた欄だけを比べる。まだ空の欄は null。人と記録は見本の id で書く。例: { as: u-aoki, read: task-000001, expect: { fields: { hours: 4, assignee: u-aoki } } }',
  },
} as const

export type PlaceId = Exclude<keyof typeof REFERENCE_MEANINGS, 'case_step' | 'case_expect'>

/** When one press sends everything, and when not (`sends`; server/src/services/prepared-press.ts). tests/reference-answers.test.ts holds each to the core. */
export const SENDS_USE: readonly string[] = [
  '使える時: 1件の記録について、自動で進んだ回（人がいない回）が全部を準備し終えた時。その回の本人が、記録のカードで1回押す。',
  '使えない時: 人が始めた相談と、時刻で始まる手順（when）。準備した物は、1つずつ確かめて送る。',
  '書く決まり: メールには tools に outbound_draft、つなぎ先の操作には approvals が要る。メールは1つ、同じ操作も1つまで。',
  '順番: 待つ相手が送れなかった・送れたか分からない時は、それを待つ物だけを送らない。待たない物（rests_on: []）は送る。分からない物は、もう一度送らない。',
  'ほかの人の OK が要る物（だれの OK かは reference mapping）: お願いのまま待ち、それを待つ物も送られない。待たない物だけが先に送られる。',
  '送れた後に記録を進める: メール1つだけの手順なら on_sent に操作の名前を書く。書かなければ、記録はそのまま（人が操作を押す）。',
  '人が中身を直した後: 前に見た中身のままでは送れない。直した中身を見て、もう一度押す。［直す］で AI に頼むと、AI が準備し直した物が新しいまとまりになり、前のまとまりは押せなくなる。',
]

/** Who else may give an OK (`mayApprove`, shared/core/approvals.ts). */
export const APPROVER_NOTES: readonly string[] = [
  '管理者とオーナーは、どのお願いにも OK を出せます。部署の管理役は、self のお願いにも出せます。役割（role:）には出せません。',
  'いくつかの欄を一緒に書く時は、いちばんきびしい人になります（self、dept_manager、role:、admin の順にきびしい）。違う役割が2つ重なると、admin（管理者とオーナーだけ）になります。',
]

/** What an operation's answer holds where its name and arguments do not say it (`reference screen`). */
export const BRIDGE_OP_NOTES: Partial<Record<PluginBridgeOp, string>> = {
  'approvals.status': '返る行は2種類。外への操作のお願い（approvals.request）と、記録の操作の OK（records.request_ok。operation はその操作の名前）。outdated: true の行は、頼んだ後に記録や決まりが変わった物で、OK が出ても書かれない。もう一度頼む',
}

export const FIELD_KIND_MEANINGS: Record<FieldKind, string> = {
  text: '短い文字', long_text: '長い文章', number: '数', date: '日（2027-01-09。時刻つきは 2027-01-09T15:00）', datetime: '日時', boolean: 'はい／いいえ',
  person: '会社の人の id', choice: '決まった選択肢', record: 'ほかの記録の id', tags: '短い言葉の並び',
}

export const WHO_MEANINGS = {
  '<人の欄>': 'その欄に入っている人。例: assignee',
  'role:<役割>': 'plugin.yaml の roles の役割を持つ人',
  'link:<つながり>': 'つながる先の記録を読める人',
  ai: 'AI だけ（人は押せない）。人の who と並べれば両方',
  dept_manager: '部署の管理役',
  admin: '会社の管理者とオーナー',
  anyone: 'この記録を読める人ならだれでも',
  system: 'サーバーだけ。業務のプラグインでは使わない',
} as const

export const VIA_MEANINGS: Record<ActionVia, string> = {
  screen: '本体の画面と、本人の相談の AI',
  plugin: 'このプラグインの画面。押すのは人だけ',
  run: '無人の実行（AI の番の手順）',
}

/** A step's tools: what the step's AI really gets for each name (compared with the app in tests/reference.test.ts). */
export const STEP_TOOL_MEANINGS: Record<string, { means: string; tools: readonly string[] }> = {
  records: {
    means: '記録を読む・作る・ファイルとつなぐ。操作は、手順の型（for の type）で who に ai があるものだけを <型>__<操作> で押せる。ほかの型の操作は、自動で進む時だけ actions に書いた物を押せる。業務の関数は、手順の computes に書いた物だけを <プラグインの id>__calc-<関数> で呼べる',
    tools: ['records_get', 'records_query', 'records_history', 'records_types', 'records_create', 'records_link_file', 'records_unlink_file', 'decisions_record'],
  },
  plugin_operations: { means: 'plugin.yaml の operations を <プラグインの id>__<操作> で頼む。承認が要る物はお願いまで', tools: [] },
  approvals: { means: '承認のお願いを見る。OK は出せない', tools: ['approvals_list', 'approvals_show'] },
  outbound_draft: { means: '送るメールや、社内の1人へ直接送る文の下書きを作る。送れない', tools: ['mail_recipients', 'mail_draft_create', 'mail_draft_update', 'mail_draft_show', 'colleague_message_draft'] },
  web_research: { means: 'Web で調べる', tools: ['WebSearch', 'WebFetch'] },
  files_read: { means: '会社のフォルダのファイルを読む（本人が読める範囲）', tools: ['Read', 'Glob', 'Grep'] },
  files_write: { means: 'ファイルを書く。自動の手順では、その手順の個人フォルダの中だけ', tools: ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'MultiEdit'] },
}

/**
 * The app's other AI tools, which no unattended step has for a procedure to name: a consultation's, and what the app gives a
 * run by itself (`ask_person`, `arrival_read`, `site_read`: when to use them is said by the app, never by a plugin) (compared with the app's own table in
 * tests/procedure-tools.test.ts). A procedure of an `ai_turn` step naming one is refused (procedure-tools.ts).
 */
export const CONSULTATION_TOOLS: readonly string[] = [
  'arrival_read', 'ask_person', 'ask_user', 'browser_browse', 'browser_inspect', 'browser_request', 'browser_site_ask', 'browser_skill_draft', 'browser_work', 'browser_write', 'calendar_event_propose', 'calendar_free_slots',
  'chase_entrust', 'company_list', 'company_read_file', 'company_search', 'correction_report', 'drive_pick_files', 'drive_pick_folder', 'drive_picked',
  'drive_put', 'drive_put_check', 'drive_read', 'inbox_judge', 'inbox_read', 'inbox_reply_check',
  'job_proposal_create', 'job_proposal_places', 'job_report', 'job_step', 'minutes_link_bundle',
  'minutes_propose_bundle', 'minutes_read', 'nudge_propose', 'nudge_text_draft', 'proposal_folder',
  'read_consultation', 'records_ai_turn', 'records_made_documents', 'records_my_turn', 'records_propose_ask',
  'records_propose_hand', 'records_propose_paragraph', 'records_propose_settle', 'records_propose_share', 'records_undo', 'reminders_list', 'reminders_show', 'reply_context', 'request_review', 'screen_mark',
  'search_consultations', 'site_read', 'tabs_list', 'tabs_restore', 'tabs_tidy', 'watch_start', 'web_research', 'work_story_read', 'work_story_write', 'works_propose',
]

/** The sample company's file: typed, so a key added to its type needs a line here before the kit compiles. */
export const SAMPLE_MEANINGS: {
  '（一番上）': Record<keyof Required<SampleData> | 'real', string>
  'people[]': Record<keyof Required<SamplePerson>, string>
  'records[]': Record<keyof Required<SampleRecord>, string>
  real: Record<keyof Required<RealSection>, string>
} = {
  '（一番上）': {
    viewer: '下見の画面を、だれとして見るか（人の id）',
    today: '見本の会社の「きょう」。例: 2026-12-10。下見・画面のテスト・デモで、画面の今日と記録の日時がこの日になる。書かなければ開いた日。テスト会社では使えない',
    people: '会社の人', roles: '役割: [人の id]。使う役割は全部、だれかが持つ',
    settings: '設定の値', records: '記録。1つの型に1件以上', real: 'テスト会社（test・preview --real）だけが読む欄',
  },
  'people[]': { id: '人の id。例: u-aoki', name: '名前（架空）', role: 'owner / admin / member', deptManager: '部署の管理役なら true' },
  'records[]': {
    id: '記録の id。<型>-<6文字以上>。例: task-000001', type: '型の名前', title: '件名', state: '状態。テスト会社では、人が本体の画面から押せる型の操作を順に押して、この状態まで進める',
    fields: '欄の値。人の欄は人の id', links: 'つながり: 相手の記録の id',
    movedDaysAgo: '最後に動いたのが、画面を開いた時から何日前か（0〜3650）。書かなければ、開いた時。下見・画面のテスト・デモだけで、テスト会社では使えない',
    held: '会議（型 meeting）だけ。いつ・だれが出たか: { daysAgo: 今から何日前（テスト会社では 2 日前まで）, attendees: [出た人の id], outside: 社外の人数 }。会議の日時・出席者の欄はここから入る',
  },
  real: {
    connector: 'つなぎ先の包みのフォルダ（つなぎ先があるとき）', audience: 'このプラグインを見られる人の id。書かなければ全員', outsidePeople: 'つなぎ先の人の番号: 人の id（つなぎ先があるとき）',
    mapping: '会社が自分で直した読み替え表のファイル名。見本の会社のファイルの隣に置く。書かなければプラグインのおすすめの表',
  },
}
