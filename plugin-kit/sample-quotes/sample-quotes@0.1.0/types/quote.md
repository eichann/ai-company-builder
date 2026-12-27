---
label: 1社の見積もり
version: 1
storage: server
fields:
  title:    { label: 相手, kind: text, source: file }
  request:  { label: 見積もり依頼, kind: record, target: request, source: server }
  amount:   { label: 金額（円）, kind: number, source: server }
  terms:    { label: 相手の条件, kind: long_text, source: server }
  assignee: { label: 担当, kind: person, source: server }
states: [asked, received, declined, given_up]
initial: asked
final: [received, declined, given_up]
state_labels: { asked: 返事待ち, received: 受け取った, declined: 断られた, given_up: 待たない }
actions:
  receive: { label: 受け取った, from: [asked], to: received, who: [assignee], ai_on_request: [assignee], args: { amount: number, terms: long_text }, via: [screen, plugin] }
  decline: { label: 断られた, from: [asked], to: declined, who: [assignee], ai_on_request: [assignee], via: [screen, plugin] }
  give_up: { label: 待たない, from: [asked], to: given_up, who: [assignee], ai_on_request: [assignee], via: [screen, plugin] }
  reopen:  { label: 返事待ちに戻す, from: [received, declined, given_up], to: asked, who: [assignee], ai_on_request: [assignee], via: [screen, plugin] }
create_who: [anyone]
---
# 1社の見積もり

相手1社に頼んだ見積もり1つ。もう待たないと決めたら「待たない」を押す（そろったと数える）。
