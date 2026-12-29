---
label: 訪問
version: 1
storage: server
implements: [bundle]
fields:
  title:      { label: 件名, kind: text, source: file }
  owner:      { label: まとめる人, kind: person, source: server }
  purpose:    { label: 目的, kind: text, source: server }
  assignee:   { label: 担当, kind: person, source: server }
  wished_on:  { label: 希望の日, kind: date, source: server }
  wished_memo: { label: 希望のメモ, kind: text, source: server }
states: [asking, fixed]
initial: asking
final: [fixed]
actions:
  note_day: { label: 希望の日を書く, who: [assignee, ai], args: { wished_on: date, wished_memo: text }, optional: [wished_memo] }
  fix:      { label: 日を決めた, from: [asking], to: fixed, who: [assignee] }
---
# 訪問
