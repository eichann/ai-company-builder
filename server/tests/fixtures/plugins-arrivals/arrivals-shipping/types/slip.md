---
label: 送り状
version: 1
storage: server
fields:
  title:  { label: 件名, kind: text, source: file }
  parcel: { label: 荷物, kind: record, target: parcel, source: server }
states: [made]
initial: made
final: []
---
# 送り状
