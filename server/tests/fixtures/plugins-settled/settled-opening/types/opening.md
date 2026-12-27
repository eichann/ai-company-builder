---
label: 開店の準備
version: 1
storage: server
fields:
  title:    { label: 件名, kind: text, source: file }
  repairs:  { label: 直す所, kind: text, source: server }
  assignee: { label: 担当, kind: person, source: server }
states: [checking, opened]
initial: checking
final: [opened]
actions:
  note_repairs: { label: 直す所を書く, from: [checking], to: null, who: [assignee, ai], args: { repairs: text } }
  open:         { label: 開けた, from: [checking], to: opened, who: [assignee] }
  check_again:  { label: もう一度点検する, from: [opened], to: checking, who: [assignee] }
---
# 開店の準備
