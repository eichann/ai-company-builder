---
label: 案件
version: 1
storage: server
fields:
  title:      { label: 案件, kind: text, source: file }
  lead:       { label: 担当, kind: person, source: server }
  start_date: { label: 始めた日, kind: date, source: server }
links: {}
states: [hearing, building, checking, done]
state_labels: { hearing: 聞き取り, building: 作っている, checking: 確かめている, done: 終えた }
initial: hearing
final: [done]
actions:
  start_building: { label: 作り始める, from: [hearing, checking], to: building, who: [lead, role:job_lead, admin], note: optional, via: [screen, plugin] }
  start_checking: { label: 確かめに入る, from: [building], to: checking, who: [lead, role:job_lead, admin], note: optional, via: [screen, plugin] }
  finish:         { label: 終えた, from: [checking], to: done, who: [lead, role:job_lead, admin], note: optional, via: [screen, plugin] }
---
# 案件

作業時間を残す単位（見本）。聞き取り → 作っている → 確かめている → 終えた と進む。
