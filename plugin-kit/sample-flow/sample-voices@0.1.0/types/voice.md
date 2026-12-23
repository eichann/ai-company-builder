---
label: 社内の声
version: 1
storage: server
implements: [work]
fields:
  title:       { label: 件名, kind: text, source: file }
  assignee:    { label: 担当, kind: person, source: server }
  requested_by: { label: 声を出した人, kind: person, source: server }
  next_actor:  { label: 次に動く人, kind: person, source: server }
  waiting_on:  { label: 待っている相手, kind: text, source: server }
  body:        { label: 声の本文, kind: long_text, source: server }
  received_on: { label: 届いた日, kind: date, source: server }
  # What was decided. Only `decide` writes these.
  category:    { label: 分け方, kind: choice, source: server, on_create: refuse, options: [request, trouble, question, praise], option_labels: { request: 要望, trouble: 困りごと, question: 質問, praise: よかった声 } }
  section:     { label: 受け持つ係, kind: choice, source: server, on_create: refuse, options: [facility, operation, welfare, publicity], option_labels: { facility: 設備係, operation: 業務係, welfare: 厚生係, publicity: 広報係 } }
  due:         { label: 返事の期限, kind: date, source: server, on_create: refuse }
  decided_on:  { label: 決めた日, kind: date, source: server, on_create: refuse }
  # What the AI proposed, kept apart, so what a person put right can still be told afterwards.
  ai_category: { label: 分け方（AI の案）, kind: choice, source: server, on_create: refuse, options: [request, trouble, question, praise], option_labels: { request: 要望, trouble: 困りごと, question: 質問, praise: よかった声 } }
  ai_section:  { label: 受け持つ係（AI の案）, kind: choice, source: server, on_create: refuse, options: [facility, operation, welfare, publicity], option_labels: { facility: 設備係, operation: 業務係, welfare: 厚生係, publicity: 広報係 } }
  ai_due:      { label: 返事の期限（AI の案）, kind: date, source: server, on_create: refuse }
  ai_reason:   { label: 案の理由, kind: long_text, source: server, on_create: refuse }
  ai_unclear:  { label: はっきりしない理由, kind: long_text, source: server, on_create: refuse }
states: [arrived, checking, handling, replied]
state_labels: { arrived: 届いた, checking: 確かめ, handling: 係が対応中, replied: 返事をした }
initial: arrived
final: [replied]
actions:
  propose:   { label: 案を渡す, from: [arrived], to: checking, who: [ai], args: { ai_category: choice, ai_section: choice, ai_due: date, ai_reason: long_text, ai_unclear: long_text }, optional: [ai_category, ai_section, ai_due, ai_unclear], hand_to: assignee, via: [screen, run] }
  # When the AI has stopped: a person takes it on, with no proposal.
  sort_myself: { label: AI を待たずに自分で分ける, from: [arrived], to: checking, who: [assignee], hand_to: assignee, via: [screen, plugin] }
  decide:    { label: 分け方・係・期限を決める, from: [checking], to: handling, who: ["role:organizer"], args: { category: choice, section: choice, due: date, decided_on: date }, hand_to: assignee, decision: true, via: [screen, plugin] }
  replied:   { label: 返事をした, from: [handling], to: replied, who: [assignee, "role:organizer"], via: [screen, plugin] }
---
# 社内の声

社内から届いた声1件。届くと AI が案（分け方・受け持つ係・返事の期限）を作り、「確かめ」に進める。
決めるのは声の取りまとめ役。AI が決められなかった欄は空のままで、「はっきりしない理由」に訳が残る。
AI の案と決まった値は別の欄にある。違いは、案をどこまで任せられるかを見るための物で、人の成績には使わない。
