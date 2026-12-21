# plugin-kit — FDE の道具箱

業務のプラグインを、本体を変えずに作るための道具です。宣言の確かめ（check）、偽の橋の上の下見（preview）、
見本の会社、画面のテスト（test-ui）、本物のサーバーの上の使い捨てのテスト会社（preview --real / test）が入っています。
コマンドの一覧は `src/cli.ts` の先頭にあります。

**使い方はこの README が正です。** プラグインのリポジトリの README と CLAUDE.md（雛形 `templates/plugin-repo/`）には、
そのリポジトリだけの決まり（置き場所・版・承認・見本の名前）を書き、コマンドや橋の使い方はここを指します。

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
どちらも画面は `ui.bridge: 1` で始まります。件数・作成・業務の関数を使うときは、下の節を見て 2 か 3 に上げます。

- つなぎ先のある形: 見本データの `real.connector` に練習用のつなぎ先を書きます。記録は本体の取り込みで作られます。
  `objects` に書いていない型（ACB だけの型）の見本は、そのあと本体の「作る」で1件ずつ入ります。
- ACB の中だけの形: `real` の欄は要りません。記録は本体の「作る」で1件ずつ作られ（同じ名前の記録があってもかまいません）、
  練習用のつなぎ先は動きません（`real sink`・受け入れのケースの `outside` / `fault` は使えません。`sink: writes` はいつも 0）。
  受け入れのケースで記録を動かすときは `{ as: 人, act: 型の操作, record: 見本の id, args: { … } }` と書きます（版は自動で添えます）。
- ケースの中で作った記録は、`save` で名づけると、あとの手順で見本の id と同じように使えます（値の中では `{record:名前}`）:

  ```yaml
  - { as: u-aoki, screen: { op: records.create, args: { type: work_log, title: 1月, requestId: case-0001 } }, save: 月の行 }
  - { as: u-aoki, act: fix_hours, record: 月の行, args: { hours: 4 }, expect: { status: 200 } }
  ```
- ACB の中だけの形の、もう一つの見本（キットの CI で毎回 test・test-ui・export-demo を通す）: `sample-acb-only/`
  （見本の案件の作業時間。FDE の原価のプラグインをもとに、型2つ・つながり・何段もの状態・承認済みのケース・デモの台本）。
- 人の OK が要る仕事の見本: `sample-approval/`（見本の備品の購入。待つ状態と役割だけの操作・承認者への受け渡し・会社の決まりを持つ記録・
  AI は下書きまで・入れた日の最初の画面）。

見本の記録が、見本に書いた状態まで動かせないときは、`test` と `preview --real` が、見本の id・操作の名前・断られた理由を出します。
AI だけの操作と、プラグインの画面だけの操作では動かせません（人が本体の画面から押せる操作だけを使います）。

### 「N日動いていない」を見本で作る（movedDaysAgo）

見本の記録に `"movedDaysAgo": 30` と書くと、下見・画面のテスト・デモで、30日前に最後に動いた記録になります
（書かない記録は、開いた時に動いたことになります）。画面を開いた時から数えるので、デモはいつ開いても同じに見えます。
テスト会社（`preview --real` / `test`）では使えません。本物のサーバーは、自分の時計でしか日時を付けないためです。

### 会議を見本に入れる（held）

会議（本体の型 `meeting`）は、いつ・だれが出たかを `held` に書きます。日時は「今から何日前」なので、日がたっても使えます。

```json
{ "id": "meeting-000001", "type": "meeting", "title": "見積もりの打ち合わせ", "state": "read",
  "held": { "daysAgo": 1, "attendees": ["u-tamura"], "outside": 2 },
  "fields": { "summary_text": "席を10増やす。見積もりを来週送る。" },
  "links": { "bundle": "deal-000002" } }
```

テスト会社（`preview --real`・`test`・`run-step`）では、本物と同じ道で入ります。練習用の Google（この PC の中だけ）の予定から
サーバーが見つけ、出た人の AI が要約をつけて読み終え、その人が案件につなぎます。作り終えたら Google は止めます。

