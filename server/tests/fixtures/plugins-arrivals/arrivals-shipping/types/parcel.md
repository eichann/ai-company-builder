---
label: 荷物
version: 1
storage: server
fields:
  title:    { label: 件名, kind: text, source: file }
  order_no: { label: 注文の番号, kind: text, source: server }
  contents: { label: 入れる物, kind: text, source: server }
  assignee: { label: 担当, kind: person, source: server }
states: [packing, sent]
initial: packing
final: [sent]
actions:
  note_contents: { label: 入れる物を書く, from: [packing], to: packing, who: [assignee, ai], args: { contents: text } }
  send:          { label: 送った, from: [packing], to: sent, who: [assignee] }
---
# 荷物
