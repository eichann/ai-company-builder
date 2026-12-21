# plugin-kit — FDE の道具箱

業務のプラグインを、本体を変えずに作るための道具です。宣言の確かめ（check）、偽の橋の上の下見（preview）、
見本の会社、画面のテスト（test-ui）、本物のサーバーの上の使い捨てのテスト会社（preview --real / test）が入っています。
コマンドの一覧は `src/cli.ts` の先頭にあります。

## 始め方: 2つの見本

```bash
node plugin-kit/bin/acb-kit.mjs create <id> --kind acb-only  --label 名前 --dir <プラグインのリポジトリ>
node plugin-kit/bin/acb-kit.mjs create <id> --kind connector --label 名前 --dir <プラグインのリポジトリ>
```

| `--kind` | 見本 | 中身 |
|---|---|---|
| `acb-only` | `sample/sample-team-requests@0.1.0`（見本の社内の頼みごと） | ACB の中だけで完結（つなぎ先なし・外の仕組みへの操作なし）。型1つ・役割1つ・タブ1つ |
| `connector`（既定） | `sample/sample-corporate-sales@0.1.0`（見本の法人営業） | つなぎ先の記録を使う。手順・承認の要るお金・練習用のつなぎ先つき |

`preview --real`・`test`・`inspect`・`export-demo` は、どちらの形でも動きます。

- つなぎ先のある形: 見本データの `real.connector` に練習用のつなぎ先を書きます。記録は本体の取り込みで作られます。
- ACB の中だけの形: `real` の欄は要りません。記録は本体の「作る」で1件ずつ作られ（同じ名前の記録があってもかまいません）、
  練習用のつなぎ先は動きません（`real sink`・受け入れのケースの `outside` / `fault` は使えません。`sink: writes` はいつも 0）。
  受け入れのケースで記録を動かすときは `{ as: 人, act: 型の操作, record: 見本の id, args: { … } }` と書きます（版は自動で添えます）。
- ACB の中だけの形の、もう一つの見本（キットの CI で毎回 test・test-ui・export-demo を通す）: `sample-acb-only/`
  （見本の案件の作業時間。FDE の原価のプラグインをもとに、型2つ・つながり・何段もの状態・承認済みのケース・デモの台本）。

プラグインのリポジトリの雛形は `templates/plugin-repo/`（CI・README・CLAUDE.md・package.json・tests/ui の見本）です。

## 手元で動かす（CI と同じ並び）

プラグインのリポジトリの CI は、本体を `core/`、プラグインを `plugin/` として同じフォルダに並べて取り出します。
`tests/ui/*.spec.ts` は fixtures を `../../../core/plugin-kit/ui-test/fixtures` から読むので、手元でも同じ並びにします。

```bash
mkdir my-plugin-ws && cd my-plugin-ws
ln -s <本体のチェックアウト（.acb-core-ref のコミット）> core
git clone <プラグインのリポジトリ> plugin
cd plugin
node ../core/plugin-kit/bin/acb-kit.mjs check   <id>@0.1.0 --strict
node ../core/plugin-kit/bin/acb-kit.mjs test-ui <id>@0.1.0 --specs tests/ui
```

プラグインのリポジトリには `"type": "module"` だけの `package.json` を置きます（雛形にあります）。
fixtures が ES module なので、これがないと tests/ui を読めません。

## check の案内

- 型の名前が断られたときは、どの部分が当たったか（プラグインの id の一部か、置き場所を表す言葉か）を添えます。
- 画面が操作の名前を表から引くとき（`acb.call(OPS[kind], …)`）は、ファイルに使う操作を書きます:
  `// acb-kit ops: records.query, records.act`。書いた操作を橋の操作と照らし、案内は出ません。
  書かないときは、確かめられない呼び出しをファイルごとに1回だけ案内します。
  `Object.prototype.hasOwnProperty.call(…)` のような橋でない `call` は数えません。

## 画面に渡す型と欄（hands）

`plugin.yaml` に `hands` を書くと、画面（橋）に渡す型と欄を絞れます。書かなければ今までどおり、自分の型の全部の欄が渡ります。

