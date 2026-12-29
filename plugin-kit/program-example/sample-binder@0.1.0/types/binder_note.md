---
label: まとめた記録
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
links: {}
states: [open, closed]
state_labels: { open: 開いている, closed: 終えた }
initial: open
final: [closed]
actions:
  close: { label: 終える, from: [open], to: closed, who: [ai, admin], note: optional }
---
# まとめた記録

見本。