- 会議を見られるのは、出た人だけです（下見では全員に見えます）。`run-step` で AI に会議を読ませるには、案件の担当を `attendees` に入れます。
- 会議の担当は、`fields.assignee`、なければ案件の担当（出た人なら）、なければ最初の出席者です。
- テスト会社では 2 日前までです。それより前は 2 日前として入れ、その旨を出します（本体は直近 3 日の会議しか見つけません）。
- 案件につなぐと、本体が案件をプラグインの AI の手順の状態へ進めることがあります。見本と違う状態になったら、その旨を出します。
- 会議につながる記録（やることなど）は、会議のあとに、出た人が作ります。見られるのも、出た人だけです（本体の決まり）。
- `run-step` の AI が読めるのは要約までです（アプリも、プラグインの手順の AI に議事録の本文を読む道具を渡しません）。

プラグインのリポジトリの雛形は `templates/plugin-repo/`（CI・README・CLAUDE.md・package.json・.gitignore・tests/ui の見本）です。
`.gitignore` は、テスト会社の置き場（`.acb-kit/`。使い捨てのサインインと鍵が入ります）と、書き出したデモを git に入れません。
材料（文字起こしなど）から作る手引きは、雛形の Skill `.claude/skills/build-business-plugin/` にあります。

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

確かめる順番は、速いものからです。

| コマンド | 分かること | 分からないこと |
|---|---|---|
| `check <版> --strict` | 宣言と画面の書き方。直すところ・確かめるところが 0 か（CI と同じ）。印刷・ファイルの保存・`alert`／`confirm`／`prompt` のように、画面の中では黙って何も起きない物も、代わりのやり方と一緒に知らせる | 動くかどうか |
| `preview <版>` / `--serve` | 状態ごとに次に動く人 / 画面の見た目（偽の橋） | 本物の権限・承認 |
| `compute <版>` | 業務の関数の答え（受け入れのケースの compute の手順。サーバーなし） | 記録を途中で動かすケースの答え（`test` で見ます） |
| `test-ui <版> --specs tests/ui` | 画面がエラーなく開き、書いたとおりに動くか | 本物の権限・承認 |
| `test <版>` | 受け入れのケース（だれが見られる・押せる・断られる）。本物のサーバーの使い捨てのテスト会社 | 画面の見た目 |
| `preview <版> --real` | テスト会社を動かしたままにし、別の端末から人として呼ぶ | 本物のアプリの画面・AI の実行 |

テスト会社を使う命令（`preview --real`・`test`・`upgrade-test`・`core-test`・`run-step`）は、サーバーの起動を90秒まで待ちます。
PC が混んでいて間に合わない時は、`--wait 300` のように秒数を延ばします（いつもなら環境変数 `ACB_KIT_WAIT=300`）。
間に合わなかった時は、サーバーが最後に書いた物と、PC の負荷を出します。止まったサーバーは待たずにすぐ知らせます。

テスト会社（`preview --real`）が動いている間に、別の端末から:

```bash
node ../core/plugin-kit/bin/acb-kit.mjs real call <人> POST /api/companies/{company}/records/query '{"type":"<型>"}'
node ../core/plugin-kit/bin/acb-kit.mjs real call <人> GET  /api/companies/{company}/records/item/{record:<見本の id>}
node ../core/plugin-kit/bin/acb-kit.mjs inspect --as <人>    # その人から見た型・操作・役割・AI ができること
node ../core/plugin-kit/bin/acb-kit.mjs real reset           # 最初の状態に戻す
```

会社が使っているプラグインを直す前には、仕事が変わる人として `inspect` を見ます
（本物のサーバーなら `ACB_KIT_COOKIE=… acb-kit inspect --server <url> --company <id>`）。その人に見えるものだけが出ます。

プラグインのリポジトリには `"type": "module"` だけの `package.json` を置きます（雛形にあります）。
fixtures が ES module なので、これがないと tests/ui を読めません。

## check の案内

- 型の名前が断られたときは、どの部分が当たったか（プラグインの id の一部か、置き場所を表す言葉か）を添えます。
- 画面が操作の名前を表から引くとき（`acb.call(OPS[kind], …)`）は、ファイルに使う操作を書きます:
  `// acb-kit ops: records.query, records.act`。書いた操作を橋の操作と照らし、案内は出ません。
  書かないときは、確かめられない呼び出しをファイルごとに1回だけ案内します。
  `Object.prototype.hasOwnProperty.call(…)` のような橋でない `call` は数えません。