```yaml
hands:
  bridge:
    mentor_resource:
      fields: [mentor, hours, cost]   # 書かなければ全部の欄
```

- 渡していない欄は、答え（一覧・1件・操作の答えの前後）に出ません。その欄で探す・並べると、断り（`PLUGIN_BRIDGE_REFUSED`）になります。
- 書いていない型は、画面から読めません。
- 偽の橋（preview・test-ui）も本物のサーバーと同じに絞ります。
- `hands` を書いたプラグインは、それを読めない古いアプリ（0.8.10 まで）では画面が出ません。
- `hands.bridge` を書くと、全部をこの宣言に合わせます: 画面から呼ぶ型の操作（`via: [… plugin …]`）や承認をお願いする操作が
  渡していない欄を使うと check で断られます。`linkedTo` / `link` は画面が読める記録から1段だけ。承認のお願いの答えは id だけです。

## 橋の2版（ui.bridge: 2）: 件数・合計・名前・役割・作る

`ui` に `bridge: 2` と書いた画面だけが使えます（古いアプリは画面を出しません。アプリ 0.8.11 から）。bridge: 1 の画面で使うと check が断ります。

| 操作 | 引数 | 答え |
|---|---|---|
| `records.count` | `{ type, by?, state?, fields? }` | `{ total, groups?: [{ value, count }] }`、読み切れない時は `{ tooMany: true }` |
| `records.sum` | `{ type, field, by?, state?, fields? }` | `{ total, count, groups?: [{ value, total, count }] }`（お金の欄は円の整数）、または `{ tooMany: true }` |
| `people.names` | `{ ids }`（1〜200） | `{ people: { id: 名前 } }`。本人が読める記録の、渡している人の欄に入っている人だけ |
| `me.roles` | `{}` | `{ roles: [役割の名前] }`。見せ方のためだけ（できるかどうかはサーバーが決めます） |
| `records.create` | `{ type, title, requestId, fields?, links?, folder? }` | `{ record, reused? }` |

- 数える・足す・分ける（`by`）欄は、渡している欄だけです。空の欄は合計に入りません。
- `records.create` は `hands.bridge.<型>.create` に宣言した作り方だけです。宣言にない欄・つながり・置き場所は断られます。

```yaml
hands:
  bridge:
    mentor_resource:
      fields: [mentor, hours, cost]
      create: { fields: [mentor, hours], place: company }   # place: company / folder（画面が folder を渡す）/ parent（親と同じ場所）
```

- `requestId`（英数字と _ -、8〜64文字）は画面がつける頼みの番号です。同じ番号でもう一度呼ぶと、2件目は作らずに最初の記録を返します（`reused: true`）。
- お金の欄は作る時に書けません（承認のお願いを通します）。承認が要る作成は、まだ宣言できません。

## 業務の関数（compute）と橋の3版（ui.bridge: 3）

決まったルールで答えを出す所（「割引15%超は部長の承認」「候補の順番」）を、`plugin.yaml` の `compute` に書きます。
画面からは `acb.call('compute.run', { name, input })` で呼び、答え `{ answer }` を受け取ります（`ui.bridge: 3` の画面だけ。アプリを出し直してから使えます）。
同じ答えを、横の相談の AI や外の AI からも同じ口で出すためです。

```yaml
compute:
  discount_approval:
    label: 値引きの承認の要否
    input:
      discount_rate: { kind: number, label: 値引き率（%） }   # number / text / boolean / date
    output:
      needs_approval: { kind: boolean }
      approver: { kind: text }
    table:
      rows:                                                    # 上から順に、条件が全部当たる最初の行が答え
        - when: { discount_rate: { gt: 15 } }                  # eq / ne / gt / gte / lt / lte / in。範囲は { gt: 10, lte: 15 }
          then: { needs_approval: true, approver: 部長 }
      otherwise: { needs_approval: false, approver: "" }       # どの行にも当たらない時（必ず書きます）
```

