---
label: 催し
version: 1
storage: server
fields:
  title:       { label: 件名, kind: text, source: file }
  booking_ref: { label: 部屋の予約の番号, kind: text, source: server }
  assignee:    { label: 担当, kind: person, source: server }
states: [planned, reviewed]
initial: planned
final: [reviewed]
actions:
  close_plan: { label: 見直しを終える, from: [planned], to: reviewed, who: [assignee, ai] }
---
# 催し