- 「! 確かめる」は直すのが基本です。わざと残すときだけ、リポジトリの一番上の `acb-kit.waivers.json` に、check が出す
  `[rule] 場所` と同じ rule・where と理由を書きます。理由は毎回の check に出ます。理由のない項目・もう当たらない項目・
  「✗ 直す」に向けた項目は check が落とします。

```json
{ "<id>@<version>": [ { "rule": "setting-unread", "where": "plugin.yaml: settings.region", "reason": "次の版で画面に出す" } ] }
```

- 手順書に `` ` ` `` で囲んで書いた名前が、その手順の AI の持たない道具・業務の関数・画面の操作なら断ります。囲まない言葉、
  欄・状態・選べる値と同じ名前、文例（コードの枠）の中は見ません。人が始める手順では、ふだんの相談の道具は断りません。
- 別の役割の人だけが進められる状態へ、`hand_to` なしで進む操作と、型の操作の `approval: prior` は「確かめる」で案内します。
- `settings`（会社ごとの設定）は宣言できますが、いまの本体は値を読みません。会社ごとに変わる数字は、記録（型）に置きます。

## 書ける項目の一覧（reference）

`plugin.yaml`・型・受け入れのケース・見本の会社に書ける項目と意味、手順の AI の道具は、コマンドが出します。

```bash
node ../core/plugin-kit/bin/acb-kit.mjs reference          # 全部
node ../core/plugin-kit/bin/acb-kit.mjs reference type     # plugin / type / case / screen / step / sample のどれか
```

一覧は、check が実際に許す項目から作ります（手で書き写していません）。「書き方」は、間違えたときに check が言う言葉です。
`contract: 3` の項目・つなぎ先の宣言・デモの台本は入っていません。

## 画面から呼べる操作（橋）

画面は `acb.call(op, args)` だけで話します。答えは `{ ok: true, data }` か `{ ok: false, error: { code, message } }` です。
外への通信・外の URL・HTML の中のスクリプト・ブラウザの保存は使えません（check が断り、アプリの枠も止めます）。
次の5つは、どの版（`ui.bridge: 1`〜）の画面でも使えます。足された操作は、下の「橋の2版」「橋の3版」です。

| 操作 | 引数 | できること |
|---|---|---|
| `records.query` | `{ type, state?, fields?, linkedTo?, link?, sort?, text?, limit?, offset?, countOnly? }` | 自分の型の記録を探す（1回 200 件まで） |
| `records.get` | `{ recordId }` | 1件を、つながりと一緒に読む |
| `records.act` | `{ recordId, action, expectedVersion, note?, args?, links?, decision? }` | 型の操作を実行する。操作の `via` に `plugin` が要ります |
| `approvals.request` | `{ recordId, operation, input }` | 外への操作の承認をお願いする。その操作の `via` に `plugin` が要ります。実行はしません |
| `ui.open` | `{ target: record / consultation, recordId }`、`{ target: file, path }` | アプリの画面で開く |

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

## 一部の欄だけ直す操作（optional）

型の操作の引数は、書いた物が全部必須です。人数だけ・会場だけのように一部だけ直せる操作は、省いてよい引数を `optional` に書きます。

```yaml
actions:
  fix: { label: 直す, from: [open], who: [assignee], args: { headcount: number, venue: text }, optional: [headcount, venue], via: [screen, plugin] }
```

- 省いた欄は今のままで、履歴にも出ません。画面からは、直す欄だけを `args` に入れます。
- `null` は `ARG_REQUIRED` で断られます（欄を空に戻す書き方ではありません）。欄を決めるだけの操作（`to` もつながりも無い）では、1つも入れない呼び出しも断られます。
- `hand_to`・`notify` に使う引数は `optional` に書けません。`optional` に書いていない引数は必須のままです。
- 使われているプラグインの版を上げる時は、前からある操作に必須の引数を足さず、新しい名前の操作を足します。前の版に戻しても型の定義は新しいままなので、必須の引数を足すと、前の版の画面からその操作ができなくなります。`optional` で足した引数なら、前の版のままでも通ります。
- 橋の版は上げなくてよく、サーバーが新しければ使えます。`optional` を知らない古いサーバーは、その版を受け取りません。

## 自動で進む手順の AI が、記録にできること（actions・creates）