- まず**表**で書きます。表はプログラムではないので、キットもサーバーも同じ物を読み、同じ答えになります。
- 表で書けない計算は `function: functions/<名前>.js` に書きます（`function compute(input, rows) { … }` が答えを return）。
  他のファイル・外への通信・時刻・乱数は使えません（日付が要るなら input で受け取ります）。記録を使うなら `reads: [型]` に書くと、
  呼んだ人が今読める記録だけが、画面に渡している欄だけで `rows.<型>` に入ります。
  キット（preview・test-ui・`acb-kit compute`）は、サーバーが確定の時に使うのと同じ囲い（QuickJS、版を固定）で関数を動かします。
  1回の時間・大きさ・深さに上限があり、超えると何が起きたかを言って止まります。デモ（export-demo）では、関数はページの中でそのまま動きます。
- 渡す値は `input` に書いた名前・種類だけです。違うと、どこをどう直すかを書いた断り（`COMPUTE_INPUT`）が返ります。
  関数が止まった・決めた形で答えなかった時は `COMPUTE_FAILED`、読む記録が多すぎる時は `COMPUTE_TOO_MANY` です。
- **テスト**は受け入れのケースに書きます。`- { as: 人, compute: 関数の名前, input: { … }, expect: { answer: { … } } }`。
  `acb-kit compute <版のフォルダ>` はサーバーなしで compute の手順だけを動かし（関数のテスト）、`acb-kit test` は同じ手順をテスト会社で動かします（関数の手順をテスト会社で通すのは、サーバーが関数を確かめ直せるようになってから）。

## 画面のテスト

`test-ui` はどの画面も開き、橋に断られる呼び出し・外への通信・エラーのほか、画面に「null」「undefined」と
出ていないことを確かめます（値のない欄は null で届きます）。プラグイン自身のテストでも、
`strayEmptyValues(await frame.locator('body').innerText())` で同じことを確かめられます。

## ACB なしで見せるデモ（export-demo）

```bash
node ../core/plugin-kit/bin/acb-kit.mjs export-demo <id>@0.1.0 --out demo.html
```

**本物の ACB の画面**（左の「とまり」、右の「AIへの相談」、本体の送る前の確かめ、記録のカード）の中に、プラグインの画面を
本物の枠で出し、見本の会社・台本と一緒に1枚の HTML にします（約 8 MB）。ブラウザ（スマホでも）で開くだけで動き、
どこにもつながりません（ページの決まり（CSP）がネットワークを断ります。AI もサーバーも使いません）。
上に「デモの案内」の帯が1本付きます。デモの中で ACB でないのは、この帯と、「デモ」と書いた窓だけです。

- 本体の画面は、本体のチェックアウトの `client/tests/plugin-demo` から組み立てます（初回は 20 秒ほど。同じ本体なら使い回します）。
  そのため、プラグインのリポジトリの CI は本体の client も入れます（雛形の CI に入っています）。
- 見せられる画面は、タブと記録のカードの画面です。ファイルの操作の画面と、承認の確かめ（`confirm` の `action: approve`）は、まだ見せられません（書き出す時に断ります）。

- **台本**は `demo/script.yaml` に書きます（書き方は `src/demo/script.ts` の先頭、見本は
  `sample/demo/sample-corporate-sales/`）。見る人は［次へ］で進み、画面のボタンを自分で押すこともできます。
- 同じ台本は `test-ui` が画面のテストとして動かします（`demo/script.yaml` があれば自動で）。画面が変わって
  台本と合わなくなると、プラグインの CI が落ちます。
- **AI の出力（記録）**: 手順の `ai:` に、テスト会社（`preview --real`）で AI が出した答えを写したファイルか、
  手で書いたファイルを置きます。デモでは「AI の出力（記録）」の印をつけて再生します。
- **感想**: 見る人は画面ごとに「ここが分かりにくい」を書き、［ファイルに書き出す］で JSON のファイルにできます
  （どこにも送りません）。
- **見本のデータだけ**: 見本データ（`<id>.sample.json`）以外からは書き出しません。台本・AI の出力・画面に、
  見本にない本物らしいメールアドレスや電話番号があれば断ります（例には `example.com` などを使います）。

## AI が動く画面のデモ（Rundown 型）: 実行の出来事を再生する

