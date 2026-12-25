# ひな形：外のサイトに申請を出し、承認を待ち、差し戻されたら出し直す

出したあとに、だれかの返事を待つ仕事の見本です（題材は架空の備品の購入申請）。写して、下の「変える所」だけを直して始めます。
社内の人が ACB の中で OK を出す仕事は、この見本ではなく `../sample-approval/` を使います。

## 1. 形

```
準備中 → 届いたか確かめ中 → 申請中 → 承認
  ↑            │              ├→ 差し戻し → 準備中（前の番号が残る）
  └ 届いていなかった          └→ 取り下げ
```

- **二重に出さない**：サイトに入れ始める時に、先に「届いたか確かめ中」へ移します。途中で止まっても、届いたかを確かめるまで次は出せません。
  「届いていなかった」と言えるのは人だけです（AI には押せません）。
- **自分でサイトで出した**：急ぎの時は、番号と出した日を手で入れて「申請中」へ進めます。
- **担当が替わる**：決めた人が［引き継ぐ］を押すと、続きができます。
- **今どこか**：1件の画面は、一番上に「次にすること」を1つだけ出し、その下に段の並び（済んだ・今ここ・これから）を出します。済んだ段には日付と番号、
  差し戻しで戻った時は理由が出ます。一覧は「次にすること」だけを、自分の番の物、待っている物の順に並べます。
- **送る**のは、いつもの道です。手順の AI がサイトに入れ、送る前にカードが出て、人が押した時だけ送られます。

## 2. 変える所（ほかは、そのまま使う）

| 変える所 | ファイル |
|---|---|
| 名前と、サイトを操作するブラウザの手順（会社の Skill）の名前 | `plugin.yaml` |
| 型の名前と、「申請の中身」の欄・操作 `set_contents` | `types/supply_request.md`（ファイルの名前も） |
| 画面の言葉と、申請の中身の並び | `ui/words.js` |
| サイトに入れる欄 | `steps/apply.md` |
| 見本の会社・ケース・デモ | `<id>.sample.json`・`acceptance/`・`demo/`・`acb-kit.waivers.json` |

状態と操作、`ui/index.js`・`ui/where.js`・`ui/found.js`・`ui/steps.css` は変えずに使えます。似ていない題材（施設の利用申込み）に、
この表の所だけを変えて写せることを、キットの試験（`../tests/outside-request.test.ts`）が毎回確かめています。

## 3. まだできないこと

- サイトの状況（承認・差し戻し）を、自動で記録に入れること。今は、人がサイトを見て押します。
- 「半日動きが無い」などで催促すること。決まった時刻にサイトを見に行くこと。

お客さんに「できます」と言わないでください。状況を記録に入れられるようになったら、差し替えるのは `ui/found.js` と、
型の3つの操作（`still_waiting`・`approved`・`returned`）だけです。

## 4. 試す

```bash
node plugin-kit/bin/acb-kit.mjs check   plugin-kit/sample-outside-request/sample-goods-apply@0.1.0 --strict
node plugin-kit/bin/acb-kit.mjs test-ui plugin-kit/sample-outside-request/sample-goods-apply@0.1.0 --specs plugin-kit/sample-outside-request/tests
node plugin-kit/bin/acb-kit.mjs test    plugin-kit/sample-outside-request/sample-goods-apply@0.1.0
```

本物のサイトで動くかは、ここでは分かりません。本番の前に、使う人が事前テストをします。