`actions` は、手順が自動で進む時に AI が使える操作、`creates` は、その時に作ってよい型です。書くと、操作と作成は、サーバーがその分だけを通します（記録にファイルをつなぐ・外すことは、`tools` に `records` があればできます）。

```yaml
steps:
  reflect_meeting:
    label: 打ち合わせの中身を案件に反映する
    for: { type: deal, state: after_meeting }
    start: ai_turn
    procedure: { default: steps/reflect-meeting.md }
    tools: [records]
    actions: [deal.finish_after_meeting]   # 型.操作
    creates: [task]
```

- 効くのは、人がいない自動の実行だけです（`start: ai_turn` の手順と、会社が「自動で始める」にした `start: person` の手順）。人が手順から始めた相談では絞られません。
- 書かない時は、操作は手順の型（`for.type`）の物だけ、作るのはどの型でもです。何もさせないなら `[]` と書きます。check は、書いていない手順を `step-records` で案内します（止めません）。
- **画面（`ui`）のあるプラグインには、まだ書かないでください**。今のアプリは、知らない項目のある版の画面を出しません。画面の無いプラグインでは使えます。
- `actions` に書いても、型の `who` に `ai` が無い操作は動きません（check が落とします）。決めたことを残すなら、`creates` に `decision` を書きます。
- `start: person` で `records` を使う手順に `creates` を書く時は、`task` も要ります（自動で進んだ時、用意した物を「やること」にまとめて渡すため）。
- 断る時の答えで、AI に「もう一度は試さず、担当の人へのお願いとして相談の最後に書く」ように伝えます。
- ほかの型の操作を書いた手順は、新しいアプリでだけ、その道具が AI に見えます。`actions`・`creates` を知らない古いサーバーは、その版を受け取りません。

## 作る時に入れさせない欄（on_create: refuse）

操作の `who` が守るのは、作った後の変更だけです。何も書かないと、記録を作れる人なら、どの欄にもどんな値でも入れられます（画面・本体の画面・AI・直接の呼び出し）。後から決められた人だけが入れる欄には、印を付けます。

```yaml
fields:
  chosen: { label: 決めた人, kind: person, source: server, on_create: refuse }
```

- 作る時に渡されると、空（`null`）でも、作成ごと `FIELD_NOT_ON_CREATE` で断ります。入れるのは、作った後に型の操作で行います。
- `hands` の `create` の `fields` には書けません。
- 役割の人だけが進める状態は、`create_states` に入れません。入れると、だれでも最初からその状態で作れます。
- どちらも、check が `open-create` で知らせます。最初の値をだれでも入れてよい欄なら、理由を書いて通します（acb-kit.waivers.json）。
- 使われているプラグインに後から付けると、前の版の画面がその欄を入れて作る呼び出しも断られます。一度付けた印は外せません。
- 外の道具に新しく作る操作（承認を通る物）でも、その欄は渡せません。
- 外の道具から取り込む値と、本体が自分で入れる欄（責任者・頼んだ人・次に動く人）は、止まりません。お金の欄（`money: true`）には要りません（もともと作る時に入れられません）。
- `on_create` を知らない古いサーバーは、その版を受け取りません。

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
画面からは `acb.call('compute.run', { name, input })` で呼び、答え `{ answer }` を受け取ります（`ui.bridge: 3` の画面だけ。アプリ 0.8.13 から。古いアプリは画面を出しません）。
いま呼べるのは画面からだけです。AI（相談・手順・外の AI）の道具にはまだありません。AI の手順に要る答えは、先に記録の欄へ書いておきます。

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
  呼んだ人が今読める記録だけが、画面に渡している欄だけで `rows.<型>` に入ります。1件は `{ id, title, state, fields }` で、
  つながり（links）は入りません（相手の記録で絞るなら、相手の id を欄に持ちます）。`reads` は3つの型まで、1つの型は 1000 件までです。
  キット（preview・test-ui・`acb-kit compute`）は、サーバーが確定の時に使うのと同じ囲い（QuickJS、版を固定）で関数を動かします。
  関数のファイルは 64 KB、1回の計算は 1 秒、答えは全部で 16 KB・並び1つに 200 件・文字1つに 2000 字までです。超えると、一部だけを返さずに断ります。
  大きな表は記録をそのまま画面に出し、計算は合計と内訳だけにします。記録が増え続ける型を読む計算は、件数の上限を超えた日から止まります（読む記録を絞る書き方は、まだありません）。
  2つの関数が同じファイルを使えます（`function` に同じ名前を書く）。読む型が多い計算を2つに分けても、決まりは1か所に置けます。デモ（export-demo）では、関数はページの中でそのまま動きます。
