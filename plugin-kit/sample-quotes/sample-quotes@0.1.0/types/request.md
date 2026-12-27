---
label: 見積もり依頼
version: 1
storage: server
fields:
  title:      { label: 何の見積もりか, kind: text, source: file }
  needed:     { label: 欲しい物と条件, kind: long_text, source: server }
  comparison: { label: 比べた結果, kind: long_text, source: server }
  chosen:     { label: 決めた見積もり, kind: record, target: quote, source: server }
  assignee:   { label: 担当, kind: person, source: server }
states: [preparing, collecting, choosing, done]
initial: preparing
final: [done]
state_labels: { preparing: 頼む準備中, collecting: 返事待ち, choosing: 決める番, done: 決まった }
actions:
  start_collecting: { label: 全部頼んだ, from: [preparing, choosing], to: collecting, who: [assignee], ai_on_request: [assignee], via: [screen, plugin] }
  write_comparison: { label: 比べた結果を書く, from: [collecting], to: choosing, who: [assignee, ai], args: { comparison: long_text }, via: [screen, run] }
  back:             { label: 頼む準備に戻す, from: [collecting, choosing], to: preparing, who: [assignee], ai_on_request: [assignee], via: [screen, plugin] }
  choose:           { label: この見積もりに決める, from: [choosing], to: done, who: [assignee], args: { chosen: record }, via: [screen, plugin] }
create_who: [anyone]
---
# 見積もり依頼

頼む相手の分だけ「1社の見積もり」を先に作り、この記録につなぐ。**全部作ってから「全部頼んだ」を押す。**
先に押すと、作った分だけがそろった時に、比べる手順が始まってしまう。

「比べた結果」の1行目は、いちばん大事な違いを1文で。その下に、1社ずつの金額と条件。来なかった所も書く。