画面を押すと AI が動き、進み具合が流れ、AI が聞いてきたらボタンで答え、成果物が出て、送る前に本体の確かめの窓が開く。
そういう画面を、**AI もサーバーも使わずに**、1枚の HTML で見せられます。AI の動きは「出来事の台本」を再生します。

- 見本: `sample-show/`（番組づくり（見本）。① ネタ → ② 専門家 → ③ 準備 → ④ 台本。段階ごとに専用の画面があり、決める所で AI が止まって聞きます。横の相談つき）。
  これを写して始めてください。キットの CI が毎回 test-ui と export-demo を通しています。
  書き出した見本は、キットのフォルダで `node bin/acb-kit.mjs export-demo sample-show/sample-show-making@0.1.0 --out デモ.html` で作れます。
- 出来事の形は ACB の約束（`shared/core/run-events.ts`、版 2）です。本物の実行の仕組みも同じ約束で出来事を送るので、
  画面はそのままで本物につながります（アプリに入るのは、本物ができてアプリを出した後です）。
- **アプリを出す必要はありません。** 今のアプリは `acb.runs` などを「まだ無い操作」として断ります。`check` はそのことを「参考」で知らせます（直すところにはなりません）。

### AI への相談は ACB の物（画面には作らない）

AI と話す場所は、いつも ACB の「とまり」と右の「AIへの相談」です（12/21 オーナー）。送る前の確かめが本体の窓なのと同じで、
**プラグインの画面に相談の欄（入力欄やチャットの並び）を作ってはいけません**。作ると `check` が知らせます（`ui-chat`）。
画面がするのは2つだけです。

| 呼び方 | すること |
|---|---|
| `acb.screen.context({ recordId, fields, selected })` | 「いま見せている物」を ACB に伝えます。記録の番号と、見せている欄の**名前**、選んでいる記録だけです（値は渡しません。相談の AI がその人の権限で読み直します）。渡していない欄の名前や、読めない記録は断られます |
| `acb.consult.watch(出来事ごとの関数)` | 相談の AI が道具で出した物を受け取ります。`consult_show`（候補カードなど。画面が好きに描きます）と `consult_changed`（その記録が変わったので読み直します）。相談の問いと答えの文は画面には来ません |

台本の `consult:` の `does:` に、相談の AI の道具を書きます。デモでは本物の「AIへの相談」に道具の行が出て、その結果が画面に届きます。

```yaml
consult:
  - q: 依頼を断られたら、次はどうする？
    a: 候補の2人目に同じ形で頼めます。ほかにも1人、画面に出しておきました。
    does:
      - tool: ほかの専門家の候補を出す                              # 相談の欄に出る道具の行
        show: { shape: guest_cards, title: ほかの候補, data: runs/more-guests.json }
      - tool: 収録の「切り口」を直す
        act: { record: episode-000001, action: set_angle, args: { angle: … } }   # AI ができる操作（who に ai、via に screen）で、記録を変える
```

### 画面の側: `acb.runs`

`ui/acb-bridge.js`（`acb-kit sync-parts` で最新にします）に入っています。見た目は自由です（ACB は決めません）。

| 呼び方 | すること |
|---|---|
| `acb.runs.start(recordId, 手順の名前)` | その記録で手順を始めます。`{ runId }` が返ります（同じ記録・手順に自分の終わっていない実行があればそれが返り、ほかの人の実行があれば断られます） |
| `acb.runs.list(recordId)` | その記録の実行（自分の物）を新しい順に。画面を開き直した時に、続きを読むのに使います |
| `acb.runs.watch(runId, 出来事ごとの関数, { onState })` | 出来事を1つずつ順に渡します。終わったら自分で止まります。知らない種類は `{ notYet: true }` で来ます（何も出さないか、静かな1行を出します） |
| `acb.runs.answer(runId, waitId, { choice })` / `{ text }` | AI の問いに答えます（1回だけ。2回目は断られます） |
| `acb.runs.confirm(runId, waitId)` | 本体の確かめの窓を開いてもらいます。**送る・承認は画面では押せません**（窓は本体の物で、自動でも開きます） |
| `acb.runs.stop(runId)` | 止めます。続けるのは本体の画面からだけです（今のデモには続けるボタンがないので、止めた実行はデモでは続けられません） |