- 渡す値は `input` に書いた名前・種類だけです。違うと、どこをどう直すかを書いた断り（`COMPUTE_INPUT`）が返ります。
  関数が止まった・決めた形で答えなかった時は `COMPUTE_FAILED`、読む記録が多すぎる時は `COMPUTE_TOO_MANY` です。
- **確定**: 画面で見せた答えに従って記録を変える・作る・承認をお願いする時は、`records.act`・`records.create`・`approvals.request` に
  `computed: { name, input, answer }`（見せた答え）を添えます。サーバーが同じ関数をもう一度計算し、違えば何もせず `COMPUTE_CHANGED` で止まります（画面は `compute.run` で今の答えを出し直します）。
  同じなら、その答えを変えた・作った記録や承認のお願いと一緒に残します。
- **見本**: 表は `sample/sample-corporate-sales@0.1.0` の `discount_approval`（割引15%超は部長の承認）、関数は
  `sample-mentor/sample-mentor-match@0.1.0` の `mentor_candidates`（メンターの候補を点数順に。デモの HTML の中でも計算します）。
- **テスト**は受け入れのケースに書きます。`- { as: 人, compute: 関数の名前, input: { … }, expect: { answer: { … } } }`。
  `acb-kit compute <版のフォルダ>` はサーバーなしで compute の手順だけを動かし（関数のテスト）、`acb-kit test` は同じ手順をテスト会社で動かします。

## サーバーが守ること・守らないこと

本物のサーバーで試した結果です（`sample-approval/` の見本。`tests/server-guards.test.ts` が毎回試し、結果が変わるとこの表も直すまで落ちます）。
「守らない」物は、右の作り方で避けます。core-type-additions だけは、サーバーが型ファイルを受け取る時に使う決まりを、直に試しています。お客さんに約束するときは、この表を超えて言わないでください。

| 番号 | 結果 | 何を | 作り方 |
|---|---|---|---|
| role-action | 守る | 役割だけの操作は、役割のない人には押せない | 人の OK は「待つ状態」と、この操作で作る |
| who-unless | 守る | `who_unless` の条件のあいだ、その人は押せない | 「高いままでは進めない」をここで止める |
| state-order | 守る | `from` にない状態からは押せない | |
| stale-version | 守る | 見たあとに変わった記録には押せない（409） | 画面は読み直して、もう一度見せる |
| outside-audience | 守る | 「見られる人」の外のメンバーには、記録も件数も見えない | |
| ai-presses-only-ai-actions | 守る | `who` に `ai` のない操作を AI は押せず、`ai` だけの操作を人は押せない | AI は下書きまで。送った・OK は人の操作にする |
| screen-create-fields | 守る | 自分の画面からは、`hands` の `create` にない欄を入れて作れない | |
| computed-answer | 守る | 画面が見せた計算の答え（`computed`）が今と違えば止まる（409） | 答えに従って書くときは必ず添える |
| on-create-refuse | 守る | `on_create: refuse` の欄は、作る時に渡すと、作成ごと断られる | 決められた人だけが入れる欄（承認した額など）に付ける |
| core-type-additions | 守る | 標準の型（タスクなど）に会社が足せるのは、欄・つながりと、会社の欄だけを書く操作。状態は足せない。新しい名前は `x_` で始める | 「保留」のような物は、選択の欄で持つ |
| create-any-field | 守らない | 印のない欄は、AI や役割だけが書くはずの欄でも、本体の「作る」で作る人が入れられる | 上の印を付ける。OK の証拠は、役割の操作で進んだ状態と履歴で示す |
| field-follows-answer | 守らない | 正しい答えを添えても、一緒に書く欄がその答えと同じかは見ない | 食い違いを探す関数を作り、画面に出す |
| compute-is-asked | 守らない | 答えを添えずに書いても止まらない。画面を通さず「OK は要らない」と書ける | 同じ。止める守りだと説明しない |
| audience-hides-from-admins | 守らない | 「見られる人」に入れていない管理者とオーナーにも見える | お客さんにそのまま伝える |
| role-holders-are-told | 守らない | 役割を持つ人みんなに「あなたの番」は届かない。`next_actor` の1人だけ | 承認する人を記録の欄に持ち、`hand_to` で渡す |
| approval-prior | 守らない | 型の操作に `approval: prior` と書いても、承認のお願いは出ず、そのまま進む | 待つ状態と役割の操作で作る |
| ai-step-for-the-desk | 守らない | AI の番は記録の `next_actor` か担当の PC だけで始まる。同じ係の人の PC では始まらない | 人が引き取る操作（「自分で書く」）を置く |

