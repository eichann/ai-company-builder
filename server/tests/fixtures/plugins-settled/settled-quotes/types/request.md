---
label: 見積もり依頼
version: 1
storage: server
fields:
  title:      { label: 件名, kind: text, source: file }
  comparison: { label: 比べた結果, kind: text, source: server }
  assignee:   { label: 担当, kind: person, source: server }
  last_time:  { label: 前回の依頼, kind: record, target: request, source: server }
states: [preparing, collecting, choosing, done]
initial: preparing
final: [done]
actions:
  start_collecting: { label: そろうのを待つ, from: [preparing, choosing], to: collecting, who: [assignee, ai] }
  write_comparison: { label: 比べた結果を書く, from: [collecting], to: choosing, who: [assignee, ai], args: { comparison: text } }
  back:             { label: 準備に戻す, from: [collecting, choosing], to: preparing, who: [assignee] }
  choose:           { label: 決めた, from: [choosing], to: done, who: [assignee] }
---
# 見積もり依頼
