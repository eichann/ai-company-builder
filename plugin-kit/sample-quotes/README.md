# ひな形：何件かを並べて待ち、登録した分が全部済んだら AI がまとめ、担当が決める

題材は架空の相見積もりです。仕組みの説明は、キットの README「属する記録が全部済んだら始める」にあります。

```
見積もり依頼:   頼む準備中 →［全部頼んだ］→ 返事待ち →（AI が比べた結果を書く）→ 決める番 →［この見積もりに決める］→ 決まった
1社の見積もり:  返事待ち → 受け取った ／ 断られた ／ 待たない      （どれも「済み」に数える）
```

- **機械で分かる事は、アプリが見る**: 頼んだ分が全部済んだか。
- **読み比べる事は、AI がする**: 金額と条件の違い、書かれていない事。どこがよいとは書かない。
- **決めるのは担当**: 1社を選んで押す。AI は頼まれても押せない。

変える所: `plugin.yaml` の名前、`types/` の言葉と欄、`steps/compare.md` の「書くこと」、`ui/index.js` の言葉。`when` の4つの名前は、型の名前に合わせます。

似ていない題材（開店前の点検。持ち場ごとに見る人が違い、まとめても状態は動かない）でも同じ書き方で動くことを、`../tests/settled-steps.test.ts` と
本物のサーバーの試験が毎回確かめています。

```bash
node plugin-kit/bin/acb-kit.mjs check       plugin-kit/sample-quotes/sample-quotes@0.1.0 --strict
node plugin-kit/bin/acb-kit.mjs preview     plugin-kit/sample-quotes/sample-quotes@0.1.0 --serve
node plugin-kit/bin/acb-kit.mjs test-ui     plugin-kit/sample-quotes/sample-quotes@0.1.0 --specs plugin-kit/sample-quotes/tests
node plugin-kit/bin/acb-kit.mjs export-demo plugin-kit/sample-quotes/sample-quotes@0.1.0 --out demo.html
```
