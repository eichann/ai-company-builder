---
label: 頼みごと
version: 1
storage: server
fields:
  title:     { label: 頼みごと, kind: text, source: file }
  requester: { label: 頼んだ人, kind: person, source: server }
  assignee:  { label: 担当, kind: person, source: server }
  due:       { label: 期日, kind: date, source: server }
  hours:     { label: かかった時間, kind: number, source: server }
  detail:    { label: くわしく, kind: long_text, source: server }
states: [open, doing, done, dropped]
state_labels: { open: 受けた, doing: やっている, done: 終えた, dropped: 取りやめ }
initial: open
final: [done, dropped]
actions:
  take:         { label: 引き受ける, from: [open], to: doing, who: [assignee, role:desk_lead, admin], ai_on_request: [assignee], via: [screen, plugin] }
  finish:       { label: 終えた, from: [doing], to: done, who: [assignee, role:desk_lead, admin], ai_on_request: [assignee], via: [screen, plugin] }
  back_to_open: { label: 受けた状態に戻す, from: [doing], to: open, who: [assignee, role:desk_lead, admin], ai_on_request: [assignee], note: required, via: [screen, plugin] }
  drop:         { label: 取りやめる, from: [open, doing], to: dropped, who: [requester, role:desk_lead, admin], ai_on_request: [requester], note: required, via: [screen, plugin] }
  reopen:       { label: 開き直す, from: [done, dropped], to: open, who: [role:desk_lead, admin], note: required, via: [screen, plugin] }
  set_due:      { label: 期日を決める, from: [open, doing], who: [assignee, role:desk_lead, admin], ai_on_request: [assignee], args: { due: date }, via: [screen, plugin, run] }
  set_hours:    { label: かかった時間を直す, from: [doing, done], who: [assignee, role:desk_lead, admin], ai_on_request: [assignee], args: { hours: number }, via: [screen, plugin, run] }
---
# 頼みごと

社内のだれかがだれかに頼んだ仕事（見本）。受けた → やっている → 終えた と進み、取りやめることもある。
終えたあとでも、かかった時間は直せる。終えた・取りやめた頼みごとを開き直せるのは取りまとめ役か管理者。