出来事の種類（版 1）: `run_started`（始まった）・`activity`（進み具合の1行）・`said_ai`（AI の一言）・`show`（候補カードなど、形はプラグインが決めるデータ）・
`ask` / `answered`（問いと答え）・`deliverable`（成果物）・`confirm` / `confirmed` / `cancelled`（送る前の確かめと、その結果）・
`confirm_unsure`（送れたか分からない。分かるまで止まる）・`milestone`（区切り）・`run_stopped` / `run_resumed`・`run_done` / `run_failed`（実行の居場所を表す `run_` の付く種類は、本体が実行の今の状態から作ります。サーバーの中の「実行の記録」とは別の物です）。
描き方の見本は `sample-show/sample-show-making@0.1.0/ui/` です（`index.js` が外側、`stages/` が段階ごとの画面）。

### 1つの段階に、1つの画面

AI の出来事を上から並べるだけの画面を、全部の段階で使い回さないでください。段階ごとに人がすることが違うので、画面の形も変えます。

| 段階で人がすること | 合う形（見本の画面） |
|---|---|
| 案を見比べて1つ選ぶ | 案を横に並べ、同じ項目の高さをそろえる（① ネタ） |
| 人とやりとりする | 左に相手と今の状態、右にやりとり（② 専門家） |
| 抜けなく済ませる | 日ごとの予定表。AI がしたことと、人がすることを分ける（③ 準備） |
| 読んで直す | できあがりの形のまま見せ、文字を押してその場で直す（④ 台本） |

- 段階の見出しは、いつでも全部押せるようにします。終わった段階は決まったことを見せ（ボタンは出さない）、まだの段階は「次に何をするか」を書きます。空の画面にしません。
- 段階が進んだら、画面も次の段階に移します。ただし、人がほかの段階を見ている時は動かさず、「どこで待っているか」を1行で知らせます。
- AI の作業の様子は、下の1行にまとめます。主役は、その段階の中身です。くわしい記録は押すと開きます。
- 開いている段階の欄の名前を `acb.screen.context` で伝えます。相談の AI は、いまどの段階の話かが分かります。
- 終わった段階には、答えるボタンを出しません。答えられるのは、記録がいまいる段階だけです。
- 人が文字を直している間に AI の出来事が来ても、書いている文を消さないようにします。直した文が保存できるまで先へ進ませず、保存できなければ書いた文を添えて知らせます（見本の `index.js` の `draw`・`save`・`goOn`。テストは `sample-show/tests/ui/`）。
- ファイルは `ui/stages/` に段階ごとに1つ。新しい段階は、ファイルを1つ足して `index.html` に1行書きます。
- 画面の幅は、右の「AIへの相談」が開いていると 600 くらいになります。その幅でも読めるか確かめてください。

### 台本の書き方

`demo/script.yaml` に、手順ごとの実行の台本（`runs:`）と、横の相談の問いと答え（`consult:`）を足します。

```yaml
runs:
  topic_pick: runs/topic.yaml        # plugin.yaml の steps の名前 → 実行の台本のファイル
consult:
  - { q: この3案で、いちばん弱いところは？, a: 案3は計算の話が多く… }
steps:
  - title: 収録を開く
    screen: タブ「番組づくり」
    press: { button: AI にネタを探してもらう }   # 画面のボタン
    then: [案1で行く]                           # AI が問いを出すまで待って確かめます
  - title: AI に相談する
    consult: この3案で、いちばん弱いところは？   # 本物の「AIへの相談」に送って答えを待つ手順（then も書けます）
  # …（ここに「案1で行く」「見本 一郎さんに頼む」を押す手順。全体は sample-show/demo/script.yaml）
  - title: 依頼メールを送る
    press: { sheet: 送る }                       # 本体の送る前の確かめ（本物のメールのカード）。送る＝［確かめて送る］→［この内容で送る］、この下書きを捨てる、やめる（閉じるだけで、実行は待ったまま）
```

実行の台本（`runs/topic.yaml`）は、出来事を上から順に書きます。各行に `pause:`（その前に待つミリ秒）を書けます。

