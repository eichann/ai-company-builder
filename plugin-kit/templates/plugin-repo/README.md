# 業務のプラグイン（AI Company Builder）

このリポジトリは、AI Company Builder の業務のプラグインを1つ持ちます。本体は変えません。

## はじめかた

1. 本体（公開リポジトリ）を手元に置き、`pnpm install` する
2. `node plugin-kit/bin/acb-kit.mjs create <id> --label 名前 --dir <このリポジトリ>` で、見本の法人営業から始める
3. `types/`・`steps/`・`plugin.yaml`・`ui/` を書き換え、`<id>.sample.json` の見本の会社も合わせる
4. `acb-kit check` で「直すところ 0」にし、`acb-kit preview --serve` で画面と「次に誰が動くか」を見る
5. `acb-kit preview --real` で、本物のサーバーの上の使い捨てのテスト会社で動かす（権限・承認・送信を本体のとおりに確かめる。外へは出ず、練習用のつなぎ先にだけ届く。`acb-kit real reset` で数秒で最初の状態に戻る）
6. PR を出す。CI（check と画面のテスト）が通らないとマージできません。マージすると版のタグが付き、運用担当に渡す plugins.lock の行が CI の要約に出ます

## 決まりごと

- CI は「! 確かめる」でも止まります。直すのが基本です。わざと残すときだけ `acb-kit.waivers.json` に、check が出す `[rule] 場所` とそのまま同じ rule・where と、理由（reason）を書きます。理由は毎回の check に表示されます。理由のない項目、もう当たらない古い項目、「✗ 直す」に向けた項目は CI を止めます

```json
{
  "<id>@<version>": [
    { "rule": "setting-unread", "where": "plugin.yaml: settings.region", "reason": "次の版で画面に出す。それまで既定値のまま使う" }
  ]
}
```
- 出した版（タグのある `<id>@<version>/`）は直さず、新しい版のフォルダを作る
- 見本データ・画面の人名や会社名は架空のものだけ。本物の顧客名・鍵は入れない
- 本体のどの版の道具を使うかは `.acb-core-ref` に本体のコミットの id（40文字）で書く（`main` などは不可）
- 見本データを変えて出した版が通らなくなるときは、その版用の `<id>@<version>.sample.json` を残す
