# 業務のプラグイン（AI Company Builder）

このリポジトリは、AI Company Builder の業務のプラグインを1つ持ちます。本体は変えません。

## はじめかた

1. 本体（公開リポジトリ）を手元に置き、`pnpm install` する
2. `node plugin-kit/bin/acb-kit.mjs create <id> --label 名前 --dir <このリポジトリ>` で、見本の法人営業から始める
3. `types/`・`steps/`・`plugin.yaml`・`ui/` を書き換え、`<id>.sample.json` の見本の会社も合わせる
4. `acb-kit check` で「直すところ 0」にし、`acb-kit preview --serve` で画面と「次に誰が動くか」を見る
5. PR を出す。CI（check と画面のテスト）が通らないとマージできません。マージすると版のタグが付き、運用担当に渡す plugins.lock の行が CI の要約に出ます

## 決まりごと

- 出した版（タグのある `<id>@<version>/`）は直さず、新しい版のフォルダを作る
- 見本データ・画面の人名や会社名は架空のものだけ。本物の顧客名・鍵は入れない
- 本体のどの版の道具を使うかは `.acb-core-ref` に本体のコミットの id（40文字）で書く（`main` などは不可）
- 見本データを変えて出した版が通らなくなるときは、その版用の `<id>@<version>.sample.json` を残す