## 使われている版を変える（upgrade-test）

```bash
node ../core/plugin-kit/bin/acb-kit.mjs upgrade-test <id>@0.1.0 <id>@0.2.0
```

前の版の会社を作り、新しい版に入れ替え、前の版に戻して、使っていた人の物が無事かを確かめます（本物のサーバー。外には出ません）。

- **先に宣言だけを比べます**。操作・引数・欄・状態を消した時、前からの操作に必須の引数を足した時、省けた引数を省けなくした時、メモを必須にした時は、どの操作かを言って止まります。
  前の版に戻しても型の定義は戻りません。前からの操作に足せるのは `optional` に書いた引数だけです。必須の引数が要るなら、新しい操作を別に作ってください。
- **人の番だった状態が「AI の番」に変わる時は、その状態と操作の名前を言います**（止まりません。わざとか確かめてください）。
  AI だけの操作（`who: [ai]`）が1つでもそこから始められると、その状態は AI の番です。仕事の型（`implements: [work]`）では、
  いまその状態で「あなたの番」に出ている記録が、入れ替えた時にそこから消えます。人も進める状態なら、操作の `from` を AI の番の状態だけにするか、`who` に人を足します。
- 前の版で通る受け入れのケースを「前からのやり方」とし、入れ替えたあとと、戻したあとにも通ることを確かめます。
  前の版で通らないケースは新しい版のものとして名前を出し、そこで作った記録が、戻しても残ることを確かめます。
- 記録の状態・欄・つながり、見られる人、役割の人、承認できる人、会社の設定が変わらないことを確かめます。
- **承認待ちは、入れ替えると全部お願いし直しになります**。何件かを入れ替える前に言い、外に出ないこと・お願いし直せることを確かめます。
  使っている会社では、入れ替える前に承認待ちを片付けてください。
- 見本は前の版のもの（`<id>@0.1.0.sample.json`、なければ `<id>.sample.json`）です。ケースの数だけ会社を最初に戻すので、数分かかることがあります。

## 本体を本番に出す前に、使っているプラグインを確かめる（core-test）

プラグインはそのままで、**本体の版が変わる**時の確かめです。候補の本体のチェックアウトから走らせます。

```bash
node plugin-kit/bin/acb-kit.mjs core-test --before <今の本番の本体のチェックアウト> \
  --apps <配ったアプリを作ったコミット>,… <版のフォルダ>…
```

今の本体で架空の会社を作り、承認待ちと AI の途中の手順を残したまま、同じデータで候補の本体を起動します。**1つでも落ちたら終了コード 1 で、出しません。**

- 確かめること: 版を受け取る／記録・見られる人・役割・設定が変わらない／前からの承認待ちをそのまま承認できる／前からのケースが通る／
  アプリを出した時の約束の表と、その時のキットの送り方が今も通る。
- 見本の会社とケースは、版のフォルダの隣（`<id>.sample.json` と `acceptance/`）から読みます。ないものは「確かめられない」として落とします。
- 会社が読み替え表を変えて使っているなら、見本の `real.mapping` にその形の表（架空の値）を書きます。
- 本番のデータ、実際のアプリの画面、同期やチャットは確かめません。本番にも外にもつながりません。
- **前の本体に戻せば元に戻る、とは言えません**（候補の本体がデータの形を変えているため）。途中の仕事を再開する道として確かめているのは1つで、
  AI の途中の手順を、人が型の操作で引き取って進めることです。
- `--before` のチェックアウトには、先に `pnpm install --frozen-lockfile` が要ります。

