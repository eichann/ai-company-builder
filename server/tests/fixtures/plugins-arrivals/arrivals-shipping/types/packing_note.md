---
label: 荷造りの覚え書き
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
links:
  parcels: { label: まとめた荷物, target: parcel, cardinality: many, inverse: packing_notes }
states: [open, done]
initial: open
final: [done]
---
# 荷造りの覚え書き
