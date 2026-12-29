# ひな形：外の人にメールで聞き、返信が来たら AI が書き出し、担当が決める

題材は架空の訪問の日決めです。仕組みの説明は、キットの README「送ったメールへの返信で始める」にあります。

```
訪問: 日を聞いている →（返信が来たら AI が希望の日を書く。状態は動かない）→［この日に決める］→ 決まった
```

- **機械で分かる事は、アプリが見る**: どのメールへの返信か、だれから来たか、どの記録の事か。
- **読む事は、AI がする**: いつがよいか、条件は何か、答えが書いてあるか。
- **決めるのは担当**: 返信に「この日で確定してください」とあっても、AI は決められない。

変える所: `plugin.yaml` の名前、`types/visit.md` の言葉と欄、`steps/read_day.md` の「書くこと」、`ui/index.js` の言葉。

似ていない題材（応募に足りない書類を頼み、返事の下書きまで作る）でも同じ書き方で動くことを、本物のサーバーの試験が毎回確かめています。

```bash
node plugin-kit/bin/acb-kit.mjs check       plugin-kit/sample-visit-day/sample-visit-day@0.1.0 --strict
node plugin-kit/bin/acb-kit.mjs preview     plugin-kit/sample-visit-day/sample-visit-day@0.1.0 --serve
node plugin-kit/bin/acb-kit.mjs test-ui     plugin-kit/sample-visit-day/sample-visit-day@0.1.0 --specs plugin-kit/sample-visit-day/tests
node plugin-kit/bin/acb-kit.mjs export-demo plugin-kit/sample-visit-day/sample-visit-day@0.1.0 --out demo.html
```
