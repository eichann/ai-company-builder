---
label: 作業の記録
version: 1
storage: server
fields:
  title:     { label: やったこと, kind: text, source: file }
  member:    { label: やった人, kind: person, source: server }
  hours:     { label: 時間, kind: number, source: server }
  work_date: { label: 日付, kind: date, source: server }
links:
  job: { label: 案件, target: job, cardinality: one, inverse: work_entries }
states: [recorded]
state_labels: { recorded: 記録した }
initial: recorded
final: [recorded]
actions:
  fix_hours: { label: 時間を直す, from: [recorded], who: [member, role:job_lead, admin], args: { hours: number }, via: [screen, plugin] }
---
# 作業の記録

案件にかけた作業を1回分ずつ残す（だれが・何時間・いつ）。直せるのは、やった本人とまとめ役。