## AI の手順を1回動かす（run-step）

AI の番で始まる手順（`start: ai_turn`）を、テスト会社で、**あなたの手元の Claude Code** に1回やらせます。あなたの契約の利用枠を使います。

```bash
acb-kit run-step <手順> --record <見本の記録の id> --plugin <版のフォルダ>   # --dry なら AI を動かさず、渡す文と道具だけ
```

- 出る物: 最初の文、渡した道具、使った道具（断られた物も）、変わった記録、外への書き込みの数、AI の最後の答え。
- ✗ になるのは機械で見られる事実だけです: 途中で止まった／余計な道具を持っていた／記録がその状態から動いていない（アプリは後でやり直します）／
  つなぎ先の操作を宣言していないのに外へ書いた。**AI の文の良し悪しは判定しません。** 人が読んで決めます。
- アプリと同じ物: 最初の文と、使える道具の名前。
- **アプリと違う物**: 道具の説明と引数の書き方（キットのもの）、アプリが添える記録の道具の使い方の説明（渡しません）。
  ファイル・Web・メールの下書き・ファイルのつなぎの道具も渡しません（要る手順なら、足りない道具の名前が出ます）。
- 見本の記録が、手順の `for` の状態で、担当がいることが要ります。AI の答えは毎回変わるので、CI では動かしません。

## 下見で再現できない操作

下見（preview・test-ui・デモ）の記録は、本物のサーバーと同じ決まりで断り、同じ答えを返します（毎回の CI で本物と比べています）。
再現できない操作は `KIT_NOT_REPRODUCED` と断ります: 操作と一緒に送るつながり（links）と判断の根拠（decision）、ほかの人の OK で進める操作。
これらは `preview --real` か `acb-kit test`（テスト会社）で確かめてください。

## 画面の部品（使っても使わなくてもよい）

`ui/` の中では、素の HTML・CSS・JS も、画像・書体・公開のライブラリ（1ファイル 2MB・合計 10MB まで、通信なし）も使えます。
書くのが大変な物だけ、キットに部品があります。画面の丸ごとの型はありません。並べ方は自分で決めます。

```
node plugin-kit/bin/acb-kit.mjs sync-parts <版のフォルダ> table
```

`ui/acb/`（部品）と `ui/acb-look.css`（大きさ・色・幅の値）が入ります。html で、`acb-parts.css` の次に `acb/parts.css` と `acb-look.css`、`acb-bridge.js` の次に `acb/base.js` と使う部品を読み込みます。
使い方は各ファイルの先頭に、動く見本は `sample-acb-only/sample-time-sheet@0.1.0/ui/` にあります。

| 部品 | すること |
|---|---|
| `base`（`acbUi.draw` と `acbUi.el`） | 画面を何度描き直しても、開いた所・打ちかけの文字・焦点・巻いた位置を保つ。同じ物が並ぶ所には `key` を付ける。出したり消したりする物は `条件 ? el(…) : null` と書く（消えている間も場所が残り、隣の物と取り違えない） |
| `table`（`acbUi.table`） | 見出しと左の列の固定、並べ替え、合計の行、矢印での移動（合計の行まで）。見える行だけを描くので、4000 行でも固まらない。ます目には自分の中身を入れられる（`cell`） |
| `ask`（`acbUi.ask`） | 消す・まとめて直す前に確かめる窓。押したボタンが `yes` の時だけ `true` を返す。理由の欄など、自分の中身を入れられる。書いた物があれば、1回の Esc では閉じない（［やめる］なら1回で閉じる） |

