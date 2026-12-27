---
label: 持ち場の点検
version: 1
storage: server
fields:
  title:       { label: 件名, kind: text, source: file }
  opening_day: { label: 開店の準備, kind: record, target: opening, source: server }
  assignee:    { label: 見る人, kind: person, source: server }
states: [open, passed, needs_repair, skipped]
initial: open
final: [passed, needs_repair, skipped]
actions:
  pass:   { label: 合格, from: [open], to: passed, who: [anyone] }
  repair: { label: 直しが要る, from: [open], to: needs_repair, who: [anyone] }
  skip:   { label: 今回はなし, from: [open], to: skipped, who: [anyone] }
---
# 持ち場の点検
