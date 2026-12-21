# 通しの見本：AI が案を作り終え、人ははっきりしない物だけ見て、1回で OK

社内から届いた声を仕分ける、架空の仕事です。写して、中を変えて始められます。人・会社・声は全部架空です。

## 1. 仕事の流れの表（ここから始める）

| きっかけ | AI がどこまで終わらせる | 人は何を確かめる | 困った時 |
|---|---|---|---|
| 声が1件届いた | 声を読み、分け方・受け持つ係・返事の期限の案と、その理由を書いて、確かめる状態へ渡す | はっきりしない物だけを見て、違えば直し、まとめて［決める］ | 決められない欄は空のまま、「はっきりしない理由」を書いて、声の取りまとめ役へ渡す。AI が止まったら、担当が「AI を待たずに自分で分ける」 |

## 2. 表の1行が、どのファイルになるか

| 表の言葉 | 決めること | ファイル |
|---|---|---|
| きっかけ | 声の記録ができると、AI の番が始まる | `plugin.yaml` の `steps.propose`（`for` と `start: ai_turn`）、`types/voice.md` の `initial: arrived` |
| AI がどこまで終わらせる | 案の決め方。案は、決まった値と別の欄（`ai_…`）に書く | `steps/propose.md`、`types/voice.md` の操作 `propose`（`who: [ai]`） |
| 人は何を確かめる | 決められる人と、決まった値 | `types/voice.md` の操作 `decide`（`who: ["role:organizer"]`） |
| はっきりしない物だけ | AI が「はっきりしない」と書いた物と、空・一覧にない・期限が過ぎた物 | `ui/look.js` |
| まとめて［決める］ | 見てほしい物は、見て印を付けるまで決まらない（`hold`）。はっきりしている物は閉じておく（`aside`） | `ui/index.js` の `batch` |
| 困った時 | 空のまま渡す。AI を待たずに進める | `types/voice.md` の `propose` の `optional` と、操作 `sort_myself` |

状態は「届いた → 確かめ → 係が対応中 → 返事をした」です。

## 3. 試す

```bash
node plugin-kit/bin/acb-kit.mjs check   plugin-kit/sample-flow/sample-voices@0.1.0
node plugin-kit/bin/acb-kit.mjs preview plugin-kit/sample-flow/sample-voices@0.1.0
node plugin-kit/bin/acb-kit.mjs test-ui plugin-kit/sample-flow/sample-voices@0.1.0 --specs plugin-kit/sample-flow/tests
node plugin-kit/bin/acb-kit.mjs test    plugin-kit/sample-flow/sample-voices@0.1.0
node plugin-kit/bin/acb-kit.mjs run-step propose --record voice-000001 --plugin plugin-kit/sample-flow/sample-voices@0.1.0
```

- `run-step` は本物の AI が動きます。見本の声は3つ：はっきりした声（`voice-000001`）、はっきりしない声（`voice-000002`）、AI への指示が混ざった声（`voice-000003`）。
- 受け入れのケースは3つ：全部そのまま決める、空の欄を書いて決める、途中で断られる。
- テスト会社では、AI の案の入った見本の記録は作れないので、「AI を待たずに自分で分ける」で「確かめ」まで進めた記録で試します。その記録の案の欄は空です（`test` の案内に出ます）。

## 4. 自分の仕事に変える順

1. 表の1行を書き直す。
2. `types/` の欄と状態を変える。人が決める欄と、AI の案の欄を分けたままにする。
3. `steps/propose.md` に、案の決め方と「はっきりしない時」を書く。
4. `ui/look.js` に、プログラムで見れば分かることを書く。AI の「はっきりしている」だけに頼らない。
5. 見本の記録とケースを、その仕事の言葉に直す。

画面の一番下の「AI の案のまま決まった物・直した物」は、案をどこまで任せられるかを見るための数です。人ごとには数えません。
