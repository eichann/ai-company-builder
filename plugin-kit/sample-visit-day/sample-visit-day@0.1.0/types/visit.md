---
label: 訪問
version: 1
storage: server
implements: [bundle]
fields:
  title:     { label: 訪問先, kind: text, source: file }
  owner:     { label: まとめる人, kind: person, source: server }
  purpose:   { label: 訪問の目的, kind: text, source: server }
  assignee:  { label: 担当, kind: person, source: server }
  wished_on: { label: 希望の日, kind: date, source: server }
  answer:    { label: 返信の答え, kind: choice, options: [one_day, several, no_day], option_labels: { one_day: 希望の日が1つ, several: 候補が2つ以上, no_day: 日は書いていなかった }, source: server }
  terms:     { label: 日のほかにも書いてある, kind: boolean, source: server }
  day:       { label: 決めた日, kind: date, source: server }
states: [asking, fixed, dropped]
initial: asking
final: [fixed, dropped]
state_labels: { asking: 日を聞いている, fixed: 決まった, dropped: 取りやめた }
actions:
  note_day: { label: 希望の日を書く, who: [assignee, ai], args: { wished_on: date, answer: choice, terms: boolean }, optional: [wished_on], via: [screen, plugin, run] }
  fix:      { label: この日に決める, from: [asking], to: fixed, who: [assignee], args: { day: date }, via: [screen, plugin] }
  drop:     { label: 取りやめる, from: [asking], to: dropped, who: [assignee], ai_on_request: [assignee], via: [screen, plugin] }
create_who: [anyone]
---
# 訪問

この記録を開いて、相手に日を聞くメールを送る（記録の「メールを書く」か、AI への相談から）。
**この記録につないで送ったメール**への返信だけが、AI の始まりになる。ほかのメールソフトから送ったメールへの返信では始まらない。
