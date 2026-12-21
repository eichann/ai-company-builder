---
label: 備品の購入
version: 1
storage: server
implements: [work]
fields:
  title:           { label: 買う物, kind: text, source: file }
  requested_by:    { label: 頼んだ人, kind: person, source: server }
  assignee:        { label: 担当, kind: person, source: server }
  next_actor:      { label: 次に動く人, kind: person, source: server }
  waiting_on:      { label: 待っている相手, kind: text, source: server }
  due:             { label: いつまでに, kind: date, source: server }
  approver:        { label: OK を出す人, kind: person, source: server }
  amount:          { label: 金額, kind: number, source: server }
  level:           { label: OK の要否, kind: choice, source: server, options: [standard, over], option_labels: { standard: 要らない, over: 要る } }
  approved_amount: { label: OK が出た金額, kind: number, source: server, on_create: refuse }
  order_text:      { label: 注文の文, kind: long_text, source: server }
states: [checking, waiting_ok, writing, ready, ordered, stopped]
state_labels: { checking: 金額を確かめる, waiting_ok: OK を待つ, writing: 注文の文を用意する, ready: 確かめて注文する, ordered: 注文した, stopped: やめた }
initial: checking
final: [ordered, stopped]
actions:
  set_amount: { label: 金額を直す, from: [checking], who: [assignee], args: { amount: number, level: choice }, via: [screen, plugin] }
  proceed: { label: 進める, from: [checking], to: writing, who: [assignee], who_unless: { assignee: { level: over } }, hand_to: assignee, via: [screen, plugin] }
  ask_ok: { label: OK をお願いする, from: [checking], to: waiting_ok, who: [assignee], hand_to: approver, notify: [approver], via: [screen, plugin] }
  approve: { label: OK を出す, from: [waiting_ok], to: writing, who: ["role:manager"], args: { approved_amount: number }, hand_to: assignee, notify: [assignee], decision: true, via: [screen, plugin] }
  send_back: { label: 戻す, from: [waiting_ok], to: checking, who: ["role:manager"], note: required, hand_to: assignee, notify: [assignee], via: [screen, plugin] }
  # A person's action above the AI's: the sample company reaches 「ready」 by the first one that leads there.
  write_myself: { label: 自分で書く, from: [writing], to: ready, who: [assignee], hand_to: assignee, via: [screen, plugin] }
  save_text: { label: 下書きを残す, from: [writing], to: ready, who: [ai], args: { order_text: long_text }, hand_to: assignee, via: [screen, run] }
  # The AI's way out: with none, the record stays 「writing」 and the app does the step again later.
  cannot_write: { label: 書けずに担当へ戻す, from: [writing], to: checking, who: [ai], note: required, hand_to: assignee, via: [screen, run] }
  mark_ordered: { label: 注文した, from: [ready], to: ordered, who: [assignee], via: [screen, plugin] }
  stop: { label: やめる, from: [checking, waiting_ok, writing, ready], to: stopped, who: [assignee], note: optional, via: [screen, plugin] }
---
# 備品の購入

買いたい物1件。高いもの（OK の要否が「要る」）は、購入の承認者が OK を出すまで先へ進めない。
OK の証拠は「承認者だけの操作で状態が進んだこと」で、履歴に人と日時が残る。OK が出た金額は、作る時には入れられない。
AI が書けないときは、理由を書いて「金額を確かめる」に戻す。
