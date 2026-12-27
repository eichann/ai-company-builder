---
label: 1社の見積もり
version: 1
storage: server
fields:
  title:    { label: 件名, kind: text, source: file }
  request:  { label: 依頼, kind: record, target: request, source: server }
  amount:   { label: 金額, kind: number, source: server }
  assignee: { label: 担当, kind: person, source: server }
states: [asked, received, declined, given_up]
initial: asked
final: [received, declined, given_up]
actions:
  receive: { label: 受け取った, from: [asked], to: received, who: [anyone] }
  decline: { label: 辞退, from: [asked], to: declined, who: [anyone] }
  give_up: { label: 待たない, from: [asked], to: given_up, who: [anyone] }
  reopen:  { label: 聞き直す, from: [received, declined, given_up], to: asked, who: [anyone] }
---
# 1社の見積もり