- **見た目:** 文字の大きさ・行の高さ・余白・色・列の幅は、`acb-look.css` の値で変えます。囲みに class を付けて同じ名前の値を書くと、そこだけ変わります。
- **打ちかけの扱い:** 打った文・選んだ物・付けたチェックは、渡した値が変わっても残します。`onchange` を付けた `select` とチェックは、選んだらすぐ送る欄とみて、いつも渡した値を出します（断られたら元に戻って見えます）。送った後に空へ戻したい欄は、`key` を変えて作り直します。
- **残らない時:** 欄を囲む要素の種類や `key` を変えると、欄は作り直しになり、打ちかけは消えます。
- **書き換えてよい:** 部品の中を変えてもかまいません。`sync-parts` は書き換えた物を上書きせず、1つでもあれば、ほかの部品も新しくしないで止まります。まだ入れていない部品を足すだけなら、書き換えた物があっても入ります。残してほかだけ新しくするなら `--rest`、キットの物に戻すなら `--replace table` です。`acb-look.css` は最初に置くだけで、触りません。
- **行の数:** 橋で一度に読めるのは 200 件です。業務の関数は1つの型 1000 件までなので、それより多い行の計算は、表が描けてもできません。
- 高さをそろえるため、長い文は切れます。折り返すなら `wrap: true`（全部の行を描くので、1000 行くらいまで）。
- Ctrl+F では、まだ描いていない行は見つかりません。行が多い表には、文字で探す欄を自分で置いてください。

### 画面の枠では使えない物と、代わり

どれもエラーで止まらず、何も起きません（枠の決まりです。Chromium で確かめました）。

| 使えない物 | 代わり |
|---|---|
| `confirm()`・`alert()`・`prompt()` | 部品の `ask`。自分で作るなら `<dialog>` の `showModal()` が使えます |
| `print()` | 表をコピーして、文書や表計算に貼ってから印刷する |
| ファイルの保存（`<a download>`） | コピーして貼る |
| `navigator.clipboard` | 押した時に、`copy` のイベントで中身を入れて `document.execCommand('copy')` を呼ぶ |

## 画面のテスト

`test-ui` はどの画面も開き、橋に断られる呼び出し・外への通信・エラーのほか、画面に「null」「undefined」と
出ていないことを確かめます（値のない欄は null で届くか、項目ごとありません）。プラグイン自身のテストでも、
`strayEmptyValues(await frame.locator('body').innerText())` で同じことを確かめられます。

## 見本の会社の「きょう」を決める（today）

見本データの一番上に `"today": "2026-12-10"` と書くと、下見・画面のテスト・デモで、画面の今日と記録の日時がその日になります。
「今月」や「期限まであと3日」を見せる画面は、これを書くと、いつ開いても同じに見えます。書かなければ、開いた日です。
テスト会社では使えません（本物のサーバーは本当の日付で動きます）。日付を渡さずに `Intl.DateTimeFormat` で書いた日付も、本当の日付のままです。

## ACB なしで見せるデモ（export-demo）

```bash
node ../core/plugin-kit/bin/acb-kit.mjs export-demo <id>@0.1.0 --out demo.html
```

プラグインの画面・偽の橋・見本の会社・台本を、1枚の HTML にします。ブラウザ（スマホでも）で開くだけで動き、
どこにもつながりません（ページの決まり（CSP）がネットワークを断ります）。

- **台本**は `demo/script.yaml` に書きます（書き方は `src/demo/script.ts` の先頭、見本は
  `sample/demo/sample-corporate-sales/`）。見る人は［次へ］で進み、画面のボタンを自分で押すこともできます。
  手順ごとに画面を開き直します。画面の中で開いた所（一覧から開いた1件など）は次の手順に続きません。
- **書き出す前に、台本を一度通します**（Chromium で［次へ］を最後まで）。ボタンや文字が画面に無ければ、手順の番号を言って、
  書き出しません。台本は、画面に見えている文字で書きます（読み上げ用の名前 `aria-label` では見つかりません）。
  ブラウザが無ければ、キットのフォルダで `npx playwright install chromium`。通さずに書き出すなら `--no-play`。
- 同じ台本は `test-ui` が画面のテストとして動かします（`demo/script.yaml` があれば自動で）。画面が変わって
  台本と合わなくなると、プラグインの CI が落ちます。
- **AI の出力（記録）**: 手順の `ai:` に、テスト会社（`preview --real`）で AI が出した答えを写したファイルか、
  手で書いたファイルを置きます。デモでは「AI の出力（記録）」の印をつけて再生します。
- **感想**: 見る人は画面ごとに「ここが分かりにくい」を書き、［ファイルに書き出す］で JSON のファイルにできます
  （どこにも送りません）。
- **見本のデータだけ**: 見本データ（`<id>.sample.json`）以外からは書き出しません。台本・AI の出力・画面に、
  見本にない本物らしいメールアドレスや電話番号があれば断ります（例には `example.com` などを使います）。