```yaml
label: ネタを決める
events:
  - activity: 今週のニュースを集めています
    icon: search
  - show: { shape: topic_cards, title: ネタの候補, data: topic-cards.json }   # data は JSON のファイルか、その場に書く
  - ask: どの案で行きますか？
    choices: { t1: 案1で行く, t2: 案2で行く }
    freeText: true                                  # 書いて答えてもよい問い
    then:                                           # 答えごとの続き（書いた答えは text）。そのあと下へ続きます
      t1: [{ act: { action: decide_topic, args: { topic: …, angle: … } } }]
  - deliverable: { form: document, title: 企画メモ, lines: [ … ] }
  - confirm: { action: send, title: 依頼メールを送る }
    sheet: { to: guest@example.com, subject: …, body: …, attachments: [ … ] }   # 本体の窓に出す中身（デモだけ）
    then: { sent: [ … ], discarded: [ … ] }
  - run_done: ネタが決まりました
```

- 書けるのは AI が出す物（`activity`・`said_ai`・`show`・`ask`・`confirm`・`milestone`）と、記録・成果物・終わり（`deliverable`・`run_done`・`run_failed`）、
  記録を変える `act` だけです。答え・送った結果は、見る人が押した時にデモが出します（台本には書けません）。
- `sheet` の中の `{{欄の名前}}` は、その記録の欄の今の値に置き換わります（例: `to: "{{guest_email}}"`）。本物の本体も、自分の下書きを読み直して窓に出します。
- `act` は型の操作のうち、AI ができる物（`who` に `ai`）だけです。見本の画面は、実行が終わった時に記録が次の手順のある状態に進んでいれば、その手順を自分で始めます。
- 書き出す前に、どの答えの道も約束どおりかを確かめます（選ぶものも書く欄もない問い、送る前の確かめに `sheet` が無い、などは断ります）。
- 連絡先は見本データにある物か、`example.com` などの例示用のドメインだけです（本物らしいアドレス・電話番号は断ります）。
- 下見（`preview --serve`）と画面のテストでも、同じ実行の台本（`runs:`）が再生されます。下見には確かめの窓も相談もないので、送る所で止まったままになります（窓と相談は、書き出したデモで見ます）。

### まだ無い操作を演じるデモ（world）

作る前の流れを通しで見せたい時は、ACB にまだ無い操作を**デモの中だけ**で演じられます。見本は `sample-sales-desk/`（法人営業。
一覧・商談のあと・提案書・見積・お礼のメールの5画面）です。

- 台本に `world: world.json` と書くと、`src/demo/assumed-ops.ts` の操作（つながった物の見出し・変わった履歴・直す／戻す・承認の状態・
  変わった知らせ・文書を読む・相談に文を入れる・外での見え方・見ている人）が使えます。書かないデモと、**本物のアプリでは断られます**（テストで守ります）。
  使う画面には `check` が「ACB にまだ無い操作です」と知らせます。会社に入れる前に外してください。
- 台本の手順には `at:`（物語の時刻）・`go:`（そこまでの道のボタン）・`press: { first, fill, button }`（書いてから押す）・
  `press: { approval: 承認する }`（承認する人のスマホ）・`app: tasks / inbox` と `notice:`（ACB の受け箱のお知らせ。1件が進む）・
  `press: { app: 文字 }`（ACB の側のボタン）を書けます。
- 相談の `about:` は、その記録を開いている時だけの答え、`also:` は同じ答えを出す言葉、`does:` の `shorten:` は画面が指した段落を短くします。

### テスト会社で動かした実行から写す（これから）

本物の実行の仕組み（流れ B）ができると、テスト会社（`preview --real`）で動かした実行の出来事を、そのまま台本に写せるようにします。
写した出来事も同じ約束なので、手で書いた台本と同じように再生・確かめができます。
<!-- TODO(流れ B): `acb-kit runs capture --as <人> --record <id> --step <手順>` で、テスト会社の runs.events を runs/<手順>.yaml に書き出す。
     答え・送った結果（answered / confirmed / cancelled）は then の枝に直し、act は台本の act に直す（src/demo/run-script.ts の形）。 -->
