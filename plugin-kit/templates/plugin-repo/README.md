# 業務のプラグイン（AI Company Builder）

このリポジトリは、AI Company Builder の業務のプラグインを1つ持ちます。本体は変えません。

使い方（コマンド・確かめる順番・画面から呼べる操作・業務の関数・デモ）は、道具箱の README が正です:
`../core/plugin-kit/README.md`（下の並びに置いたとき）。ここには、このリポジトリだけの決まりを書きます。

## はじめかた

1. 本体（公開リポジトリ）を手元に置き、`pnpm install` する
2. 本体とこのリポジトリを **同じフォルダに `core/` と `plugin/` として並べる**（CI と同じ。`core` はリンクでも可）。`.acb-core-ref` に、使う本体のコミットの id（40文字。`main` などは不可）を書く
3. `plugin/` で見本から始める

   ```bash
   node ../core/plugin-kit/bin/acb-kit.mjs create <id> --kind acb-only --label 名前
   ```

   - `--kind acb-only`: ACB の中だけで完結する（つなぎ先なし・外の仕組みへの操作なし）
   - `--kind connector`（既定）: つなぎ先を使う。練習用のつなぎ先つき
   - `--with <連携の id>`（`--kind` の代わり）: 手元にある連携を使う。何ができるかは `connectors <連携の id>` で見る
4. `types/`・`steps/`・`plugin.yaml`・`ui/` を書き換え、`<id>.sample.json` の見本の会社も合わせる
5. 道具箱の README の順番で確かめる。本物の権限と承認は `test` と `preview --real` で見る（どちらの形でも動きます）
6. PR を出す。CI（check・画面のテスト・受け入れのケース）が通らないとマージできません。マージすると版のタグが付き、運用担当に渡す plugins.lock の行が CI の要約に出ます

## このリポジトリの決まり

- `package.json` の `"type": "module"` は消さない（`tests/ui` が道具箱の fixtures と同じ ES module として読まれるため）
- CI は「! 確かめる」でも止まる。わざと残すときは、理由を `acb-kit.waivers.json` に書く（書き方は道具箱の README）
- 出した版（タグのある `<id>@<version>/`）は直さず、新しい版のフォルダを作る
- 見本データ・画面の人名や会社名は架空のものだけ。本物の顧客名・鍵は入れない
- 見本データを変えて出した版が通らなくなるときは、その版用の `<id>@<version>.sample.json` を残す
