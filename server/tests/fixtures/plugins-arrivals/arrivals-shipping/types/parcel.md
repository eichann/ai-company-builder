---
label: 荷物
version: 1
storage: server
fields:
  title:    { label: 件名, kind: text, source: file }
  order_no: { label: 注文の番号, kind: text, source: server }
  contents: { label: 入れる物, kind: text, source: server }
  packed_with: { label: 一緒に送る荷物, kind: record, target: parcel, source: server }
  assignee: { label: 担当, kind: person, source: server }
links:
  addressee: { label: 届け先, target: addressee, cardinality: one, inverse: parcels }
states: [packing, sent]
initial: packing
final: [sent]
actions:
  note_contents: { label: 入れる物を書く, from: [packing], to: packing, who: [assignee, ai], args: { contents: text } }
  pack_with:     { label: 一緒に送る, from: [packing], to: packing, who: [assignee, ai], args: { packed_with: record } }
  send:          { label: 送った, from: [packing], to: sent, who: [assignee] }
---
# 荷物
